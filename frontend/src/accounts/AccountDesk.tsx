import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ApiError, request } from '../api';
import type { Branch, Page, Role, Session } from '../api';

type Account = { id: string; loginName: string; displayName: string; role: Role; branchIds: string[]; active: boolean; mustChangePassword: boolean };
type Credential = { account: Account; temporaryPassword: string };
const roleNames: Record<Role, string> = { staff:'Nhân viên',cashier:'Thu ngân',manager:'Quản lý',owner:'Chủ quán' };
const roles = (owner: boolean): Role[] => owner ? ['staff','cashier','manager','owner'] : ['staff','cashier'];

export function AccountDesk({ session }: { session: Session }) {
  const client = useQueryClient();
  const owner = session.role === 'owner';
  const key = ['accounts', session.userId];
  const [cursor, setCursor] = useState<string>();
  const rows = useQuery({ queryKey: [...key, cursor], queryFn: () => request<Page<Account>>(`/accounts${cursor ? `?cursor=${cursor}` : ''}`) });
  const [credential, setCredential] = useState<Credential>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  async function mutate<T>(path: string, method: 'POST' | 'PATCH', body?: object): Promise<T | undefined> {
    if (busy.current) return;
    busy.current = true; setPending(true); setError(''); setCredential(undefined);
    try {
      const value = await request<T>(path, { method, body, csrf: session.csrfToken });
      await client.invalidateQueries({ queryKey: key });
      return value;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await client.invalidateQueries({ queryKey: ['session'] });
      setError(e instanceof Error ? e.message : 'Không thể xử lý yêu cầu');
      return undefined;
    } finally { busy.current = false; setPending(false); }
  }

  return <section className="panel" aria-label="Quản trị tài khoản">
    <Link to="/" className="underline">Về màn hình bán hàng</Link>
    <h1 className="mt-3">Quản trị tài khoản</h1>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const result = await mutate<Credential>('/accounts', 'POST', { loginName: data.get('login'), displayName: data.get('name'), role: data.get('role'), branchIds: data.getAll('branch') });
      if (result) setCredential(result);
    }}>
      <h2>Tạo tài khoản</h2>
      <label>Tên đăng nhập mới<input name="login" minLength={1} maxLength={128} autoComplete="off" required /></label>
      <label>Tên hiển thị<input name="name" maxLength={128} required /></label>
      <AccessFields owner={owner} branches={session.branches} title="Cấp chi nhánh" />
      <button disabled={pending}>Tạo tài khoản</button>
    </form>
    {credential && <section className="panel" aria-label="Mật khẩu tạm vừa cấp">
      <h2>Mật khẩu tạm cho {credential.account.loginName}</h2>
      <p>Chuyển riêng cho người dùng. Họ phải đổi mật khẩu khi đăng nhập lần đầu.</p>
      <output aria-label="Mật khẩu tạm" className="my-2 block break-all font-mono">{credential.temporaryPassword}</output>
      <button className="secondary" onClick={() => setCredential(undefined)}>Ẩn mật khẩu</button>
    </section>}
    <h2>Danh sách tài khoản</h2>
    {rows.isPending && <p role="status">Đang tải…</p>}
    {rows.isError && <p role="alert">{rows.error.message}</p>}
    {rows.data?.items.map((account) => <AccountRow key={account.id} account={account} owner={owner} branches={session.branches} pending={pending}
      onUpdate={(body) => mutate(`/accounts/${account.id}`, 'PATCH', body)}
      onReset={async () => { const result = await mutate<Credential>(`/accounts/${account.id}/password-reset`, 'POST'); if (result) setCredential(result); }} />)}
    <div className="mt-3 flex gap-2">
      {cursor && <button className="secondary" onClick={() => setCursor(undefined)}>Trang đầu</button>}
      {rows.data?.page.nextCursor && <button className="secondary" onClick={() => setCursor(rows.data?.page.nextCursor ?? undefined)}>Trang sau</button>}
    </div>
  </section>;
}

function AccessFields({ owner, branches, account, title }: { owner: boolean; branches: Branch[]; account?: Account; title: string }) {
  const [role, setRole] = useState<Role>(account?.role ?? 'staff');
  return <><label>Vai trò<select name="role" value={role} onChange={(event) => setRole(event.target.value as Role)}>
    {roles(owner).map((option) => <option key={option} value={option}>{roleNames[option]}</option>)}
  </select></label>
  {role !== 'owner' && <fieldset className="mb-3"><legend>{title}</legend>
    {branches.map((branch) => <label className="flex items-center gap-2" key={branch.id}>
      <input type="checkbox" className="w-auto" name="branch" value={branch.id} defaultChecked={account?.branchIds.includes(branch.id) ?? branches.length === 1} />{branch.name}
    </label>)}
  </fieldset>}</>;
}

function AccountRow({ account, owner, branches, pending, onUpdate, onReset }: {
  account: Account; owner: boolean; branches: Branch[]; pending: boolean; onUpdate: (body: object) => Promise<unknown>; onReset: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState<'lock' | 'unlock' | 'reset' | 'access'>();
  const scope = branches.filter((branch) => account.branchIds.includes(branch.id)).map((branch) => branch.name);
  return <article className="panel" aria-label={account.loginName}>
    <h3>{account.displayName} · {account.loginName}</h3>
    <p>{roleNames[account.role]} · {account.active ? 'Đang hoạt động' : 'Đã khóa'}{account.mustChangePassword && ' · Cần đổi mật khẩu'}</p>
    <p>{account.role === 'owner' ? 'Toàn chuỗi' : scope.join(', ')}</p>
    <div className="flex flex-wrap gap-2 mt-2">
      {(account.active || owner) && <button className="secondary" onClick={() => setConfirm(account.active ? 'lock' : 'unlock')}>{account.active ? 'Khóa tài khoản' : 'Mở khóa'}</button>}
      <button className="secondary" onClick={() => setConfirm('reset')}>Đặt lại mật khẩu</button>
      {owner && <button className="secondary" onClick={() => setConfirm('access')}>Sửa vai trò và chi nhánh</button>}
    </div>
    {confirm === 'access' && <form onSubmit={async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      if (await onUpdate({ action: 'change_access', role: data.get('role'), branchIds: data.getAll('branch') })) setConfirm(undefined);
    }}><AccessFields owner branches={branches} account={account} title="Chi nhánh được cấp" /><button disabled={pending}>Lưu quyền</button></form>}
    {confirm && confirm !== 'access' && <div className="mt-2">
      <p>{confirm === 'reset' ? 'Cấp mật khẩu tạm mới và thu hồi phiên hiện tại.' : confirm === 'lock' ? 'Khóa đăng nhập và thu hồi phiên hiện tại.' : 'Cho phép đăng nhập lại.'}</p>
      <button disabled={pending} onClick={async () => {
        if (confirm === 'reset') { await onReset(); setConfirm(undefined); }
        else if (await onUpdate({ action: confirm })) setConfirm(undefined);
      }}>Xác nhận {confirm === 'reset' ? 'đặt lại' : confirm === 'lock' ? 'khóa' : 'mở khóa'}</button>
    </div>}
    {confirm && <button className="secondary mt-2" onClick={() => setConfirm(undefined)}>Bỏ qua</button>}
  </article>;
}
