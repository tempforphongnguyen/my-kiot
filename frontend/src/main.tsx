import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate } from 'react-router';
import { ApiError, request } from './api';
import type { Page, Role, Session, Table } from './api';
import { SalesDesk } from './sales/SalesDesk';
import { AccountDesk } from './accounts/AccountDesk';
import { ShiftDesk } from './accounts/ShiftDesk';
import { CatalogDesk } from './catalog/CatalogDesk';
import { InventoryDesk } from './inventory/InventoryDesk';
import { ReportDesk } from './inventory/ReportDesk';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } } });
const sessionKey = ['session'] as const;
const labels: Record<Role, string> = { staff: 'Nhân viên', cashier: 'Thu ngân', manager: 'Quản lý', owner: 'Chủ quán' };
const message = (error: unknown) => error instanceof Error ? error.message : 'Đã xảy ra lỗi';

async function replaceSession(client: QueryClient, value: Session | null) {
  await client.cancelQueries({ queryKey: sessionKey });
  client.removeQueries({ queryKey: ['branches'] });
  client.removeQueries({ queryKey: ['tables'] });
  client.removeQueries({ queryKey: ['sales'] });
  client.removeQueries({ queryKey: ['accounts'] });
    client.removeQueries({ queryKey: ['shifts'] });
    client.removeQueries({ queryKey: ['catalog'] });
  client.setQueryData(sessionKey, value);
}

async function getSession() {
  try { return await request<Session>('/auth/session'); }
  catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

function Header() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    function update() { setOnline(navigator.onLine); }
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    update();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const health = useQuery({ queryKey: ['health'], enabled: online, queryFn: () => request<{ status: string }>('/health') });
  return <header className="flex items-center justify-between gap-4 border-b border-stone-300 pb-4">
    <strong className="text-xl">Kiot POS</strong>
    <span className="text-sm" role="status">{!online ? 'Mất kết nối' : health.isPending ? 'Đang kết nối…' : health.isSuccess ? 'Đã kết nối' : 'Chưa kết nối'}</span>
  </header>;
}

function Login() {
  const client = useQueryClient();
  const nav = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      const result = await request<Session>('/auth/session', { method: 'POST', body: { loginName: form.get('login'), password: form.get('password') } });
      await replaceSession(client, result);
      nav(result.mustChangePassword ? '/doi-mat-khau' : '/', { replace: true });
    } catch (err) { setError(message(err)); }
    finally { setPending(false); }
  }
  return <section className="panel mx-auto max-w-md" aria-labelledby="login-title">
    <h1 id="login-title">Đăng nhập</h1>
    <form onSubmit={submit}>
      <label>Tên đăng nhập<input name="login" autoComplete="username" maxLength={128} required /></label>
      <label>Mật khẩu<input name="password" type="password" autoComplete="current-password" required /></label>
      {error && <p role="alert">{error}</p>}
      <button disabled={pending}>{pending ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
    </form>
  </section>;
}

function PasswordChange({ session }: { session: Session }) {
  const client = useQueryClient();
  const nav = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (form.get('new') !== form.get('confirm')) { setError('Mật khẩu xác nhận không khớp'); return; }
    setPending(true);
    setError('');
    try {
      await request('/auth/password-change', { method: 'POST', csrf: session.csrfToken, body: { currentPassword: form.get('current'), newPassword: form.get('new') } });
      await replaceSession(client, null);
      nav('/login', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.code === 'SESSION_EXPIRED') await client.invalidateQueries({ queryKey: sessionKey });
      else setError(message(err));
    } finally { setPending(false); }
  }
  return <section className="panel mx-auto max-w-md" aria-labelledby="password-title">
    <h1 id="password-title">Đổi mật khẩu lần đầu</h1>
    <p>Đặt mật khẩu mới từ 15 ký tự rồi đăng nhập lại.</p>
    <form onSubmit={submit}>
      <label>Mật khẩu tạm<input name="current" type="password" autoComplete="current-password" required /></label>
      <label>Mật khẩu mới<input name="new" type="password" autoComplete="new-password" minLength={15} required /></label>
      <label>Nhập lại mật khẩu mới<input name="confirm" type="password" autoComplete="new-password" minLength={15} required /></label>
      {error && <p role="alert">{error}</p>}
      <button disabled={pending}>{pending ? 'Đang lưu…' : 'Đổi mật khẩu'}</button>
    </form>
    <SignOut session={session} />
  </section>;
}

