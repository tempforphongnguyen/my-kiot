import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const project = process.env.KIOT_TEST_PROJECT;
if (!/^my-kiot-m0-test-[a-z0-9]+$/.test(project ?? '')) throw new Error('Run against an isolated Compose test project');
const origin = 'http://localhost:' + process.env.KIOT_PORT;
const passwords = JSON.parse(await readFile('.local/test/demo-accounts.json', 'utf8'));

function sql(statement) {
  return execFileSync('docker', ['compose', '-p', project, 'exec', '-T', 'db', 'psql', '-X', '-U', 'kiot', '-d', 'kiot', '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], { encoding: 'utf8' }).trim();
}
async function call(path, user, body, status = 200, code, key = randomUUID(), csrf = user?.csrf) {
  const response = await fetch(origin + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, ...(user ? { Cookie: user.cookie, 'X-CSRF-Token': csrf } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  if (code) assert.equal(value.code, code);
  return { value, cookie: response.headers.get('set-cookie')?.split(';')[0], csrf: value.csrfToken };
}
async function login(loginName) {
  return call('/auth/session', null, { loginName, password: passwords[loginName] + '-m0-verified' });
}

await test('M3 inventory and reporting on PostgreSQL', async (t) => {
  const [staff, cashier, manager, owner] = await Promise.all(['nhanvien.demo','thungan.demo','quanly.demo','chuquan.demo'].map(login));
  const [a, b] = owner.value.branches;
  const branch = (id) => '/branches/' + id;
  const inventory = (id) => branch(id) + '/inventory';
  const stock = inventory(a.id);
  const balance = async (code) => (await call(stock + '/balances', cashier)).value.items.find((item) => item.code === code);
  const can = (await balance('NUOC-LON')).inventoryItemId;
  const bean = (await balance('CAFE-HAT')).inventoryItemId;
  const change = (direction, quantity, inventoryItemId = can) => ({ direction, quantity, inventoryItemId, reason: 'M3 fixture' });
  const move = (direction, quantity, inventoryItemId) => call(stock + '/movements', cashier, change(direction, quantity, inventoryItemId), 201);
  const count = (expectedBookQty, countedQty, inventoryItemId = can, user = cashier) =>
    call(stock + '/counts', user, { countedAt: new Date().toISOString(), lines: [{ inventoryItemId, expectedBookQty, countedQty, reason: 'Đếm cuối ngày' }] }, 201);
  const decision = (lineId) => stock + '/count-lines/' + lineId + '/decision';
  const recorded = () => sql('SELECT count(*) FROM inventory_transactions');

  await t.test('role, active shift, branch, CSRF and exact quantities', async () => {
    await call(stock + '/balances', null, undefined, 401);
    await call(stock + '/balances', staff, undefined, 403, 'ACTION_FORBIDDEN');
    await call(inventory(b.id) + '/balances', cashier, undefined, 404);
    await call(stock + '/movements', cashier, change('in','1'), 403, 'CSRF_INVALID', randomUUID(), 'bad');
    await call(stock + '/movements', cashier, change('in','1.5'), 422, 'INVALID_BUSINESS_INPUT');
    assert.equal((await move('in','1.125',bean)).value.balance.onHand, '1.125');
    assert.equal((await move('out','0.125',bean)).value.balance.onHand, '1');
    assert.equal((await call(inventory(b.id) + '/balances', owner)).value.items.find((item) => item.code === 'CAFE-HAT').onHand, '0');
  });

  await t.test('TC-11 / AT-07: 28 → count 27 → receive 10 → approve once → 37', async () => {
    assert.equal((await balance('NUOC-LON')).onHand, '28');
    const saved = await count('28','27');
    const [line] = saved.value.lines;
    assert.equal(line.variance, '-1');
    assert.equal(line.status, 'pending');
    assert.equal((await balance('NUOC-LON')).onHand, '28');
    const approvals = await call(branch(a.id) + '/approvals?kind=stock_adjustment&status=pending', manager);
    assert.equal(approvals.value.items[0].targetId, line.id);
    await call(decision(line.id), cashier, { decision:'approve' }, 403, 'ACTION_FORBIDDEN');
    await call(inventory(b.id) + '/count-lines/' + line.id + '/decision', owner, { decision:'approve' }, 404);
    const key = randomUUID();
    const input = change('in','10');
    const added = await call(stock + '/movements', cashier, input, 201, undefined, key);
    assert.equal(added.value.balance.onHand, '38');
    assert.deepEqual((await call(stock + '/movements', cashier, input, 201, undefined, key)).value, added.value);
    await call(stock + '/movements', cashier, change('in','11'), 409, 'IDEMPOTENCY_KEY_REUSED', key);
    const history = (await call(stock + '/counts?status=pending', cashier)).value.items[0];
    assert.deepEqual([history.bookQty, history.currentQty, history.projectedQty], ['28','38','37']);
    const responses = await Promise.allSettled([
      call(decision(line.id), manager, { decision:'approve' }, 201),
      call(decision(line.id), manager, { decision:'approve' }, 201),
    ]);
    assert.equal(responses.filter(({status}) => status === 'fulfilled').length, 1);
    assert.match(responses.find(({status}) => status === 'rejected').reason.message, /DECISION_ALREADY_RECORDED/);
    assert.equal((await balance('NUOC-LON')).onHand, '37');
    assert.equal(sql("SELECT count(*) FROM inventory_transactions WHERE kind='adjustment'"), '1');
  });

  await t.test('T9-11: insufficient stock preserves balances, decision and ledger', async () => {
    await move('out','35');
    const [line] = (await count('2','0')).value.lines;
    await move('out','1');
    const before = recorded();
    await call(stock + '/movements', cashier, change('out','3'), 409, 'STOCK_INSUFFICIENT');
    await call(decision(line.id), manager, { decision:'approve' }, 409, 'STOCK_INSUFFICIENT');
    assert.equal(recorded(), before);
    assert.equal((await balance('NUOC-LON')).onHand, '1');
    assert.equal((await call(stock + '/counts?status=pending', cashier)).value.items[0].id, line.id);
    await call(decision(line.id), manager, { decision:'reject', reason:'Kiểm lại sau khi có biến động' }, 201);
    assert.equal(recorded(), before);
  });

  await t.test('TC-12: self-approval audit, stale count rollback and matched count', async () => {
    const first = sql('SELECT count(*) FROM stock_counts');
    const input = { countedAt: new Date().toISOString(), lines: [{ inventoryItemId: can, expectedBookQty: '2', countedQty: '2' }] };
    await call(stock + '/counts', cashier, input, 409, 'STOCK_BALANCE_CHANGED');
    await call(stock + '/counts', cashier, { ...input, lines: [{ ...input.lines[0], expectedBookQty: '1' }] }, 422, 'INVALID_BUSINESS_INPUT');
    assert.equal(sql('SELECT count(*) FROM stock_counts'), first);
    const [matched] = (await count('1','1')).value.lines;
    assert.equal(matched.status, 'matched');
    await call(decision(matched.id), manager, { decision:'approve' }, 422, 'INVALID_BUSINESS_INPUT');
    const [line] = (await count('1','2',can,manager)).value.lines;
    const result = (await call(decision(line.id), manager, { decision:'approve' }, 201)).value;
    assert.equal(result.balance.onHand, '2');
    const history = (await call(stock + '/counts?status=approved', manager)).value.items.find((entry) => entry.id === line.id);
    assert.equal(history.countedBy, manager.value.userId);
    assert.equal(history.decidedBy, manager.value.userId);
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE entity_id='" + result.decision.id + "' AND entity_type='stock_adjustment_decision'"), '1');
  });

  await t.test('TC-13 / AT-08–09: original overnight date, multi-branch totals, reconciled ledger and gifts', async () => {
    const period = 'from=2026-03-31&to=2026-04-01';
    const canMenu = (await call(branch(a.id) + '/menu', owner)).value.items.find((item) => item.code === 'NUOC-LON');
    const payment = (receivedAt, quantity) => ({ receivedAt, confirmedTotalVnd: String(quantity * 25000), items:[{ menuItemId:canMenu.id, quantity }] });
    const paid = (await call(branch(a.id) + '/backfill-bills', owner, payment('2026-04-01T01:30:00+07:00', 2), 201)).value.bill;
    await call(branch(b.id) + '/backfill-bills', owner, payment('2026-04-01T09:00:00+07:00', 3), 201);
    const bill = branch(a.id) + '/bills/' + paid.id;
    await call(bill + '/adjustments', owner, { action:'modify', expectedVersion:paid.version, reason:'Sửa số ly', changes:[{action:'set_quantity',itemId:paid.items[0].id,quantity:1}] }, 201);
    const report = (group, user, extra = '', status = 200) => call('/reports/revenue?' + period + '&groupBy=' + group + extra, user, undefined, status);
    const hourly = (await report('hour', owner)).value;
    assert.deepEqual(hourly.buckets.map((e) => [e.businessDate,e.hour,e.revenueVnd]), [['2026-03-31',1,'25000'],['2026-04-01',9,'75000']]);
    assert.equal(hourly.totalVnd, '100000');
    assert.deepEqual((await report('month',owner)).value.buckets.map((row) => row.month), ['2026-03','2026-04']);
    assert.equal((await report('day',manager)).value.totalVnd, '25000');
    await report('day', cashier, '', 403);
    await report('day', manager, '&branchId=' + b.id, 404);
    await call(branch(b.id) + '/reports/inventory?from=2026-03-31&to=2026-04-01', manager, undefined, 404);
    await call(branch(b.id) + '/approvals?kind=stock_adjustment', manager, undefined, 404);
    const night = (await call(branch(a.id) + '/backfill-bills', owner, payment('2026-01-01T01:30:00+07:00', 1), 201)).value.bill;
    const morning = (await call(branch(b.id) + '/backfill-bills', owner, payment('2026-01-01T07:00:00+07:00', 1), 201)).value.bill;
    assert.equal(night.businessDate, '2025-12-31');
    assert.equal(morning.businessDate, '2026-01-01');
    await call(branch(b.id) + '/bills/' + morning.id + '/history', manager, undefined, 404);
    const newYear = (await call('/reports/revenue?from=2025-12-31&to=2026-01-01&groupBy=hour', owner)).value;
    assert.deepEqual(newYear.buckets.map((row) => [row.businessDate, row.hour]), [['2025-12-31', 1], ['2026-01-01', 7]]);
    const stockReport = (await call(branch(a.id) + '/reports/inventory?from=2020-01-01&to=2099-12-31', owner)).value;
    const row = stockReport.rows.find((row) => row.inventoryItemId === can);
    assert.deepEqual([row.openingQty,row.inQty,row.outQty,row.adjustmentQty,row.closingQty], ['28','10','36','0','2']);
    assert.ok(stockReport.gifts.some((gift) => gift.status === 'rejected'));
    assert.equal((await call(branch(b.id) + '/reports/inventory?from=2020-01-01&to=2099-12-31', owner)).value.rows.find((row) => row.inventoryItemId === can).closingQty,'20');
  });
});
