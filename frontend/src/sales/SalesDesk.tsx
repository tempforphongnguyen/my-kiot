import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, request } from '../api';
import type { Branch, Page, Session, Table } from '../api';
import { dateInput, money, vietnamTime } from './types';
import type { Bill, BillItem, BillPreview, CashResult, MenuItem, SplitResult } from './types';
import { EventLog, GiftApprovals, History, ItemEventForm, PaidAdjustment } from './Exceptions';

type Command = <T>(path: string, body: object, method?: 'POST' | 'PATCH') => Promise<T | undefined>;
type PendingCommand = { fingerprint: string; key: string; path: string; body: object; method: 'POST' | 'PATCH' };
type View = 'tables' | 'lookup' | 'backfill' | 'approvals';
type BillAction = 'preview' | 'split' | 'cash' | 'manual' | 'events' | 'adjust' | 'history';
const statusLabel = { open: 'Đang mở', paid: 'Đã thanh toán', cancelled: 'Đã hủy' };

async function listMenu(path: string): Promise<MenuItem[]> {
  const items: MenuItem[] = [];
  let cursor: string | null = null;
  do {
    const separator = path.includes('?') ? '&' : '?';
    const result: Page<MenuItem> = await request(path + separator + new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) }));
    items.push(...result.items);
    cursor = result.page.nextCursor;
  } while (cursor);
  return items;
}
function useSalesCommand(session: Session, branch: Branch) {
  const client = useQueryClient();
  const last = useRef<PendingCommand | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['tables', session.userId, branch.id] }),
      client.invalidateQueries({ queryKey: ['sales', session.userId, branch.id] }),
    ]);
  };
  const send: Command = async <T,>(path: string, body: object, method: 'POST' | 'PATCH' = 'POST') => {
    if (busy.current) return undefined;
    const fingerprint = JSON.stringify([path, method, body]);
    if (last.current && last.current.fingerprint !== fingerprint) {
      setError('Yêu cầu trước chưa rõ kết quả. Kiểm tra bill đang mở hoặc lịch sử trước khi tạo yêu cầu khác.');
      await refresh();
      return undefined;
    }
    const key = last.current?.key ?? crypto.randomUUID();
    last.current = { fingerprint, key, path, body, method };
    busy.current = true;
    setPending(true);
    setError('');
    try {
      const result = await request<T>(path, { method, body, csrf: session.csrfToken, key });
      last.current = null;
      setCanRetry(false);
      await refresh();
      return result;
    } catch (problem) {
      const definitive = problem instanceof ApiError && problem.status > 0 && problem.status < 500;
      if (definitive) last.current = null;
      setCanRetry(!definitive);
      if (problem instanceof ApiError && problem.status === 401) await client.invalidateQueries({ queryKey: ['session'] });
      const text = problem instanceof Error ? problem.message : 'Không thể xử lý yêu cầu';
      setError(definitive ? text : `${text}. Chưa rõ kết quả; thử lại cùng thao tác sau khi có kết nối.`);
      if (definitive) await refresh();
      return undefined;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  function retry() {
    const command = last.current;
    if (command) void send(command.path, command.body, command.method);
  }
  return { send, pending, error, canRetry, retry };
}

export function SalesDesk({ branch, tables, session }: { branch: Branch; tables: Table[]; session: Session }) {
  const [view, setView] = useState<View>('tables');
  const [tableId, setTableId] = useState<string>();
  const [billId, setBillId] = useState<string>();
  const [arrival, setArrival] = useState('');
  const [queryNumber, setQueryNumber] = useState('');
  const [search, setSearch] = useState('');
  const { send, pending, error, canRetry, retry } = useSalesCommand(session, branch);
  const cashier = session.role !== 'staff';
  const manager = session.role === 'manager' || session.role === 'owner';
  const base = `/branches/${branch.id}`;
  const key = ['sales', session.userId, branch.id];
  const table = tables.find((entry) => entry.id === tableId);
  const menu = useQuery({ queryKey: [...key, 'menu'], queryFn: () => listMenu(`${base}/menu`) });
  const selected = useQuery({ queryKey: [...key, 'bill', billId], queryFn: () => request<Bill>(`${base}/bills/${billId}`), enabled: Boolean(billId) });
  const lookup = useQuery({ queryKey: [...key, 'lookup', search], queryFn: () => request<Page<Bill>>(`${base}/bills${search ? `?billNo=${encodeURIComponent(search)}` : ''}`), enabled: view === 'lookup' });

  function changeView(next: View) {
    setView(next);
    setBillId(undefined);
    setTableId(undefined);
  }

  async function openBill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!table) return;
    const result = await send<Bill>(`${base}/bills`, { tableId: table.id, guestArrivedAt: dateInput(arrival) });
    if (result) { setBillId(result.id); setArrival(''); }
  }

  return <div className="mt-5 space-y-4">
    {cashier && <nav className="flex flex-wrap gap-2" aria-label="Bán hàng">
      <button className={view === 'tables' ? '' : 'secondary'} onClick={() => changeView('tables')}>Tại bàn</button>
      <button className={view === 'lookup' ? '' : 'secondary'} onClick={() => changeView('lookup')}>Tra cứu bill</button>
      <button className={view === 'backfill' ? '' : 'secondary'} onClick={() => changeView('backfill')}>Nhập bù bill mới</button>
      {manager && <button className={view === 'approvals' ? '' : 'secondary'} onClick={() => changeView('approvals')}>Duyệt món tặng</button>}
    </nav>}
    {error && <p role="alert">{error}</p>}
    {canRetry && <button className="secondary" disabled={pending} onClick={retry}>Kiểm tra và thử lại yêu cầu trước</button>}
    {view === 'tables' && <>
      <h2>Bàn</h2>
      {tables.length === 0 ? <p>Chưa có bàn.</p> : <div className="flex flex-wrap gap-2">
        {tables.map((entry) => <button key={entry.id} className={entry.id === tableId ? '' : 'secondary'} onClick={() => {
          setTableId(entry.id); setBillId(entry.openBillIds.length === 1 ? entry.openBillIds[0] : undefined);
        }}><span>{entry.name}</span><span className="ml-2 text-sm">{entry.openBillIds.length ? `${entry.openBillIds.length} bill mở` : 'Trống'}</span></button>)}
      </div>}
      {table && table.openBillIds.length === 0 && !billId && <form className="panel" onSubmit={openBill}>
        <h2>{table.name}</h2>
        <label>Giờ khách vào (giờ Việt Nam)<input type="datetime-local" value={arrival} onChange={(event) => setArrival(event.target.value)} /></label>
        <button disabled={pending}>Mở bill</button>
      </form>}
      {table && table.openBillIds.length > 1 && <div className="flex flex-wrap gap-2" aria-label="Bill đang mở">
        {table.openBillIds.map((id) => <BillLink key={id} id={id} base={base} queryKey={key} onOpen={() => setBillId(id)} />)}
      </div>}
      {table && table.openBillIds.length === 1 && billId !== table.openBillIds[0] &&
        <BillLink id={table.openBillIds[0]} base={base} queryKey={key} onOpen={() => setBillId(table.openBillIds[0])} />}
    </>}
    {view === 'lookup' && <section className="panel">
      <h2>Tra cứu bill</h2>
      <form onSubmit={(event) => { event.preventDefault(); setSearch(queryNumber.trim()); setBillId(undefined); }}>
        <label>Số bill<input value={queryNumber} inputMode="numeric" pattern="[0-9]*" onChange={(event) => setQueryNumber(event.target.value)} /></label>
        <button>Tìm bill</button>
      </form>
      {lookup.isPending && <p role="status">Đang tìm…</p>}
      {lookup.isError && <p role="alert">{lookup.error.message}</p>}
      {lookup.data?.items.length === 0 && <p>Không tìm thấy bill.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {lookup.data?.items.map((item) => <button className="secondary" key={item.id} onClick={() => setBillId(item.id)}>Bill #{item.billNo} · {statusLabel[item.status]}</button>)}
      </div>
    </section>}
    {view === 'backfill' && <BackfillForm queryKey={key} base={base} send={send} pending={pending} onBackfilled={(bill) => { setView('lookup'); setBillId(bill.id); }} />}
    {view === 'approvals' && manager && <GiftApprovals base={base} queryKey={key} send={send} pending={pending} />}
    {billId && selected.isPending && <p role="status">Đang tải bill…</p>}
    {billId && selected.isError && <p role="alert">{selected.error.message}</p>}
    {selected.data && <BillPanel key={selected.data.id} bill={selected.data} base={base} menu={menu.data ?? []} cashier={cashier} manager={manager}
      queryKey={key} send={send} pending={pending} onClose={(bill) => setBillId(cashier ? bill.id : undefined)} />}
  </div>;
}

function BillLink({ id, base, queryKey, onOpen }: { id: string; base: string; queryKey: string[]; onOpen: () => void }) {
  const bill = useQuery({ queryKey: [...queryKey, 'bill', id], queryFn: () => request<Bill>(`${base}/bills/${id}`) });
  return <button className="secondary" onClick={onOpen} disabled={!bill.data}>{bill.data ? `Mở bill #${bill.data.billNo}` : 'Đang tải bill…'}</button>;
}

function BillPanel({ bill, base, menu, cashier, manager, queryKey, send, pending, onClose }: {
  bill: Bill; base: string; menu: MenuItem[]; cashier: boolean; manager: boolean; queryKey: string[]; send: Command; pending: boolean; onClose: (bill: Bill) => void;
}) {
  const [menuId, setMenuId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [action, setAction] = useState<BillAction>();
  const endpoint = `${base}/bills/${bill.id}`;
  const preview = useQuery({ queryKey: [...queryKey, 'preview', bill.id, bill.version], queryFn: () => request<BillPreview>(`${endpoint}/preview`), enabled: action === 'preview' });
  const open = bill.status === 'open';

  return <section className="panel" aria-label={`Bill #${bill.billNo}`}>
    <h2>Bill #{bill.billNo}</h2>
    <p>{statusLabel[bill.status]}{bill.parentBillId ? ' · Bill tách' : ''}</p>
    {bill.guestArrivedAt && <p>Khách vào: {vietnamTime(bill.guestArrivedAt)}</p>}
    {bill.closedAt && <p>Thực thu: {vietnamTime(bill.closedAt)} · Ngày kinh doanh {bill.businessDate}</p>}
    {open && <form className="grid items-end gap-2 sm:grid-cols-[1fr_7rem_auto]" onSubmit={(event) => {
      event.preventDefault();
      const item = menu.find((entry) => entry.id === menuId);
      if (!item) return;
      void send<Bill>(`${endpoint}/items`, { expectedVersion: bill.version, menuItemId: item.id, quantity, expectedUnitPriceVnd: item.priceVnd }).then((result) => { if (result) setQuantity(1); });
    }}>
      <label>Món<select value={menuId} required onChange={(event) => setMenuId(event.target.value)}>
        <option value="">Chọn món</option>
        {menu.map((item) => <option value={item.id} key={item.id}>{item.name} · {money(item.priceVnd)}</option>)}
      </select></label>
      <label>Số lượng<input type="number" value={quantity} min={1} max={2147483647} required onChange={(event) => setQuantity(Number(event.target.value))} /></label>
      <button className="mb-3" disabled={pending || !menu.some((item) => item.id === menuId)}>Thêm món</button>
    </form>}
    {bill.items.length === 0 ? <p>Bill chưa có món.</p> : <ul className="mt-3 space-y-2">
      {bill.items.map((item) => <ItemRow key={`${item.id}:${bill.version}`} item={item} editable={open} pending={pending}
        onChange={(quantity) => void send(`${endpoint}/items/${item.id}`, { action: 'set_quantity', expectedVersion: bill.version, quantity }, 'PATCH')}
        onRemove={() => void send(`${endpoint}/items/${item.id}`, { action: 'remove', expectedVersion: bill.version }, 'PATCH')}
        eventForm={open && <ItemEventForm item={item} bill={bill} endpoint={endpoint} send={send} pending={pending} />} />)}
    </ul>}
    <p className="my-4 text-lg font-semibold">Tổng: {money(bill.effectiveTotalVnd)}</p>
    <div className="flex flex-wrap gap-2">
      <button className="secondary" onClick={() => setAction('preview')}>Bill tạm</button>
      <button className="secondary" onClick={() => setAction('events')}>Món tặng/lỗi đã ghi</button>
      {cashier && !open && <button className="secondary" onClick={() => setAction('history')}>Lịch sử bill</button>}
      {manager && bill.status === 'paid' && <button onClick={() => setAction('adjust')}>Sửa hoặc hủy bill đã chốt</button>}
      {open && bill.items.length === 0 && <button disabled={pending} onClick={() => {
        void send<Bill>(`${endpoint}/cancel-empty`, { expectedVersion: bill.version }).then((result) => { if (result) onClose(result); });
      }}>Hủy bill trống</button>}
      {open && cashier && bill.items.length > 0 && <>
        <button disabled={pending} onClick={() => setAction('split')}>Tách bill</button>
        <button disabled={pending} onClick={() => setAction('cash')}>Chốt tiền mặt</button>
        <button className="secondary" disabled={pending} onClick={() => setAction('manual')}>Nhập bù bill này</button>
      </>}
    </div>
    {action && <div className="panel" key={`${action}:${bill.version}`}>
      <button className="secondary" onClick={() => setAction(undefined)}>Đóng</button>
      {action === 'events' && <EventLog endpoint={endpoint} queryKey={queryKey} />}
      {action === 'history' && <History endpoint={endpoint} queryKey={queryKey} />}
      {action === 'adjust' && bill.status === 'paid' && manager && <PaidAdjustment bill={bill} menu={menu} endpoint={endpoint} send={send} pending={pending} done={() => setAction('history')} />}
      {action === 'preview' && <>
        <h3 className="my-2 font-semibold">Bill tạm tính</h3>
        {preview.isPending && <p role="status">Đang tải bill tạm…</p>}
        {preview.isError && <p role="alert">{preview.error.message}</p>}
        {preview.data && <>
          <ul>{preview.data.items.map((item) => <li key={item.id}>{item.name} × {item.quantity} · {money(item.lineTotalVnd)}</li>)}</ul>
          <p>Tạm tính: {money(preview.data.totalVnd)}</p>
          <a className="inline-block mt-2 underline" href={`/api/v1${endpoint}/preview.pdf?version=${preview.data.version}`} target="_blank" rel="noopener">In</a>
        </>}
      </>}
      {open && cashier && action === 'split' && <SplitForm bill={bill} pending={pending} onSubmit={async (items) => {
        const result = await send<SplitResult>(`${endpoint}/splits`, { expectedVersion: bill.version, items });
        if (result) setAction(undefined);
      }} />}
      {open && cashier && (action === 'cash' || action === 'manual') && <CashForm total={bill.effectiveTotalVnd} manual={action === 'manual'} pending={pending} onSubmit={async (amount, receivedAt) => {
        const result = await send<CashResult>(`${endpoint}/cash-payment`, { mode: receivedAt ? 'manual_backfill' : 'direct', expectedVersion: bill.version, confirmedTotalVnd: amount, receivedAt });
        if (result) { setAction(undefined); onClose(result.bill); }
      }} />}
    </div>}
  </section>;
}

function ItemRow({ item, editable, pending, onChange, onRemove, eventForm }: { item: BillItem; editable: boolean; pending: boolean; onChange: (quantity: number) => void; onRemove: () => void; eventForm: React.ReactNode }) {
  const [quantity, setQuantity] = useState(item.quantity);
  return <li className="border-b border-stone-200 pb-2">
    <p>{item.name} × {item.quantity} · {money(item.lineTotalVnd)}{item.isGift && ' · Món tặng'}</p>
    {editable && <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); onChange(quantity); }}>
      {!item.isGift && <><input aria-label={`Số lượng ${item.name}`} className="max-w-24" type="number" value={quantity} min={1} max={2147483647} required onChange={(event) => setQuantity(Number(event.target.value))} />
      <button className="secondary" disabled={pending || quantity === item.quantity}>Lưu số lượng</button></>}
      <button className="secondary" type="button" disabled={pending} onClick={onRemove}>Bỏ món</button>
    </form>}
    {eventForm}
  </li>;
}