function SignOut({ session }: { session: Session }) {
  const client = useQueryClient();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function logout() {
    setPending(true);
    setError('');
    try {
      await request('/auth/session', { method: 'DELETE', csrf: session.csrfToken });
      await replaceSession(client, null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await replaceSession(client, null);
      } else setError(message(err));
    } finally { setPending(false); }
  }
  return <div className="mt-4"><button className="secondary" disabled={pending} onClick={() => void logout()}>Đăng xuất</button>{error && <p role="alert">{error}</p>}</div>;
}

function useSessionActivity(session: Session | null | undefined) {
  const client = useQueryClient();
  const deadline = session?.idleExpiresAt;
  const csrf = session?.csrfToken;
  const restricted = session?.mustChangePassword;
  useEffect(() => {
    if (!deadline) return;
    const tid = window.setTimeout(() => {
      void client.invalidateQueries({ queryKey: sessionKey });
    }, Math.max(0, Date.parse(deadline) - Date.now()) + 100);
    return () => window.clearTimeout(tid);
  }, [client, deadline]);
  useEffect(() => {
    if (!csrf || restricted) return;
    let sentAt = 0;
    let active = true;
    function signal(event: Event) {
      if (!event.isTrusted || document.visibilityState !== 'visible' || Date.now() - sentAt < 15_000) return;
      sentAt = Date.now();
      void request<{ idleExpiresAt: string }>('/auth/session/activity', { method: 'POST', csrf }).then(({ idleExpiresAt }) => {
        if (!active) return;
        client.setQueryData<Session | null>(sessionKey, (current) => current && current.csrfToken === csrf && current.idleExpiresAt < idleExpiresAt
          ? { ...current, idleExpiresAt } : current);
      }).catch((error: unknown) => {
        if (active && error instanceof ApiError && error.status === 401) void client.invalidateQueries({ queryKey: sessionKey });
      });
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'touchstart'];
    for (const event of events) window.addEventListener(event, signal, { passive: true });
    return () => { active = false; for (const event of events) window.removeEventListener(event, signal); };
  }, [client, csrf, restricted]);
}

