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

async function call(path,user,body,{ key = randomUUID(), csrf = user?.csrf } = {}) {
  const reply = await fetch(origin + '/api/v1' + path,{
    method: body === undefined ? 'GET' : 'POST',
    headers:{Origin:origin,...(user ? {Cookie:user.cookie,'X-CSRF-Token':csrf} : {}),
      ...(body === undefined ? {} : {'Content-Type':'application/json','Idempotency-Key':key})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await reply.json();
  return {status:reply.status,value,csrf:value.csrfToken,cookie:reply.headers.get('set-cookie')?.split(';')[0]};
}
function ok(result,status=200) {
  assert.equal(result.status,status,result.value?.code);
  return result.value;
}
function error(result,status,code) {
  assert.equal(result.status,status,result.value?.code);
  assert.equal(result.value.code,code);
}

await test('M6 catalog, historical receipt pricing and table lifecycle',async (t) => {
  const [owner,manager,staff,cashier] = await Promise.all(['chuquan.demo','quanly.demo','nhanvien.demo','thungan.demo'].map(async (loginName) => {
    const result = await call('/auth/session',null,{loginName,password:credentials[loginName] + '-m0-verified'});
    ok(result);
    return result;
  }));
  const [a,b] = owner.value.branches.map(({id}) => '/branches/'+id);
  const [branchA,branchB] = owner.value.branches.map(({id}) => id);
  const admin = (branch) => branch + '/catalog';
  const offer = (branch,id) => admin(branch) + '/offers/' + id;
  const billPath = (id) => a + '/bills/' + id;
  const at = '2026-06-02T09:30:00+07:00';
  let item;
  let aOffer;
  let bOffer;

  await t.test('FR-01/02: shared menu, configured offers, scope and audit',async () => {
    const form = {code:'tea-m6',name:'Trà thử'};
    const key = randomUUID();
    error(await call(admin(a)+'/menu',manager,form),403,'ACTION_FORBIDDEN');
    error(await call(admin(a)+'/menu',cashier),403,'ACTION_FORBIDDEN');
    error(await call(admin(b)+'/tables',manager),404,'RESOURCE_NOT_FOUND');
    error(await call(admin(a)+'/menu',owner,form,{csrf:'invalid'}),403,'CSRF_INVALID');
    item = ok(await call(admin(a)+'/menu',owner,form,{key}),201);
    assert.equal(item.code,'TEA-M6');
    assert.deepEqual(ok(await call(admin(a)+'/menu',owner,form,{key}),201),item);
    error(await call(admin(a)+'/menu',owner,{...form,code:'TEA-M6'}),409,'MENU_CODE_EXISTS');
    assert.ok(!ok(await call(a+'/menu',staff)).items.find((row)=>row.id===item.id));
    error(await call(offer(b,item.id),manager,{priceVnd:'45000',active:true}),404,'RESOURCE_NOT_FOUND');
    error(await call(offer(a,item.id),manager,{priceVnd:'40.5',active:true}),422,'INVALID_BUSINESS_INPUT');
    aOffer = ok(await call(offer(a,item.id),manager,{priceVnd:'40000',active:true}));
    bOffer = ok(await call(offer(b,item.id),owner,{priceVnd:'45000',active:true}));
    assert.equal(ok(await call(a+'/menu',staff)).items.find((row)=>row.id===item.id).priceVnd,'40000');
    assert.equal(ok(await call(b+'/menu',owner)).items.find((row)=>row.id===item.id).priceVnd,'45000');
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE entity_id='"+item.id+"' AND action='catalog_menu_created'"),'1');
  });

  await t.test('T9-10: old lines keep their name and price; stale quote is blocked',async () => {
    const table = ok(await call(a+'/tables',staff)).items[0];
    const initial = ok(await call(a+'/bills',staff,{tableId:table.id}),201);
    const add = (bill,price) => call(billPath(bill.id)+'/items',staff,{
      expectedVersion:bill.version,menuItemId:item.id,quantity:1,expectedUnitPriceVnd:price,
    });
    const first = ok(await add(initial,'40000'),201);
    ok(await call(offer(a,item.id),manager,{priceVnd:'42000',active:true}));
    error(await add(first,'40000'),409,'MENU_PRICE_CHANGED');
    assert.equal(ok(await call(billPath(first.id),staff)).version,first.version);
    ok(await call(admin(a)+'/menu/'+item.id,owner,{name:'Trà đổi tên',active:true}));
    const second = ok(await add(first,'42000'),201);
    assert.deepEqual(second.items.map((row)=>[row.name,row.unitPriceVnd]).sort((x,y)=>Number(x[1])-Number(y[1])),[['Trà thử','40000'],['Trà đổi tên','42000']]);
    assert.equal(ok(await call(b+'/menu',owner)).items.find((row)=>row.id===item.id).priceVnd,'45000');
    const audit = JSON.parse(sql("SELECT details FROM audit_logs WHERE entity_id='"+aOffer.id+"' AND details->'before'->>'priceVnd'='40000'"));
    assert.equal(audit.after.priceVnd,'42000');
    ok(await call(offer(a,item.id),manager,{priceVnd:'42000',active:false}));
    assert.ok(!ok(await call(a+'/menu',staff)).items.some((row)=>row.id===item.id));
    assert.ok(ok(await call(b+'/menu',owner)).items.some((row)=>row.id===item.id));
    ok(await call(admin(a)+'/menu/'+item.id,owner,{name:'Trà đổi tên',active:false}));
    assert.ok(!ok(await call(b+'/menu',owner)).items.some((row)=>row.id===item.id));
    const receivedAt='2026-06-02T08:30:00+07:00';
    const paid=ok(await call(billPath(second.id)+'/cash-payment',cashier,{
      mode:'manual_backfill',receivedAt,expectedVersion:second.version,confirmedTotalVnd:'82000',
    }),201);
    assert.equal(paid.bill.effectiveTotalVnd,'82000');
  });

  await t.test('FR-05: price at receipt on both sides of the boundary and unavailable history',async () => {
    // Shift only synthetic history to fixed in-hours times. The admin routes wrote all snapshots.
    const setTimeline = (table,idColumn,id) => sql("WITH ordered AS (SELECT effective_at,row_number() OVER(ORDER BY effective_at) AS n FROM "+
      table+" WHERE "+idColumn+"='"+id+"') UPDATE "+table+" h SET effective_at='2026-06-02T09:00:00+07:00'::timestamptz+(ordered.n-1)*interval '1 hour' "+
      "FROM ordered WHERE h."+idColumn+"='"+id+"' AND h.effective_at=ordered.effective_at");
    setTimeline('menu_item_versions','menu_item_id',item.id);
    setTimeline('branch_menu_versions','branch_menu_item_id',aOffer.id);
    setTimeline('branch_menu_versions','branch_menu_item_id',bOffer.id);
    const quote = (branch,stamp,user) => call(branch+'/backfill-menu?'+new URLSearchParams({receivedAt:stamp}),user);
    const draft = (stamp,amount) => ({receivedAt:stamp,confirmedTotalVnd:amount,items:[{menuItemId:item.id,quantity:1}]});
    error(await quote(a,at,staff),403,'ACTION_FORBIDDEN');
    assert.equal(ok(await quote(a,at,cashier)).items.find((row)=>row.id===item.id).priceVnd,'40000');
    assert.equal(ok(await quote(b,at,owner)).items.find((row)=>row.id===item.id).priceVnd,'45000');
    assert.equal(ok(await quote(a,'2026-06-02T10:00:00+07:00',cashier)).items.find((row)=>row.id===item.id).priceVnd,'42000');
    const count = sql('SELECT count(*) FROM payments');
    error(await call(a+'/backfill-bills',cashier,draft(at,'42000')),409,'BILL_TOTAL_CHANGED');
    error(await call(a+'/backfill-bills',cashier,draft('2026-06-02T08:59:59+07:00','40000')),422,'MENU_HISTORY_UNAVAILABLE');
    error(await call(a+'/backfill-bills',cashier,draft('2026-06-02T11:00:00+07:00','42000')),422,'MENU_HISTORY_UNAVAILABLE');
    assert.equal(sql('SELECT count(*) FROM payments'),count);
    const old = ok(await call(a+'/backfill-bills',cashier,draft(at,'40000')),201);
    assert.equal(old.bill.items[0].name,'Trà thử');
    assert.equal(old.payment.amountVnd,'40000');
    assert.equal(ok(await call(a+'/backfill-bills',cashier,draft('2026-06-02T10:00:00+07:00','42000')),201).payment.amountVnd,'42000');
    assert.ok(ok(await call(admin(a)+'/menu',manager)).items.some((row)=>row.id===item.id && !row.active && !row.selling));
    ok(await call(admin(a)+'/menu/'+item.id,owner,{name:'Trà đổi tên',active:true}));
    ok(await call(offer(a,item.id),manager,{priceVnd:'42000',active:true}));
  });

  await t.test('FR-02/03: table codes, split bills, reactivation and both lock orders',async () => {
    const table=ok(await call(admin(a)+'/tables',manager,{code:'m6-table',name:'Bàn thử M6'}),201);
    error(await call(admin(a)+'/tables',manager,{code:'M6-TABLE',name:'Trùng'}),409,'TABLE_CODE_EXISTS');
    const another=ok(await call(admin(b)+'/tables',owner,{code:'M6-TABLE',name:'Bàn B'}),201);
    error(await call(admin(a)+'/tables/'+another.id,manager,{name:'Không được',active:false}),404,'RESOURCE_NOT_FOUND');
    const update=(active) => call(admin(a)+'/tables/'+table.id,manager,{name:'Bàn thử M6 đổi tên',active});
    const open=() => call(a+'/bills',staff,{tableId:table.id});
    const reopen=async () => {ok(await update(true));};
    const first=ok(await open(),201);
    const bill=ok(await call(billPath(first.id)+'/items',staff,{expectedVersion:first.version,menuItemId:item.id,quantity:2,expectedUnitPriceVnd:'42000'}),201);
    const split=ok(await call(billPath(first.id)+'/splits',cashier,{expectedVersion:bill.version,items:[{itemId:bill.items[0].id,quantity:1}]}),201);
    const pay = (part) => call(billPath(part.id)+'/cash-payment',cashier,{mode:'manual_backfill',receivedAt:at,expectedVersion:part.version,confirmedTotalVnd:'42000'});
    error(await update(false),409,'TABLE_HAS_OPEN_BILLS');
    ok(await pay(split.originalBill),201);
    error(await update(false),409,'TABLE_HAS_OPEN_BILLS');
    ok(await pay(split.newBill),201);
    ok(await update(false));
    assert.ok(!ok(await call(a+'/tables',staff)).items.some((row)=>row.id===table.id));
    assert.equal(ok(await call(billPath(first.id),cashier)).status,'paid');
    for (const openFirst of [true,false]) {
      await reopen();
      const order=await inOrder(psql,"SELECT id FROM dining_tables WHERE id='"+table.id+"' FOR UPDATE",
        '%FROM dining_tables WHERE branch_id=%FOR UPDATE%', openFirst?open:()=>update(false),openFirst?()=>update(false):open);
      if (openFirst) {
        const opened=ok(order[0],201);
        error(order[1],409,'TABLE_HAS_OPEN_BILLS');
        ok(await call(billPath(opened.id)+'/cancel-empty',staff,{expectedVersion:opened.version}));
      } else {
        ok(order[0]);
        error(order[1],404,'RESOURCE_NOT_FOUND');
      }
    }
    assert.equal(sql("SELECT count(*) FROM bills WHERE branch_id='"+branchA+"' AND table_id='"+table.id+"' AND status='open'"),'0');
    assert.equal(sql("SELECT count(*) FROM dining_tables WHERE branch_id='"+branchB+"' AND code='M6-TABLE' AND active"),'1');
  });
});