function SplitForm({ bill, pending, onSubmit }: { bill: Bill; pending: boolean; onSubmit: (items: { itemId: string; quantity: number }[]) => Promise<void> }) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const lines = bill.items.filter((item) => (selected[item.id] ?? 0) > 0);
  const moved = lines.reduce((sum, item) => sum + (item.isGift ? 0n : BigInt(item.unitPriceVnd) * BigInt(selected[item.id] || 0)), 0n);
  const keepsItem = bill.items.some((item) => (selected[item.id] ?? 0) < item.quantity);
  return <form onSubmit={(event) => { event.preventDefault(); if (keepsItem) void onSubmit(lines.map((item) => ({ itemId: item.id, quantity: selected[item.id] }))); }}>
    <h3 className="my-2 font-semibold">Tách sang bill mới</h3>
    {bill.items.map((item) => <label key={item.id}>Số lượng tách · {item.name}<input type="number" min={0} max={item.quantity} value={selected[item.id] ?? 0} onChange={(event) => setSelected({ ...selected, [item.id]: Number(event.target.value) })} /></label>)}
    <p>Bill mới: {money(moved)} · Bill gốc: {money(BigInt(bill.effectiveTotalVnd) - moved)}</p>
    {!keepsItem && <p role="alert">Bill gốc phải còn ít nhất một món.</p>}
    <button className="mt-2" disabled={pending || !keepsItem || lines.length === 0}>Xác nhận tách</button>
  </form>;
}

