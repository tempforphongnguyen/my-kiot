import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, request } from '../api';
import type { Branch, Page, Session } from '../api';

type Entry = { id: string; code: string; name: string; active: boolean };
type Menu = Entry & { priceVnd: string | null; selling: boolean };
type DiningTable = Entry & { openBills: number };
type Write = { path: string; body: object; key: string; notice: string };
type Mode = 'menu' | 'tables';

export function CatalogDesk({ session }: { session: Session }) {
  const branches = useQuery({ queryKey: ['branches', session.userId], queryFn: () => request<Page<Branch>>('/branches?limit=100') });
  const [selection, setSelection] = useState('');
  const [locked, setLocked] = useState(false);
  const branch = branches.data?.items.find((item) => item.id === selection) ?? branches.data?.items[0];

  return <section className="panel" aria-label="Cấu hình bán hàng">
    <Link className="underline" to="/">Về màn hình bán hàng</Link>
    <h1 className="mt-3">Cấu hình bán hàng</h1>
    {branches.isPending && <p role="status">Đang tải chi nhánh…</p>}
    {branches.isError && <p role="alert">{branches.error.message}</p>}
    {branches.isSuccess && !branch && <p>Bạn chưa được cấp chi nhánh.</p>}
    {branch && <>
      <label>Chi nhánh cấu hình<select value={branch.id} disabled={locked} onChange={(event) => setSelection(event.target.value)}>
        {branches.data?.items.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label>
      <BranchCatalog key={branch.id} branch={branch} session={session} lockBranch={setLocked} />
    </>}
  </section>;
}

function BranchCatalog({ branch, session, lockBranch }: { branch: Branch; session: Session; lockBranch: (locked: boolean) => void }) {
  const client = useQueryClient();
  const base = '/branches/' + branch.id + '/catalog';
  const owner = session.role === 'owner';
  const [mode, setMode] = useState<Mode>('menu');
  const [cursor, setCursor] = useState<string>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [createVersion, setCreateVersion] = useState(0);
  const last = useRef<Write | null>(null);
  const inFlight = useRef(false);
  const params = cursor ? '?cursor=' + cursor : '';
  const prefix = ['catalog', session.userId, branch.id];
  const menu = useQuery({ queryKey: [...prefix, 'menu', cursor], enabled: mode === 'menu', queryFn: () => request<Page<Menu>>(base + '/menu' + params) });
  const tables = useQuery({ queryKey: [...prefix, 'tables', cursor], enabled: mode === 'tables', queryFn: () => request<Page<DiningTable>>(base + '/tables' + params) });
  const current = mode === 'menu' ? menu : tables;
  const blocked = pending || uncertain;

  async function send(command: Write) {
    if (inFlight.current) return;
    inFlight.current = true;
    last.current = command;
    lockBranch(true);
    setPending(true);
    setNotice('');
    setError('');
    try {
      await request(command.path, { method: 'POST', key: command.key, csrf: session.csrfToken, body: command.body });
      last.current = null;
      setUncertain(false);
      setNotice(command.notice);
      if (command.path === base + '/' + mode) {
        setCreateVersion((version) => version + 1);
        setCursor(undefined);
      }
      await Promise.all(['catalog', 'sales', 'tables'].map((name) => client.invalidateQueries({ queryKey: [name, session.userId] })));
    } catch (issue) {
      const definitive = issue instanceof ApiError && issue.status > 0 && issue.status < 500;
      if (definitive) last.current = null;
      setUncertain(!definitive);
      const message = issue instanceof Error ? issue.message : 'Không thể xử lý yêu cầu';
      setError(definitive ? message : message + '. Hãy gửi lại cùng yêu cầu để kiểm tra kết quả.');
      if (issue instanceof ApiError && issue.status === 401) await client.invalidateQueries({ queryKey: ['session'] });
      if (issue instanceof ApiError && issue.status === 409) await client.invalidateQueries({ queryKey: prefix });
    } finally {
      inFlight.current = false;
      lockBranch(last.current !== null);
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, path: string, parse: (data: FormData) => object, confirmation: string) {
    event.preventDefault();
    if (!last.current) void send({ path, body: parse(new FormData(event.currentTarget)), notice: confirmation, key: crypto.randomUUID() });
  }

  function select(next: Mode) {
    setMode(next);
    setCursor(undefined);
    setNotice('');
    setError('');
  }

  const entry = (data: FormData) => ({ name: data.get('name'), active: data.has('active') });

  return <>
    <nav aria-label="Danh mục cấu hình" className="flex gap-2">
      <button aria-pressed={mode === 'menu'} disabled={blocked} onClick={() => select('menu')}>Menu và giá</button>
      <button aria-pressed={mode === 'tables'} disabled={blocked} onClick={() => select('tables')}>Quản trị bàn</button>
    </nav>
    {(mode === 'tables' || owner) && <form key={mode + createVersion} onSubmit={(event) =>
      submit(event, base + '/' + mode, (data) => ({ code: data.get('code'), name: data.get('name') }), mode === 'menu' ? 'Đã tạo món.' : 'Đã tạo bàn.')}>
      <h2>{mode === 'menu' ? 'Tạo món dùng chung' : 'Tạo bàn'}</h2>
      <div className="grid gap-x-4 sm:grid-cols-2">
        <label>{mode === 'menu' ? 'Mã món' : 'Mã bàn'}<input name="code" maxLength={32} pattern={'[A-Za-z0-9][A-Za-z0-9_\\-]*'} required disabled={blocked} /></label>
        <label>{mode === 'menu' ? 'Tên món' : 'Tên bàn'}<input name="name" maxLength={120} required disabled={blocked} /></label>
      </div>
      <button disabled={blocked}>{mode === 'menu' ? 'Tạo món' : 'Tạo bàn'}</button>
    </form>}
    {notice && <p className="mt-3" role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {uncertain && <button disabled={pending} onClick={() => { if (last.current) void send(last.current); }}>Gửi lại yêu cầu</button>}
    {current.isPending && <p role="status">Đang tải cấu hình…</p>}
    {current.isError && <p role="alert">{current.error.message}</p>}
    {current.data?.items.length === 0 && <p>Chưa có bản ghi.</p>}
    {mode === 'menu' && menu.data?.items.map((item) => <article aria-label={item.code} className="panel" key={[item.id, item.name, item.active, item.priceVnd, item.selling].join('/')}>
      <h3 className="font-semibold">{item.name} · {item.code}</h3>
      <p>{item.active ? 'Menu chung đang hoạt động' : 'Menu chung đã ngừng'}</p>
      {owner && <form onSubmit={(event) => submit(event, base + '/menu/' + item.id, entry, 'Đã lưu món dùng chung.')}>
        <label>Tên món dùng chung<input name="name" defaultValue={item.name} maxLength={120} required disabled={blocked} /></label>
        <Toggle name="active" label="Hoạt động trong menu chung" checked={item.active} disabled={blocked} />
        <button className="secondary" disabled={blocked}>Lưu món chung</button>
      </form>}
      <form className="mt-4 border-t border-stone-200" onSubmit={(event) => submit(event, base + '/offers/' + item.id,
        (data) => ({ priceVnd: String(data.get('price')), active: data.has('active') }), 'Đã lưu giá và trạng thái bán.')}>
        <label>Giá tại chi nhánh (VND)<input name="price" inputMode="numeric" pattern="0|[1-9][0-9]{0,18}" defaultValue={item.priceVnd ?? ''} required disabled={blocked} /></label>
        <Toggle name="active" label="Bật bán tại chi nhánh" checked={item.selling} disabled={blocked} />
        <button disabled={blocked}>Lưu giá chi nhánh</button>
      </form>
    </article>)}
    {mode === 'tables' && tables.data?.items.map((table) => <article aria-label={table.code} className="panel" key={[table.id, table.name, table.active].join('/')}>
      <h3 className="font-semibold">{table.name} · {table.code}</h3>
      <p>{table.openBills ? table.openBills + ' bill mở' : 'Không có bill mở'}</p>
      <form onSubmit={(event) => submit(event, base + '/tables/' + table.id, entry, 'Đã lưu bàn.')}>
        <label>Tên hiển thị<input name="name" defaultValue={table.name} maxLength={120} required disabled={blocked} /></label>
        <Toggle name="active" label="Sử dụng bàn" checked={table.active} disabled={blocked} />
        <button disabled={blocked}>Lưu bàn</button>
      </form>
    </article>)}
    <div className="mt-3 flex gap-2">
      {cursor && <button className="secondary" disabled={blocked} onClick={() => setCursor(undefined)}>Trang đầu</button>}
      {current.data?.page.nextCursor && <button className="secondary" disabled={blocked} onClick={() => setCursor(current.data?.page.nextCursor ?? undefined)}>Trang tiếp</button>}
    </div>
  </>;
}

function Toggle({ name, label, checked, disabled }: { name: string; label: string; checked: boolean; disabled: boolean }) {
  return <label className="flex items-center gap-2"><input className="w-auto" name={name} type="checkbox" defaultChecked={checked} disabled={disabled} />{label}</label>;
}
