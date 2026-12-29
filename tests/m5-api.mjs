import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inOrder } from './lock-order.mjs';
import { test } from 'node:test';

const project = process.env.KIOT_TEST_PROJECT;
if (!/^my-kiot-m0-test-[a-z0-9]+$/.test(project ?? '')) throw new Error('Run against an isolated Compose test project');
const origin = 'http://localhost:' + process.env.KIOT_PORT;
const passwords = JSON.parse(await readFile('.local/test/demo-accounts.json', 'utf8'));
const psql = ['compose','-p',project,'exec','-T','db','psql','-X','-U','kiot','-d','kiot','-v','ON_ERROR_STOP=1','-At'];

function sql(statement) {
  return execFileSync('docker', [...psql, '-c', statement], { encoding: 'utf8' }).trim();
}

async function call(path, user, body, { key = randomUUID(), csrf = user?.csrf } = {}) {
  const response = await fetch(origin + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, ...(user ? { Cookie: user.cookie, 'X-CSRF-Token': csrf } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = response.status === 204 ? null : await response.json();
  return { status: response.status, value, cookie: response.headers.get('set-cookie')?.split(';')[0], csrf: value?.csrfToken };
}
function ok(result, status = 200) {
  assert.equal(result.status, status, result.value?.code ?? 'unexpected HTTP status');
  return result.value;
}
function problem(result, status, code) {
  assert.equal(result.status, status, result.value?.code);
  assert.equal(result.value.code, code);
}
async function login(loginName, password = passwords[loginName] + '-m0-verified') {
  const reply = await call('/auth/session', null, { loginName, password });
  ok(reply);
  return reply;
}

await test('M5 shift operations and deterministic transaction ordering', async (t) => {
  const [manager, owner, cashier, staff] = await Promise.all(['quanly.demo','chuquan.demo','thungan.demo','nhanvien.demo'].map((name) => login(name)));
  const [a, b] = owner.value.branches.map((branch) => '/branches/' + branch.id);
  const branchId = owner.value.branches[0].id;
  const otherId = owner.value.branches[1].id;
  const active = { startsAt: new Date(Date.now()-60_000).toISOString(), endsAt: new Date(Date.now()+3_600_000).toISOString() };
  const table = ok(await call(a + '/tables', staff)).items[0];
  const milk = ok(await call(a + '/menu', staff)).items.find((item) => item.code === 'CAFE-SUA');
  const bills = a + '/bills';
  const payment = (bill) => ({ mode:'manual_backfill', expectedVersion:bill.version, confirmedTotalVnd:bill.effectiveTotalVnd, receivedAt:'2026-06-01T01:30:00+07:00' });
  const settle = (bill) => call(bills + '/' + bill.id + '/cash-payment', cashier, payment(bill));
  const add = (bill, actor, quantity=1) => call(bills + '/' + bill.id + '/items', actor, { expectedVersion:bill.version, menuItemId:milk.id, quantity });
  async function newWorker(loginName, scope) {
    const account = ok(await call('/accounts', owner, { loginName, displayName:loginName, role:'staff', branchIds:[scope] }), 201);
    const initial = await login(loginName, account.temporaryPassword);
    const chosen = randomUUID() + '-fixture';
    ok(await call('/auth/password-change', initial, { currentPassword:account.temporaryPassword,newPassword:chosen }), 204);
    return login(loginName, chosen);
  }

  let secondStaff;
  let thirdStaff;
  await t.test('FR-01: scoped scheduling, live permissions, replay and audit', async () => {
    secondStaff = await newWorker('m5.staff2', branchId);
    thirdStaff = await newWorker('m5.staff3', branchId);
    const outside = await newWorker('m5.other', otherId);
    problem(await call(a + '/shifts', cashier), 403, 'ACTION_FORBIDDEN');
    problem(await call(b + '/shifts', manager, active), 404, 'RESOURCE_NOT_FOUND');
    problem(await call(a + '/shifts', manager, active, { csrf:'wrong' }), 403, 'CSRF_INVALID');
    problem(await call(a + '/shifts', manager, { startsAt:active.endsAt, endsAt:active.startsAt }), 422, 'INVALID_SHIFT_PERIOD');
    assert.equal(ok(await call('/branches', secondStaff)).items.length, 0);
    problem(await call(a + '/tables', secondStaff), 404, 'RESOURCE_NOT_FOUND');
    const key = randomUUID();
    const shift = ok(await call(a + '/shifts', manager, active, {key}), 201);
    assert.equal(ok(await call(a + '/shifts', manager, active, {key}), 201).id, shift.id);
    const otherShift = ok(await call(b + '/shifts', owner, active), 201);
    const assignments = a + '/shifts/' + shift.id + '/assignments';
    problem(await call(a + '/shifts/' + otherShift.id + '/assignments', manager, { userId:secondStaff.value.userId, assigned:true }), 404, 'RESOURCE_NOT_FOUND');
    problem(await call(assignments, manager, { userId:outside.value.userId, assigned:true }), 404, 'RESOURCE_NOT_FOUND');
    problem(await call(assignments, manager, { userId:owner.value.userId, assigned:true }), 404, 'RESOURCE_NOT_FOUND');
    assert.ok(ok(await call(a + '/shift-workers', manager)).items.some((worker) => worker.id === secondStaff.value.userId));
    assert.ok(!ok(await call(a + '/shift-workers', manager)).items.some((worker) => worker.id === outside.value.userId));
    for (const person of [secondStaff, thirdStaff]) {
      const change = { userId:person.value.userId, assigned:true };
      const assignKey = randomUUID();
      const result = ok(await call(assignments, manager, change, {key:assignKey}));
      assert.deepEqual(ok(await call(assignments, manager, change, {key:assignKey})), result);
      problem(await call(assignments, manager, change), 409, 'SHIFT_ASSIGNMENT_UNCHANGED');
      assert.equal(ok(await call(a + '/tables', person)).items[0].id, table.id);
    }
    const roster = ok(await call(a + '/shifts', manager)).items.find((row) => row.id === shift.id);
    assert.equal(roster.workers.length, 2);
    ok(await call(assignments, manager, { userId:thirdStaff.value.userId, assigned:false }));
    problem(await call(a + '/tables', thirdStaff), 404, 'RESOURCE_NOT_FOUND');
    ok(await call(assignments, manager, { userId:thirdStaff.value.userId, assigned:true }));
    const audit = sql("SELECT count(*) FROM audit_logs WHERE entity_id='" + shift.id + "' AND actor_id='" + manager.value.userId + "' AND entity_type='shift' AND recorded_at IS NOT NULL");
    assert.equal(audit, '5');
    assert.equal(sql("SELECT details->>'userId' FROM audit_logs WHERE entity_id='" + shift.id + "' AND action='shift_worker_removed'"), thirdStaff.value.userId);
    const future = ok(await call(a + '/shifts', manager, {
      startsAt:new Date(Date.now()+7_200_000).toISOString(), endsAt:new Date(Date.now()+10_800_000).toISOString(),
    }), 201);
    const futureOnly = await newWorker('m5.future', branchId);
    ok(await call(a + '/shifts/' + future.id + '/assignments', manager, { userId:futureOnly.value.userId, assigned:true }));
    problem(await call(a + '/tables', futureOnly), 404, 'RESOURCE_NOT_FOUND');
  });

  await t.test('TC-14: three staff sessions and cashier, add and checkout in both orders', async () => {
    const queue = '%FROM bills WHERE branch_id=%FOR UPDATE%';
    for (const addFirst of [true, false]) {
      let bill = ok(await call(bills, staff, { tableId:table.id }),201);
      bill = ok(await add(bill, secondStaff),201);
      const addItem = () => add(bill, thirdStaff);
      const checkOut = () => settle(bill);
      const [first, second] = await inOrder(psql,"SELECT id FROM bills WHERE id='" + bill.id + "' FOR UPDATE", queue,
        addFirst ? addItem : checkOut, addFirst ? checkOut : addItem);
      ok(first, 201);
      problem(second, 409, addFirst ? 'BILL_VERSION_CONFLICT' : 'BILL_ALREADY_PAID');
      if (addFirst) assert.equal(ok(await settle(first.value),201).payment.amountVnd, '80000');
      else assert.equal(first.value.payment.amountVnd, '40000');
      assert.equal(sql("SELECT count(*) FROM payments WHERE bill_id='" + bill.id + "'"), '1');
    }
  });

  await t.test('T9-04: gift rejection and checkout in both orders', async () => {
    for (const rejectFirst of [true, false]) {
      let bill = ok(await call(bills, staff, { tableId:table.id }),201);
      bill = ok(await add(bill, staff),201);
      const gift = ok(await call(bills + '/' + bill.id + '/items/' + bill.items[0].id + '/events', staff, {
        type:'gift',expectedVersion:bill.version,quantity:1,reasonCode:'M5 fixture',
      }),201);
      const reject = () => call(a+'/gift-events/'+gift.event.id+'/decision', manager, {decision:'reject',reason:'Kiểm tra thứ tự'});
      const close = () => settle(gift.bill);
      const [first, second] = await inOrder(psql,"SELECT id FROM dining_tables WHERE id='" + table.id + "' FOR UPDATE", '%FROM dining_tables%FOR UPDATE%',
        rejectFirst ? reject : close, rejectFirst ? close : reject);
      ok(first, 201);
      if (rejectFirst) {
        problem(second,409,'BILL_VERSION_CONFLICT');
        const billNow = ok(await call(bills + '/' + bill.id, cashier));
        assert.equal(ok(await settle(billNow),201).payment.amountVnd,'40000');
      } else {
        ok(second,201);
        assert.equal(first.value.payment.amountVnd,'0');
        assert.equal(ok(await call(bills + '/' + bill.id, cashier)).effectiveTotalVnd,'0');
      }
      assert.equal(sql("SELECT count(*) FROM payments WHERE bill_id='" + bill.id + "'"), '1');
    }
  });

  await t.test('T9-11: manual output and stock decision in both orders', async () => {
    const stock = a + '/inventory';
    const get = async () => ok(await call(stock + '/balances', cashier)).items.find((item) => item.code === 'NUOC-LON');
    const item = (await get()).inventoryItemId;
    const move = (direction,quantity) => call(stock+'/movements',cashier,{inventoryItemId:item,direction,quantity});
    const baseline = Number((await get()).onHand);
    for (const issueFirst of [true,false]) {
      const current = Number((await get()).onHand);
      if (current < 2) ok(await move('in',String(2-current)),201);
      if (current > 2) ok(await move('out',String(current-2)),201);
      const line = ok(await call(stock+'/counts',cashier,{countedAt:new Date().toISOString(),lines:[{
        inventoryItemId:item,expectedBookQty:'2',countedQty:'0',reason:'Thiếu kiểm đếm',
      }]}),201).lines[0];
      const issue = () => move('out','1');
      const approve = () => call(stock+'/count-lines/'+line.id+'/decision',manager,{decision:'approve'});
      const [first, second] = await inOrder(psql,"SELECT on_hand FROM stock_balances WHERE branch_id='" + branchId +
        "' AND inventory_item_id='" + item + "' FOR UPDATE", '%FROM stock_balances%FOR UPDATE OF b%',
        issueFirst ? issue : approve, issueFirst ? approve : issue);
      ok(first,201);
      problem(second,409,'STOCK_INSUFFICIENT');
      assert.equal((await get()).onHand,issueFirst?'1':'0');
      assert.equal(sql("SELECT count(*) FROM stock_adjustment_decisions WHERE line_id='" + line.id + "'"),issueFirst?'0':'1');
      if (issueFirst) ok(await call(stock+'/count-lines/'+line.id+'/decision',manager,{decision:'reject',reason:'Kiểm lại sau khi đã xuất'}),201);
    }
    if (baseline > 0) ok(await move('in',String(baseline)),201);
  });
});
