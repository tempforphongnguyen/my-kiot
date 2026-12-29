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

async function request(path, session, { method = 'GET', body, key = randomUUID() } = {}) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: { Origin: url, ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, value: response.status === 204 ? null : await response.json() };
}
const post = (path, session, body, key) => request(path, session, { method: 'POST', body, key });
const patch = (path, session, body) => request(path, session, { method: 'PATCH', body });

function ok(result, status = 200) {
  assert.equal(result.response.status, status, `HTTP ${result.response.status}: ${result.value?.code ?? 'unexpected'}`);
  return result.value;
}
function error(result, status, code) {
  assert.equal(result.response.status, status, result.value?.code);
  if (code) assert.equal(result.value.code, code);
}
async function login(loginName, password = `${creds[loginName]}-m0-verified`) {
  const result = await post('/auth/session', null, { loginName, password });
  const value = ok(result);
  return { ...value, cookie: result.response.headers.get('set-cookie').split(';')[0], csrf: value.csrfToken };
}

await test('M2 exceptions and account administration on PostgreSQL', async (t) => {
  const staff = await login('nhanvien.demo');
  const manager = await login('quanly.demo');
  const owner = await login('chuquan.demo');
  const [a, b] = owner.branches;
  const scope = `/branches/${a.id}`;
  const table = ok(await request(`${scope}/tables`, staff)).items[0];
  const milk = ok(await request(`${scope}/menu`, staff)).items.find((item) => item.code === 'CAFE-SUA');
  const bills = `${scope}/bills`;
  const detail = (id) => `${bills}/${id}`;
  const local = new Date(Date.now() + 7 * 3_600_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const mode = minutes >= 91 && minutes < 420
    ? {mode:'manual_backfill',receivedAt:'2026-06-01T01:30:00+07:00'}
    : {mode:'direct'};
  let paid;

  await t.test('TC-10, AT-06, T9-02–04: record defect, split a partial gift, pay 0 and reject without rewriting the paid child', async () => {
    const movements = sql('SELECT count(*) FROM inventory_transactions');
    const opened = ok(await post(bills, staff, { tableId: table.id }), 201);
    const added = ok(await post(`${detail(opened.id)}/items`, staff, { expectedVersion: opened.version, menuItemId: milk.id, quantity: 3 }), 201);
    const item = added.items[0];
    const defect = ok(await post(`${detail(opened.id)}/items/${item.id}/events`, staff, {
      type:'defect', expectedVersion:added.version, quantity:1, reasonCode:'MON_LOI', resolution:'replace', note:'Đổi ly',
    }), 201);
    assert.equal(defect.event.status, 'recorded');
    assert.equal(defect.bill.effectiveTotalVnd, '120000');
    const gift = ok(await post(`${detail(opened.id)}/items/${item.id}/events`, staff, {
      type:'gift', expectedVersion:defect.bill.version, quantity:2, reasonCode:'QUA_TANG',
    }), 201);
    assert.equal(gift.bill.effectiveTotalVnd, '40000');
    const giftLine = gift.bill.items.find((line) => line.isGift);
    assert.equal(giftLine.quantity, 2);
    assert.equal(giftLine.unitPriceVnd, '40000');
    const split = ok(await post(`${detail(opened.id)}/splits`, manager, {
      expectedVersion:gift.bill.version, items:[{itemId:giftLine.id, quantity:1}],
    }), 201);
    const beforeClose = split.originalBill;
    const child = split.newBill;
    assert.equal(child.effectiveTotalVnd, '0');
    assert.equal(ok(await request(`${detail(child.id)}/item-events`, staff)).items[0].id, gift.event.id);
    const payment = ok(await post(`${detail(child.id)}/cash-payment`, manager, { ...mode, expectedVersion:child.version, confirmedTotalVnd:'0' }), 201);
    assert.equal(payment.payment.amountVnd, '0');
    const decide = `${scope}/gift-events/${gift.event.id}/decision`;
    error(await post(decide, staff, { decision:'reject',reason:'test' }), 403, 'ACTION_FORBIDDEN');
    const queue = ok(await request(`${scope}/approvals?kind=gift&status=pending`, manager));
    assert.equal(queue.items.filter((entry) => entry.targetId === gift.event.id).length, 1);
    const key = randomUUID();
    const rejected = ok(await post(decide, manager, { decision:'reject',reason:'Không duyệt tặng' }, key), 201);
    assert.equal(ok(await post(decide, manager, { decision:'reject',reason:'Không duyệt tặng' }, key), 201).id, rejected.id);
    error(await post(decide, manager, { decision:'approve' }), 409, 'DECISION_ALREADY_RECORDED');
    const changed = ok(await request(detail(opened.id), manager));
    assert.equal(changed.effectiveTotalVnd, '80000');
    assert.equal(ok(await request(detail(child.id), manager)).effectiveTotalVnd, '0');
    error(await post(`${detail(opened.id)}/cash-payment`, manager, { ...mode, expectedVersion:beforeClose.version, confirmedTotalVnd:'40000' }), 409, 'BILL_VERSION_CONFLICT');
    const events = ok(await request(`${detail(opened.id)}/item-events`, staff)).items;
    assert.ok(events.some((entry) => entry.type === 'defect' && entry.resolution === 'replace'));
    assert.ok(events.some((entry) => entry.id === gift.event.id && entry.status === 'rejected'));
    paid = ok(await post(`${detail(opened.id)}/cash-payment`, manager, { ...mode, expectedVersion:changed.version, confirmedTotalVnd:'80000' }), 201);
    assert.equal(sql('SELECT count(*) FROM inventory_transactions'), movements);
    assert.equal(sql(`SELECT count(*) FROM gift_decisions WHERE item_event_id='${gift.event.id}'`), '1');
  });

  await t.test('TC-08/09 and AT-05: paid edits and cancellation preserve the original payment and business day', async () => {
    const path = `${detail(paid.bill.id)}/adjustments`;
    const change = { action:'modify', expectedVersion:paid.bill.version, reason:'Điều chỉnh phí món',
      changes:[{ action:'remove', itemId:paid.bill.items[0].id }] };
    error(await post(path, staff, change), 403, 'ACTION_FORBIDDEN');
    error(await post(path, manager, { ...change, reason:' ' }), 422, 'INVALID_BUSINESS_INPUT');
    const adjusted = ok(await post(path, manager, change), 201);
    assert.equal(adjusted.revision.before.effectiveTotalVnd, '80000');
    assert.equal(adjusted.revision.after.effectiveTotalVnd, '40000');
    assert.equal(adjusted.revision.differenceVnd, '-40000');
    assert.equal(adjusted.bill.businessDate, paid.bill.businessDate);
    error(await post(path, manager, change), 409, 'BILL_VERSION_CONFLICT');
    const second = ok(await post(path, manager, { action:'modify', expectedVersion:adjusted.bill.version, reason:'Bổ sung một phần',
      changes:[{action:'add',menuItemId:milk.id,quantity:1}] }), 201);
    assert.equal(second.bill.effectiveTotalVnd, '80000');
    const cancelled = ok(await post(path, owner, { action:'cancel',expectedVersion:second.bill.version,reason:'Hủy giao dịch ghi sai' }), 201);
    assert.equal(cancelled.bill.status, 'cancelled');
    assert.equal(cancelled.bill.effectiveTotalVnd, '0');
    assert.equal(cancelled.bill.closedAt, paid.bill.closedAt);
    assert.equal(cancelled.bill.businessDate, paid.bill.businessDate);
    assert.equal(sql(`SELECT count(*) || ':' || max(amount_vnd) FROM payments WHERE bill_id='${paid.bill.id}'`), '1:80000');
    const history = ok(await request(`${detail(paid.bill.id)}/history`, manager)).items.sort((x,y) => x.version - y.version);
    assert.deepEqual(history.map((entry) => entry.action), ['close','modify','modify','cancel']);
    assert.equal(history[3].reason, 'Hủy giao dịch ghi sai');
  });

  await t.test('T9-04: rejecting a gift and closing it concurrently has only valid outcomes', async () => {
    const opened = ok(await post(bills, staff, { tableId: table.id }), 201);
    const added = ok(await post(`${detail(opened.id)}/items`, staff, { expectedVersion: opened.version, menuItemId: milk.id, quantity: 1 }), 201);
    const gift = ok(await post(`${detail(opened.id)}/items/${added.items[0].id}/events`, staff, {
      type:'gift', expectedVersion:added.version, quantity:1, reasonCode:'RACE_CHECK',
    }), 201);
    const [decision, cash] = await Promise.all([
      post(`${scope}/gift-events/${gift.event.id}/decision`, owner, {decision:'reject',reason:'Kiểm tra thứ tự khóa'}),
      post(`${detail(opened.id)}/cash-payment`, manager, {...mode,expectedVersion:gift.bill.version,confirmedTotalVnd:'0'}),
    ]);
    ok(decision, 201);
    const result = ok(await request(detail(opened.id), manager));
    if (cash.response.status === 201) {
      assert.equal(result.status, 'paid');
      assert.equal(result.effectiveTotalVnd, '0');
    } else {
      error(cash, 409, 'BILL_VERSION_CONFLICT');
      assert.equal(result.status, 'open');
      assert.equal(result.effectiveTotalVnd, '40000');
      ok(await post(`${detail(opened.id)}/cash-payment`, manager, {...mode,expectedVersion:result.version,confirmedTotalVnd:'40000'}), 201);
    }
    assert.equal(sql(`SELECT count(*) FROM payments WHERE bill_id='${opened.id}'`), '1');
  });

  await t.test('T9-06/07/08: role/scope gates, temporary password, reset and immediate session revocation', async () => {
    const path = '/accounts';
    const payload = {loginName:'m2.test.staff',displayName:'Nhân viên thử',role:'staff',branchIds:[a.id]};
    error(await request(path, staff), 403, 'ACTION_FORBIDDEN');
    error(await post(path, manager, {...payload,branchIds:[b.id]}), 403, 'ACTION_FORBIDDEN');
    error(await post(path, manager, {...payload,role:'manager'}), 403, 'ACTION_FORBIDDEN');
    const created = ok(await post(path, manager, payload), 201);
    assert.equal(created.account.mustChangePassword, true);
    assert.ok(typeof created.temporaryPassword === 'string' && created.temporaryPassword.length >= 15);
    error(await post(path, manager, payload), 409, 'ACCOUNT_LOGIN_EXISTS');
    const external = ok(await post(path, owner, {...payload,loginName:'m2.test.external',branchIds:[a.id,b.id]}), 201);
    assert.ok(!ok(await request(path, manager)).items.some((entry) => entry.id === external.account.id));
    error(await post(`${path}/${external.account.id}/password-reset`, manager), 403, 'ACTION_FORBIDDEN');
    error(await patch(`${path}/${owner.userId}`, owner, {action:'lock'}), 409, 'LAST_ACTIVE_OWNER');
    const first = await login(created.account.loginName, created.temporaryPassword);
    error(await request('/branches', first), 403, 'PASSWORD_CHANGE_REQUIRED');
    const chosen = `${randomUUID()}-test`;
    ok(await post('/auth/password-change', first, {currentPassword:created.temporaryPassword,newPassword:chosen}), 204);
    const live = await login(created.account.loginName, chosen);
    assert.deepEqual(ok(await request('/branches', live)).items, []); // assigned branch does not grant a shift
    const reset = ok(await post(`${path}/${created.account.id}/password-reset`, manager));
    assert.equal(reset.account.mustChangePassword, true);
    error(await request('/auth/session', live), 401, 'SESSION_EXPIRED');
    const restricted = await login(created.account.loginName, reset.temporaryPassword);
    ok(await patch(`${path}/${created.account.id}`, manager, {action:'lock'}));
    error(await request('/auth/session', restricted), 401, 'SESSION_EXPIRED');
    error(await patch(`${path}/${created.account.id}`, manager, {action:'unlock'}), 403, 'ACTION_FORBIDDEN');
    ok(await patch(`${path}/${created.account.id}`, owner, {action:'unlock'}));
    assert.equal((await login(created.account.loginName, reset.temporaryPassword)).mustChangePassword, true);
    const actions = sql(`SELECT string_agg(action,',' ORDER BY action) FROM audit_logs WHERE entity_id='${created.account.id}' AND action LIKE 'account_%'`);
    assert.equal(actions, 'account_created,account_locked,account_password_reset,account_unlocked');
    assert.ok(!JSON.stringify(ok(await request(path, manager))).includes('temporaryPassword'));
  });
});