function Workspace({ session }: { session: Session }) {
  const client = useQueryClient();
  const [selection, setSelection] = useState('');
  const [view, setView] = useState<'sales' | 'inventory' | 'reports'>('sales');
  const canReport = session.role === 'manager' || session.role === 'owner';
  const branches = useQuery({ queryKey: ['branches', session.userId], queryFn: () => request<Page<Session['branches'][number]>>('/branches') });
  const branch = branches.data?.items.find((entry) => entry.id === selection) ?? branches.data?.items[0];
  const tables = useQuery({
    queryKey: ['tables', session.userId, branch?.id],
    queryFn: () => request<Page<Table>>(`/branches/${branch?.id}/tables`),
    enabled: Boolean(branch) && view === 'sales',
  });
  const unauthorized = [branches.error, tables.error].some((error) => error instanceof ApiError && error.status === 401);
  useEffect(() => { if (unauthorized) void client.invalidateQueries({ queryKey: sessionKey }); }, [unauthorized, client]);
  return <section className="panel" aria-labelledby="workspace-title">
    <h1 id="workspace-title">Chi nhánh</h1>
    <p>{session.displayName} · {labels[session.role]}</p>
    {(session.role === 'manager' || session.role === 'owner') && <div className="flex flex-wrap gap-3"><Link className="underline" to="/accounts">Quản trị tài khoản</Link><Link className="underline" to="/shifts">Phân ca</Link><Link className="underline" to="/catalog">Cấu hình bán hàng</Link></div>}
    {branches.isPending && <p role="status">Đang tải chi nhánh…</p>}
    {branches.isError && <p role="alert">{message(branches.error)}</p>}
    {branches.isSuccess && !branch && <p>Bạn chưa có chi nhánh hoặc ca làm việc hợp lệ.</p>}
    {branch && <>
      <label>Chi nhánh đang xem<select value={branch.id} onChange={(event) => setSelection(event.target.value)}>
        {branches.data?.items.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></label>
      {session.role !== 'staff' && <nav className="mb-3 flex gap-2" aria-label="Phân hệ">
        <button className="secondary" aria-pressed={view === 'sales'} onClick={() => setView('sales')}>Bán hàng</button>
        <button className="secondary" aria-pressed={view === 'inventory'} onClick={() => setView('inventory')}>Kho</button>
        {canReport && <button className="secondary" aria-pressed={view === 'reports'} onClick={() => setView('reports')}>Báo cáo</button>}
      </nav>}
      {view === 'sales' && <>
        {tables.isPending && <p role="status">Đang tải bàn…</p>}
        {tables.isError && <p role="alert">{message(tables.error)}</p>}
        {tables.isSuccess && <SalesDesk key={branch.id} branch={branch} tables={tables.data.items} session={session} />}
      </>}
      {view === 'inventory' && <InventoryDesk key={branch.id} branch={branch} session={session} />}
      {view === 'reports' && <ReportDesk key={branch.id} branch={branch} branches={branches.data?.items ?? []} session={session} />}
    </>}
    <SignOut session={session} />
  </section>;
}

function App() {
  const client = useQueryClient();
  const session = useQuery({ queryKey: sessionKey, queryFn: getSession });
  useSessionActivity(session.data);
  useEffect(() => {
    if (session.data !== null) return;
    client.removeQueries({ queryKey: ['branches'] });
    client.removeQueries({ queryKey: ['tables'] });
    client.removeQueries({ queryKey: ['sales'] });
    client.removeQueries({ queryKey: ['accounts'] });
    client.removeQueries({ queryKey: ['shifts'] });
    client.removeQueries({ queryKey: ['catalog'] });
    client.removeQueries({ queryKey: ['inventory'] });
    client.removeQueries({ queryKey: ['reports'] });
  }, [client, session.data]);
  if (session.isPending) return <><Header /><p role="status" className="mt-6">Đang kiểm tra phiên…</p></>;
  if (session.isError) return <><Header /><section className="panel"><p role="alert">{message(session.error)}</p><button onClick={() => void session.refetch()}>Thử lại</button></section></>;
  const user = session.data;
  const destination = user?.mustChangePassword ? '/doi-mat-khau' : user ? '/' : '/login';
  return <><Header /><Routes>
    <Route path="/login" element={user ? <Navigate to={destination} replace /> : <Login />} />
    <Route path="/doi-mat-khau" element={user?.mustChangePassword ? <PasswordChange session={user} /> : <Navigate to={destination} replace />} />
    <Route path="/" element={user && !user.mustChangePassword ? <Workspace key={user.userId} session={user} /> : <Navigate to={destination} replace />} />
    <Route path="/catalog" element={user && !user.mustChangePassword && (user.role === 'manager' || user.role === 'owner') ? <CatalogDesk key={user.userId} session={user} /> : <Navigate to={destination} replace />} />
    <Route path="/shifts" element={user && !user.mustChangePassword && (user.role === 'manager' || user.role === 'owner') ? <ShiftDesk key={user.userId} session={user} /> : <Navigate to={destination} replace />} />
    <Route path="/accounts" element={user && !user.mustChangePassword && (user.role === 'manager' || user.role === 'owner') ? <AccountDesk key={user.userId} session={user} /> : <Navigate to={destination} replace />} />
    <Route path="*" element={<Navigate to={destination} replace />} />
  </Routes></>;
}

createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter><main className="mx-auto max-w-4xl px-5 py-7"><App /></main></BrowserRouter></QueryClientProvider>);
