import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const project = process.env.KIOT_TEST_PROJECT;
if (!/^my-kiot-m0-test-[a-z0-9]+$/.test(project ?? '')) throw new Error('Run against an isolated Compose test project');
const url = `http://localhost:${process.env.KIOT_PORT}`;
const creds = JSON.parse(await readFile('.local/test/demo-accounts.json', 'utf8'));

function sql(statement) {
  return execFileSync('docker', ['compose', '-p', project, 'exec', '-T', 'db', 'psql', '-X', '-U', 'kiot', '-d', 'kiot', '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], { encoding: 'utf8' }).trim();
}

async function request(path, session, { method = 'GET', body, key = randomUUID(), csrf = true } = {}) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: {
      Origin: url,
      ...(session ? { Cookie: session.cookie, ...(csrf ? { 'X-CSRF-Token': session.csrf } : {}) } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const pdf = response.headers.get('content-type')?.includes('application/pdf');
  return { response, value: pdf ? Buffer.from(await response.arrayBuffer()) : await response.json() };
}

function ok(result, status = 200) {
  assert.equal(result.response.status, status, `HTTP ${result.response.status}: ${result.value?.code ?? result.value?.title ?? 'unexpected'}`);
  return result.value;
}

function error(result, status, code) {
  assert.equal(result.response.status, status, result.value?.code);
  assert.equal(result.value.code, code);
}

async function login(loginName) {
  const result = await request('/auth/session', null, { method: 'POST', body: { loginName, password: `${creds[loginName]}-m0-verified` } });
  const value = ok(result);
  return { cookie: result.response.headers.get('set-cookie').split(';')[0], csrf: value.csrfToken, branches: value.branches };
}

await test('M1b sales with real PostgreSQL', async (t) => {
  const staff = await login('nhanvien.demo');
  const manager = await login('quanly.demo');
  const owner = await login('chuquan.demo');
  const [branchA, branchB] = owner.branches;
  const a = `/branches/${branchA.id}`;
  const b = `/branches/${branchB.id}`;
  const table = ok(await request(`${a}/tables`, staff)).items[0];
  const menu = ok(await request(`${a}/menu`, staff)).items;
  const milk = menu.find((item) => item.code === 'CAFE-SUA');
  const can = menu.find((item) => item.code === 'NUOC-LON');
  const post = (path, session, body, key) => request(path, session, { method: 'POST', body, key });
  const bills = `${a}/bills`;
  const tableState = async () => ok(await request(`${a}/tables`, manager)).items[0].openBillIds;
  const add = async (bill, item, quantity) => ok(await post(`${bills}/${bill.id}/items`, staff, { menuItemId: item.id, quantity, expectedVersion: bill.version }), 201);
  const newBill = async () => ok(await post(bills, staff, { tableId: table.id }), 201);
  const local = new Date(Date.now() + 7 * 3_600_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const outside = minutes >= 91 && minutes < 420;
  const mode = outside ? {mode:'manual_backfill',receivedAt:'2026-06-01T01:30:00+07:00'} : {mode:'direct'};
  const cash = (bill, override = {}) => ({ ...mode, expectedVersion: bill.version, confirmedTotalVnd: bill.effectiveTotalVnd, ...override });
  const history = async (bill) => ok(await request(`${bills}/${bill.id}/history`, manager)).items;
  let original;

  await t.test('TC-01, TC-02 and T9-09/10: branch pricing, bill, optimistic checks and PDF 80 mm', async () => {
    error(await request(`${b}/menu`, staff), 404, 'RESOURCE_NOT_FOUND');
    const bMenu = ok(await request(`${b}/menu`, owner)).items;
    assert.equal(bMenu.find((item) => item.id === milk.id).priceVnd, '45000');
    assert.equal(milk.priceVnd, '40000');
    error(await request(bills, staff, { method: 'POST', csrf: false, body: { tableId: table.id } }), 403, 'CSRF_INVALID');
    const attempts = await Promise.all([post(bills, staff, { tableId: table.id }), post(bills, manager, { tableId: table.id })]);
    original = ok(attempts.find((result) => result.response.status === 201), 201);
    error(attempts.find((result) => result.response.status === 409), 409, 'BILL_ALREADY_OPEN');
    error(await request(`${b}/bills/${original.id}`, owner), 404, 'RESOURCE_NOT_FOUND');
    original = await add(original, milk, 2);
    original = await add(original, can, 3);
    const line = original.items.find((item) => item.menuItemId === milk.id);
    const recipe = { action: 'set_quantity', quantity: 1, expectedVersion: original.version };
    const key = randomUUID();
    original = ok(await request(`${bills}/${original.id}/items/${line.id}`, staff, { method: 'PATCH', body: recipe, key }));
    const retry = ok(await request(`${bills}/${original.id}/items/${line.id}`, staff, { method: 'PATCH', body: recipe, key }));
    assert.equal(retry.version, original.version);
    error(await request(`${bills}/${original.id}/items/${line.id}`, staff, { method: 'PATCH', body: { ...recipe, quantity: 2 }, key }), 409, 'IDEMPOTENCY_KEY_REUSED');
    const preview = ok(await request(`${bills}/${original.id}/preview`, staff));
    assert.equal(preview.totalVnd, '115000');
    assert.equal(preview.items.length, 2);
    error(await request(`${bills}/${original.id}/preview.pdf?version=${preview.version - 1}`, staff), 409, 'BILL_VERSION_CONFLICT');
    const pdf = await request(`${bills}/${original.id}/preview.pdf?version=${preview.version}`, staff);
    assert.equal(pdf.response.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.response.headers.get('content-disposition'), /^inline/);
    const bytes = ok(pdf).toString('latin1');
    assert.match(bytes, /^%PDF-/);
    const width = bytes.match(/\/MediaBox\s*\[\s*0(?:\.0+)?\s+0(?:\.0+)?\s+(\d+(?:\.\d+)?)/)?.[1];
    assert.ok(width && Math.abs(Number(width) - 226.77) < 0.1, `Unexpected receipt width: ${width}`);
  });

  await t.test('NFR-01: roll back a split when writing its second child line fails', async () => {
    const firstLine = original.items.find((item) => item.menuItemId === can.id);
    const secondLine = original.items.find((item) => item.menuItemId === milk.id);
    const key = randomUUID();
    const beforeCount = sql('SELECT count(*) FROM bills');
    // Both requested moves are valid. Fail only at the second INSERT, after the first move.
    sql("CREATE FUNCTION m4_fail_split() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN " +
      "IF NEW.source_bill_item_id = ''" + secondLine.id + "''::uuid THEN RAISE EXCEPTION ''M4 injected test failure''; END IF; RETURN NEW; END'; " +
      "CREATE TRIGGER m4_fail_split BEFORE INSERT ON bill_items FOR EACH ROW EXECUTE FUNCTION m4_fail_split()");
    try {
      const result = await post(bills + '/' + original.id + '/splits', manager, {
        expectedVersion: original.version,
        items: [{ itemId: firstLine.id, quantity: 1 }, { itemId: secondLine.id, quantity: 1 }],
      }, key);
      error(result, 500, 'INTERNAL_ERROR');
      assert.equal(sql('SELECT count(*) FROM bills'), beforeCount);
      assert.deepEqual(await tableState(), [original.id]);
      assert.deepEqual(ok(await request(bills + '/' + original.id, manager)), original);
      assert.equal(sql("SELECT count(*) FROM idempotency_records WHERE request_key='" + key + "'"), '0');
    } finally {
      sql('DROP TRIGGER m4_fail_split ON bill_items; DROP FUNCTION m4_fail_split()');
    }
  });

  await t.test('TC-03/04/05: partial split, table lifecycle, permissions and duplicate checkout', async () => {
    const line = original.items.find((item) => item.menuItemId === can.id);
    const split = { expectedVersion: original.version, items: [{ itemId: line.id, quantity: 1 }] };
    error(await post(`${bills}/${original.id}/splits`, staff, split), 403, 'ACTION_FORBIDDEN');
    error(await post(`${bills}/${original.id}/splits`, manager, { ...split, items: original.items.map((item) => ({ itemId: item.id, quantity: item.quantity })) }), 422, 'SPLIT_WOULD_EMPTY_BILL');
    error(await post(`${bills}/${original.id}/splits`, manager, { ...split, items: [{ itemId: line.id, quantity: 4 }] }), 422, 'INVALID_BUSINESS_INPUT');
    const result = ok(await post(`${bills}/${original.id}/splits`, manager, split), 201);
    const parent = result.originalBill;
    const child = result.newBill;
    assert.equal(child.parentBillId, original.id);
    assert.equal(child.items[0].quantity, 1);
    assert.equal(parent.items.find((item) => item.id === line.id).quantity, 2);
    assert.equal(BigInt(parent.effectiveTotalVnd) + BigInt(child.effectiveTotalVnd), 115000n);
    assert.equal((await tableState()).length, 2);
    error(await post(`${bills}/${child.id}/cash-payment`, staff, cash(child)), 403, 'ACTION_FORBIDDEN');
    const key = randomUUID();
    if (outside) {
      const direct = {mode:'direct',expectedVersion:child.version,confirmedTotalVnd:child.effectiveTotalVnd};
      error(await post(bills + '/' + child.id + '/cash-payment', manager, direct), 422, 'INVALID_BUSINESS_INPUT');
    }
    // Race different users/keys on one bill; a replay of the winner uses its original key.
    const [left, right] = await Promise.all([
      post(`${bills}/${child.id}/cash-payment`, manager, cash(child), key),
      post(`${bills}/${child.id}/cash-payment`, owner, cash(child)),
    ]);
    assert.deepEqual([left.response.status, right.response.status].sort(), [201, 409]);
    if (left.response.status === 201) {
      const replay = ok(await post(`${bills}/${child.id}/cash-payment`, manager, cash(child), key), 201);
      assert.equal(replay.payment.id, left.value.payment.id);
    }
    assert.equal(sql(`SELECT count(*) FROM payments WHERE bill_id='${child.id}'`), '1');
    assert.deepEqual(await tableState(), [parent.id]);
    error(await post(`${bills}/${child.id}/splits`, manager, split), 409, 'BILL_ALREADY_PAID');
    const paymentKey = randomUUID();
    const payment = ok(await post(`${bills}/${parent.id}/cash-payment`, manager, cash(parent), paymentKey), 201);
    const paymentReplay = ok(await post(`${bills}/${parent.id}/cash-payment`, manager, cash(parent), paymentKey), 201);
    assert.equal(paymentReplay.payment.id, payment.payment.id);
    assert.equal(payment.payment.amountVnd, '90000');
    assert.equal((await tableState()).length, 0);
    assert.equal((await history(parent))[0].action, 'close');
  });

  await t.test('TC-06/07, AT-03/04 and T9-05: both backfill paths use actual time and reject mismatches atomically', async () => {
    const bill = await add(await newBill(), milk, 4);
    const collected = '2026-06-01T01:30:00+07:00';
    const fields = { mode: 'manual_backfill', receivedAt: collected };
    error(await post(`${bills}/${bill.id}/cash-payment`, manager, cash(bill, { ...fields, confirmedTotalVnd: '150000' })), 409, 'BILL_TOTAL_CHANGED');
    assert.deepEqual(await tableState(), [bill.id]);
    const result = ok(await post(`${bills}/${bill.id}/cash-payment`, manager, cash(bill, fields)), 201);
    assert.equal(result.bill.billNo, bill.billNo);
    assert.equal(result.bill.businessDate, '2026-05-31');
    assert.equal(Date.parse(result.payment.receivedAt), Date.parse(collected));
    assert.ok(Date.parse(result.payment.recordedAt) > Date.parse(result.payment.receivedAt));
    assert.deepEqual(await tableState(), []);
    const data = { receivedAt: collected, confirmedTotalVnd: '25000', items: [{ menuItemId: can.id, quantity: 1 }] };
    const count = sql('SELECT count(*) FROM bills');
    error(await post(`${a}/backfill-bills`, manager, { ...data, confirmedTotalVnd: '24000' }), 409, 'BILL_TOTAL_CHANGED');
    assert.equal(sql('SELECT count(*) FROM bills'), count);
    const requestKey = randomUUID();
    const created = ok(await post(`${a}/backfill-bills`, manager, data, requestKey), 201);
    const repeated = ok(await post(`${a}/backfill-bills`, manager, data, requestKey), 201);
    assert.equal(repeated.bill.billNo, created.bill.billNo);
    assert.equal(repeated.payment.id, created.payment.id);
    const independent = ok(await post(`${a}/backfill-bills`, manager, data), 201);
    assert.notEqual(independent.bill.billNo, created.bill.billNo);
    assert.notEqual(independent.payment.id, created.payment.id);
    assert.equal(created.bill.businessDate, '2026-05-31');
    assert.equal(sql(`SELECT count(*) FROM payments WHERE bill_id='${created.bill.id}'`), '1');
    const byNumber = ok(await request(`${bills}?billNo=${created.bill.billNo}`, manager));
    assert.equal(byNumber.items[0].id, created.bill.id);
  });

  await t.test('TC-14 and T9-01: stale totals protected, remove and cancel empty bill', async () => {
    const snapshot = await add(await newBill(), milk, 1);
    let bill = await add(snapshot, can, 1);
    error(await post(`${bills}/${bill.id}/cash-payment`, manager, cash(snapshot)), 409, 'BILL_VERSION_CONFLICT');
    error(await post(`${bills}/${bill.id}/cancel-empty`, staff, { expectedVersion: bill.version }), 422, 'INVALID_BUSINESS_INPUT');
    for (const item of bill.items) {
      bill = ok(await request(`${bills}/${bill.id}/items/${item.id}`, staff, { method: 'PATCH', body: { action: 'remove', expectedVersion: bill.version } }));
    }
    const cancelled = ok(await post(`${bills}/${bill.id}/cancel-empty`, staff, { expectedVersion: bill.version }));
    assert.equal(cancelled.status, 'cancelled');
    assert.equal((await history(bill))[0].action, 'cancel_empty');
    assert.equal(sql(`SELECT count(*) FROM payments WHERE bill_id='${bill.id}'`), '0');
    assert.deepEqual(await tableState(), []);
  });

  await t.test('TC-14: concurrent add item and checkout leave a consistent bill', async () => {
    const snapshot = await add(await newBill(), milk, 1);
    const [addition, checkout] = await Promise.all([
      post(`${bills}/${snapshot.id}/items`, staff, { expectedVersion: snapshot.version, menuItemId: can.id, quantity: 1 }),
      post(`${bills}/${snapshot.id}/cash-payment`, manager, cash(snapshot)),
    ]);
    if (addition.response.status === 201) {
      error(checkout, 409, 'BILL_VERSION_CONFLICT');
      const changed = ok(addition, 201);
      assert.equal(changed.effectiveTotalVnd, '65000');
      assert.equal(ok(await post(`${bills}/${snapshot.id}/cash-payment`, manager, cash(changed)), 201).payment.amountVnd, '65000');
    } else {
      error(addition, 409, 'BILL_ALREADY_PAID');
      assert.equal(ok(checkout, 201).payment.amountVnd, '40000');
    }
    assert.deepEqual(await tableState(), []);
  });
});