function CashForm({ total, manual, pending, onSubmit }: { total: string; manual: boolean; pending: boolean; onSubmit: (amount: string, receivedAt?: string) => Promise<void> }) {
  const [amount, setAmount] = useState(manual ? '' : total);
  const [receivedAt, setReceivedAt] = useState('');
  return <form onSubmit={(event) => { event.preventDefault(); void onSubmit(amount, dateInput(receivedAt)); }}>
    <h3 className="my-2 font-semibold">{manual ? 'Nhập bù trên bill đang mở' : 'Chốt tiền mặt'}</h3>
    <p>Tổng hệ thống: {money(total)}</p>
    {manual && <label>Giờ thực thu (giờ Việt Nam)<input type="datetime-local" required value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} /></label>}
    <label>{manual ? 'Số tiền trên bill giấy (VND)' : 'Số tiền xác nhận (VND)'}<input inputMode="numeric" pattern="0|[1-9][0-9]{0,18}" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
    <button disabled={pending}>{manual ? 'Xác nhận nhập bù' : 'Xác nhận chốt tiền mặt'}</button>
  </form>;
}

function BackfillForm({ queryKey, base, send, pending, onBackfilled }: { queryKey: string[]; base: string; send: Command; pending: boolean; onBackfilled: (bill: Bill) => void }) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [date, setDate] = useState('');
  const receivedAt = dateInput(date);
  const history = useQuery({
    queryKey: [...queryKey, 'backfill-menu', receivedAt],
    queryFn: () => listMenu(base + '/backfill-menu?' + new URLSearchParams({ receivedAt: receivedAt ?? '' })),
    enabled: Boolean(receivedAt),
  });
  const menu = history.data ?? [];
  const lines = menu.filter(({ id }) => (selected[id] ?? 0) > 0);
  const total = lines.reduce((sum, item) => sum + BigInt(item.priceVnd) * BigInt(selected[item.id]), 0n);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const result = await send<CashResult>(`${base}/backfill-bills`, {
      receivedAt, guestArrivedAt: dateInput(String(values.get('arrival'))),
      confirmedTotalVnd: String(values.get('amount')), items: lines.map((item) => ({ menuItemId: item.id, quantity: selected[item.id] })),
    });
    if (result) onBackfilled(result.bill);
  };
  return <form className="panel" onSubmit={submit}>
    <h2>Nhập bù bill mới</h2>
    <p>Dùng khi giao dịch chưa có bill trên hệ thống.</p>
    <label>Giờ thực thu (giờ Việt Nam)<input name="received" type="datetime-local" value={date} required onChange={(event) => { setDate(event.target.value); setSelected({}); }} /></label>
    <label>Giờ khách vào (giờ Việt Nam)<input name="arrival" type="datetime-local" /></label>
    {receivedAt && history.isPending && <p role="status">Đang tra giá tại giờ thực thu…</p>}
    {history.isError && <p role="alert">{history.error.message}</p>}
    {history.isSuccess && menu.length === 0 && <p>Không có dữ liệu giá bán tại giờ thực thu đã chọn.</p>}
    {menu.map((item) => <label key={item.id}>Số lượng · {item.name} ({money(item.priceVnd)})
      <input type="number" min={0} max={2147483647} value={selected[item.id] ?? 0} onChange={(event) => setSelected({ ...selected, [item.id]: Number(event.target.value) })} />
    </label>)}
    <p>Tổng hệ thống: {money(total)}</p>
    <label>Số tiền trên bill giấy (VND)<input name="amount" inputMode="numeric" pattern="0|[1-9][0-9]{0,18}" required /></label>
    <button disabled={pending || lines.length === 0}>Tạo và chốt bill nhập bù</button>
  </form>;
}
