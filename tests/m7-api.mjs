import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { inOrder } from './lock-order.mjs';

const project = process.env.KIOT_TEST_PROJECT;
if (!/^my-kiot-m0-test-[a-z0-9]+$/.test(project ?? '')) throw new Error('Use an isolated Compose test project');
const origin = 'http://localhost:' + process.env.KIOT_PORT;
const credentials = JSON.parse(await readFile('.local/test/demo-accounts.json','utf8'));
const psql = ['compose','-p',project,'exec','-T','db','psql','-X','-U','kiot','-d','kiot','-v','ON_ERROR_STOP=1','-At'];
const sql = (statement) => execFileSync('docker',[...psql,'-c',statement],{encoding:'utf8'}).trim();

async function call(path,user,body,key=randomUUID()) {
  const reply = await fetch(origin + '/api/v1' + path,{
    method:body === undefined ? 'GET' : 'POST',
    headers:{Origin:origin,...(user ? {Cookie:user.cookie,'X-CSRF-Token':user.csrf}:{}),
      ...(body === undefined ? {} : {'Content-Type':'application/json','Idempotency-Key':key})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await reply.json();
  return {status:reply.status,value,csrf:value.csrfToken,cookie:reply.headers.get('set-cookie')?.split(';')[0]};
}
function ok(result,status=200) { assert.equal(result.status,status,result.value?.code); return result.value; }
function error(result,status,code) { assert.equal(result.status,status,result.value?.code); assert.equal(result.value.code,code); }

await test('M7 catalog, atomic counts, duplicate review and ledger', async (t) => {
  const [owner,manager,cashier] = await Promise.all(['chuquan.demo','quanly.demo','thungan.demo'].map(async (loginName) => {
    const result=await call('/auth/session',null,{loginName,password:credentials[loginName]+'-m0-verified'});
    ok(result);
    return result;
  }));
  const [branch,other]=owner.value.branches.map(({id})=>id);
  const a='/branches/'+branch+'/inventory', b='/branches/'+other+'/inventory';
  const period='?from=2020-01-01&to=2099-12-31';
  const report='/branches/'+branch+'/reports/inventory';
  const catalog=a+'/catalog';
  const amount = async (id) => ok(await call(a+'/balances',cashier)).items.find((item)=>item.inventoryItemId===id)?.onHand;
  const move = (id,direction,quantity) => call(a+'/movements',cashier,{inventoryItemId:id,direction,quantity,reason:'M7 fixture'});
  const submit = (lines,key) => call(a+'/counts',cashier,{countedAt:new Date().toISOString(),lines},key);
  const data=(id,book,count,reason)=>({inventoryItemId:id,expectedBookQty:book,countedQty:count,...(reason?{reason}:{})});
  const decide=(line,decision,reason)=>call(a+'/count-lines/'+line+'/decision',manager,{decision,...(reason?{reason}:{})});
  const canForm={code:'m7-can',name:'Lon nghiệm thu',unit:'lon',allowsFraction:false};
  let can, bean, saved;
  await t.test('FR-01/08 · shared catalog, branch opt-in and ledger-backed opening',async () => {
    error(await call(catalog,cashier),403,'ACTION_FORBIDDEN');
    error(await call(catalog,manager,canForm),403,'ACTION_FORBIDDEN');
    error(await call(catalog,owner,{...canForm,allowsFraction:true}),422,'INVALID_STOCK_UNIT');
    can=ok(await call(catalog,owner,canForm),201);
    bean=ok(await call(catalog,owner,{code:'M7-BEAN',name:'Hạt nghiệm thu',unit:'kg',allowsFraction:true}),201);
    error(await call(catalog,owner,canForm),409,'STOCK_CODE_EXISTS');
    error(await call(catalog+'/'+can.id,manager,{name:'Không được sửa'}),403,'ACTION_FORBIDDEN');
    ok(await call(catalog+'/'+can.id,owner,{name:'Lon đối soát'}));
    error(await call(b+'/catalog/'+can.id+'/tracking',manager,{}),404,'RESOURCE_NOT_FOUND');
    const key=randomUUID();
    const track=ok(await call(catalog+'/'+can.id+'/tracking',manager,{},key));
    assert.deepEqual(ok(await call(catalog+'/'+can.id+'/tracking',manager,{},key)),track);
    ok(await call(catalog+'/'+bean.id+'/tracking',manager,{}));
    assert.equal(await amount(can.id),'0');
    assert.equal(sql("SELECT count(*) FROM inventory_transactions WHERE inventory_item_id='"+can.id+"'"),'0');
    assert.ok(!ok(await call(b+'/balances',owner)).items.some((row)=>row.inventoryItemId===can.id));
    error(await move(can.id,'in','0.125'),422,'INVALID_BUSINESS_INPUT');
    ok(await move(can.id,'in','28'),201);
    ok(await move(bean.id,'in','0.125'),201);
  });
  await t.test('TC-11 · multi-item atomicity and concurrent duplicate blocking',async () => {
    const count=sql('SELECT count(*) FROM stock_counts');
    const clean=data(bean.id,'0.125','0.125');
    const short=data(can.id,'28','27','Thiếu một lon');
    error(await submit([clean,data(can.id,'28','27')]),422,'INVALID_BUSINESS_INPUT');
    error(await submit([data(bean.id,'0','0'),short]),409,'STOCK_BALANCE_CHANGED');
    assert.equal(sql('SELECT count(*) FROM stock_counts'),count);
    const pair=await inOrder(psql,"SELECT inventory_item_id FROM stock_balances WHERE branch_id='"+branch+"' AND inventory_item_id='"+can.id+"' FOR UPDATE",
      '%FROM stock_balances%FOR UPDATE OF b%',()=>submit([short]),()=>submit([short]));
    const first=ok(pair[0],201);
    error(pair[1],409,'STOCK_COUNT_PENDING');
    error(await submit([short,clean]),409,'STOCK_COUNT_PENDING');
    assert.equal(sql('SELECT count(*) FROM stock_counts'),String(Number(count)+1));
    ok(await decide(first.lines[0].id,'reject','Đếm lại theo phiếu nhiều dòng'),201);
    saved=ok(await submit([clean,short]),201);
    assert.deepEqual(saved.lines.map((row)=>row.status).sort(),['matched','pending']);
    assert.equal(await amount(can.id),'28');
  });
  await t.test('Legacy duplicate rows remain visible and require rejection before approval',async () => {
    const duplicate=randomUUID(), source=randomUUID(), actor=cashier.value.userId;
    sql("INSERT INTO stock_counts(id,branch_id,counted_at,business_date,counted_by) VALUES('"+source+"','"+branch+"',now(),current_date,'"+actor+"'); "+
      "INSERT INTO stock_count_lines(id,branch_id,stock_count_id,inventory_item_id,book_qty,counted_qty,reason) VALUES('"+duplicate+"','"+branch+"','"+source+"','"+can.id+"',28,27,'Mẫu trùng lịch sử')");
    const line=saved.lines.find((row)=>row.status==='pending').id;
    const queue=ok(await call(a+'/counts?status=pending&limit=100',manager)).items.filter((row)=>row.inventoryItemId===can.id);
    assert.equal(queue.length,2);
    assert.ok(queue.every((row)=>row.pendingSiblings===1));
    error(await decide(line,'approve'),409,'STOCK_COUNT_REVIEW_REQUIRED');
    assert.equal(await amount(can.id),'28');
    ok(await decide(duplicate,'reject','Trùng phiếu nguồn'),201);
    assert.equal(ok(await call(a+'/counts?stockCountId='+saved.id,manager)).items.find((row)=>row.id===line).pendingSiblings,0);
    ok(await move(can.id,'in','10'),201);
    const approved=ok(await decide(line,'approve','Đã đối chiếu'),201);
    assert.equal(approved.balance.onHand,'37');
    error(await decide(line,'approve'),409,'DECISION_ALREADY_RECORDED');
  });
  await t.test('AT-09 · report ledger, source count and branch isolation',async () => {
    const path=report+'/'+can.id+'/movements'+period;
    error(await call(path,cashier),403,'ACTION_FORBIDDEN');
    error(await call('/branches/'+other+'/reports/inventory/'+can.id+'/movements'+period,manager),404,'RESOURCE_NOT_FOUND');
    const edge=ok(await call(path+'&limit=1',manager));
    const rest=ok(await call(path+'&cursor='+edge.page.nextCursor,manager));
    const entries=[...edge.items,...rest.items];
    assert.deepEqual(entries.map((row)=>row.delta),['28','10','-1']);
    assert.equal(entries[2].stockCountId,saved.id);
    const source=ok(await call(a+'/counts?stockCountId='+saved.id,manager)).items;
    assert.equal(source.length,2);
    const row=source.find((line)=>line.id===entries[2].countLineId);
    assert.equal(row.countedBy,cashier.value.userId);
    assert.equal(row.decidedBy,manager.value.userId);
    assert.ok(row.countedByName && row.decidedByName && row.decidedAt);
    const totals=ok(await call(report+period,manager)).rows.find((row)=>row.inventoryItemId===can.id);
    assert.deepEqual([totals.openingQty,totals.inQty,totals.outQty,totals.adjustmentQty,totals.closingQty],['0','38','0','-1','37']);
  });
});
