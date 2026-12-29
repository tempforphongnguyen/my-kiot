import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const project = process.env.KIOT_TEST_PROJECT;
if (!/^my-kiot-m0-test-[a-z0-9]+$/.test(project ?? '')) throw new Error('Use scripts/Test-M0.ps1 with an isolated Compose project');
const base = `http://localhost:${process.env.KIOT_PORT}`;
const creds = JSON.parse(await readFile('.local/test/demo-accounts.json', 'utf8'));
const roleAccounts = {
  staff: 'nhanvien.demo', cashier: 'thungan.demo', manager: 'quanly.demo', owner: 'chuquan.demo',
};

function db(sql) {
  return execFileSync('docker', ['compose', '-p', project, 'exec', '-T', 'db', 'psql', '-X', '-U', 'kiot', '-d', 'kiot', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql], { encoding: 'utf8' }).trim();
}

async function call(path, { method = 'GET', cookie, csrf, body, target = base, origin = target } = {}) {
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${target}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const value = response.status === 204 ? null : await response.json();
  return { response, value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

const login = (name, password = creds[name]) => call('/auth/session', { method: 'POST', body: { loginName: name, password } });
const code = (result, status, expected) => {
  assert.equal(result.response.status, status);
  assert.equal(result.value.code, expected);
  assert.match(result.response.headers.get('content-type'), /^application\/problem\+json/);
};

await test('M0 PostgreSQL and API', async (t) => {
  const sessions = {};
  for (let i = 0; i < 25; i++) {
    try { if ((await call('/health')).response.status === 200) break; } catch { /* app is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  await t.test('health, migrations, internal database and exact demo seed', async () => {
    assert.deepEqual((await call('/health')).value, { status: 'ok', database: 'ok' });
    assert.equal(db('SELECT count(*) FROM branches'), '2');
    assert.equal(db("SELECT string_agg(role_code || ':' || n, ',' ORDER BY role_code) FROM (SELECT role_code,count(*) n FROM users GROUP BY role_code) counts"), 'cashier:1,manager:1,owner:1,staff:1');
    assert.equal(db('SELECT count(*) FROM users WHERE must_change_password'), '4');
    assert.equal(db('SELECT count(*) FROM inventory_transactions'), '2');
    assert.equal(db("SELECT string_agg(price_vnd::text, ',' ORDER BY price_vnd) FROM branch_menu_items m JOIN menu_items i ON i.id=m.menu_item_id WHERE i.code='CAFE-SUA'"), '40000,45000');
    assert.throws(() => db("UPDATE stock_balances SET on_hand=-1 WHERE on_hand=28"), /stock_balances_on_hand_check/);
    assert.throws(() => db("INSERT INTO shift_assignments (branch_id,shift_id,user_id) SELECT b.id,s.id,u.id FROM branches b,shifts s,users u WHERE b.code='B' AND u.role_code='manager'"), /shift_assignments_branch_id_shift_id_fkey/);
    code(await call('/branches'), 401, 'AUTH_REQUIRED');
    code(await call('/auth/session', { method: 'POST', origin: 'http://localhost:9999', body: { loginName: roleAccounts.staff, password: 'invalid' } }), 403, 'CSRF_INVALID');
  });

  await t.test('local Origin matches the exact request host on either loopback address', async () => {
    const target = `http://127.0.0.1:${process.env.KIOT_PORT}`;
    const payload = { method: 'POST', target, body: { loginName: 'origin-check.invalid', password: 'invalid' } };
    code(await call('/auth/session', payload), 401, 'INVALID_CREDENTIALS');
    code(await call('/auth/session', { ...payload, origin: base }), 403, 'CSRF_INVALID');
    code(await call('/auth/session', { ...payload, origin: 'http://example.test' }), 403, 'CSRF_INVALID');
  });

  await t.test('all four roles force password change and invalidate the temporary password/session', async () => {
    for (const [role, name] of Object.entries(roleAccounts)) {
      const first = await login(name);
      assert.equal(first.response.status, 200);
      assert.match(first.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
      assert.equal(first.response.headers.get('cache-control'), 'no-store');
      assert.equal(first.value.role, role);
      assert.equal(first.value.mustChangePassword, true);
      assert.deepEqual(first.value.branches, []);
      code(await call('/branches', { cookie: first.cookie }), 403, 'PASSWORD_CHANGE_REQUIRED');
      const body = { currentPassword: creds[name], newPassword: `${creds[name]}-m0-verified` };
      code(await call('/auth/password-change', { method: 'POST', cookie: first.cookie, body }), 403, 'CSRF_INVALID');
      const change = await call('/auth/password-change', { method: 'POST', cookie: first.cookie, csrf: first.value.csrfToken, body });
      assert.equal(change.response.status, 204);
      code(await call('/auth/session', { cookie: first.cookie }), 401, 'SESSION_EXPIRED');
      code(await login(name), 401, 'INVALID_CREDENTIALS');
      sessions[role] = await login(name, body.newPassword);
      assert.equal(sessions[role].response.status, 200);
      assert.equal(sessions[role].value.mustChangePassword, false);
    }
  });

  await t.test('server-side roles, branch isolation, and live shift policy', async () => {
    const [a, b] = sessions.owner.value.branches;
    assert.deepEqual([a.code, b.code], ['A', 'B']);
    for (const role of ['staff', 'cashier', 'manager']) {
      const cookie = sessions[role].cookie;
      const branches = await call('/branches', { cookie });
      assert.deepEqual(branches.value.items.map(({ code }) => code), ['A']);
      assert.equal((await call(`/branches/${a.id}/tables`, { cookie })).value.items[0].code, 'A1');
      code(await call(`/branches/${b.id}/tables`, { cookie }), 404, 'RESOURCE_NOT_FOUND');
    }
    assert.equal((await call(`/branches/${b.id}/tables`, { cookie: sessions.owner.cookie })).value.items[0].code, 'B1');
    const first = await call('/branches?limit=1', { cookie: sessions.owner.cookie });
    const next = await call(`/branches?limit=1&cursor=${first.value.page.nextCursor}`, { cookie: sessions.owner.cookie });
    assert.equal(next.value.items[0].code, 'B');
    db("UPDATE shifts SET starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour'");
    assert.deepEqual((await call('/branches', { cookie: sessions.staff.cookie })).value.items, []);
    code(await call(`/branches/${a.id}/tables`, { cookie: sessions.cashier.cookie }), 404, 'RESOURCE_NOT_FOUND');
    assert.equal((await call(`/branches/${a.id}/tables`, { cookie: sessions.manager.cookie })).response.status, 200);
    db("UPDATE shifts SET starts_at=now()-interval '5 minutes',ends_at=now()+interval '16 hours'");
  });

  await t.test('idle clock, polling, activity and logout', async () => {
    const owner = sessions.owner;
    db("UPDATE sessions SET created_at=now()-interval '29 minutes',last_activity_at=now()-interval '29 minutes' WHERE user_id=(SELECT id FROM users WHERE role_code='owner') AND revoked_at IS NULL");
    const before = await call('/auth/session', { cookie: owner.cookie });
    const poll = await call('/auth/session', { cookie: owner.cookie });
    assert.equal(before.response.status, 200);
    assert.equal(poll.value.idleExpiresAt, before.value.idleExpiresAt);
    const activity = await call('/auth/session/activity', { method: 'POST', cookie: owner.cookie, csrf: owner.value.csrfToken });
    assert.equal(activity.response.status, 200);
    assert.ok(Date.parse(activity.value.idleExpiresAt) > Date.parse(before.value.idleExpiresAt));
    db("UPDATE sessions SET created_at=now()-interval '30 minutes 1 second',last_activity_at=now()-interval '30 minutes 1 second' WHERE user_id=(SELECT id FROM users WHERE role_code='owner') AND revoked_at IS NULL");
    code(await call('/auth/session/activity', { method: 'POST', cookie: owner.cookie, csrf: owner.value.csrfToken }), 401, 'SESSION_EXPIRED');
    const staff = sessions.staff;
    assert.equal((await call('/auth/session', { method: 'DELETE', cookie: staff.cookie, csrf: staff.value.csrfToken })).response.status, 204);
    code(await call('/branches', { cookie: staff.cookie }), 401, 'SESSION_EXPIRED');
  });

  await t.test('reseeding preserves credentials, identity count, and opening stock', async () => {
    db('SELECT count(*) FROM users');
    execFileSync('docker', ['compose', '-p', project, 'run', '--rm', '--no-deps', 'seed'], { stdio: 'pipe' });
    assert.equal(db('SELECT count(*) FROM users'), '4');
    assert.equal(db('SELECT count(*) FROM users WHERE must_change_password'), '0');
    assert.equal(db('SELECT count(*) FROM inventory_transactions'), '2');
    const name = roleAccounts.staff;
    assert.equal((await login(name, `${creds[name]}-m0-verified`)).response.status, 200);
    code(await login(name), 401, 'INVALID_CREDENTIALS');
  });
});
