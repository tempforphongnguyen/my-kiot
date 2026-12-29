import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api';
import type { Page } from '../api';
import { money } from './types';
import type { Bill, BillItem, MenuItem } from './types';

type EventRow = { id: string; itemId: string; type: 'gift' | 'defect'; quantity: number; reasonCode: string; note: string | null; resolution: string | null; status: string };
type Approval = { targetId: string; billId: string; status: string };
type Snapshot = { status: Bill['status']; effectiveTotalVnd: string; items: BillItem[] };
type Revision = { version: number; action: string; before: Snapshot | null; after: Snapshot; differenceVnd: string; reason: string | null; actedAt: string; actedBy: string };
type Send = <T>(path: string, body: object, method?: 'POST' | 'PATCH') => Promise<T | undefined>;
const stateNames: Record<string, string> = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã từ chối', recorded: 'Đã ghi nhận' };
const actionNames: Record<string, string> = { close: 'Chốt bill', modify: 'Sửa bill đã chốt', cancel: 'Hủy bill đã chốt', cancel_empty: 'Hủy bill trống' };
const billStates = { open: 'Đang mở', paid: 'Đã thanh toán', cancelled: 'Đã hủy' };
const previewQuantity = (quantity: number) => BigInt(Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : 0);

export function ItemEventForm({ item, bill, endpoint, send, pending }: { item: BillItem; bill: Bill; endpoint: string; send: Send; pending: boolean }) {
  const reasonsId = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'gift' | 'defect'>('defect');
  const [amount, setAmount] = useState(item.quantity);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [resolution, setResolution] = useState('remake');
  return <div className="mt-2">
    <button type="button" className="secondary" onClick={() => setOpen(!open)}>{open ? 'Đóng ghi nhận món' : 'Ghi nhận món tặng/lỗi'}</button>
    {open && <form onSubmit={async (event) => {
      event.preventDefault();
      const result = await send(`${endpoint}/items/${item.id}/events`, { type: kind, expectedVersion: bill.version,
        quantity: amount, reasonCode: reason.trim(), note: note.trim() || undefined, ...(kind === 'defect' ? { resolution } : {}) });
      if (result) setOpen(false);
    }}>
      <label>Loại ghi nhận<select value={kind} onChange={(event) => setKind(event.target.value as 'gift' | 'defect')}>
        {!item.isGift && <option value="gift">Món tặng</option>}<option value="defect">Món lỗi</option>
      </select></label>
      <label>Số phần ghi nhận<input type="number" min={1} max={item.quantity} value={amount} onChange={(event) => setAmount(Number(event.target.value))} required /></label>
      <label>Lý do món<input list={reasonsId} maxLength={128} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
      <datalist id={reasonsId}>
        {(kind === 'gift' ? ['Món ra chậm', 'Món không đạt', 'Tặng theo chính sách'] : ['Món không đạt', 'Sai món', 'Món hư']).map((value) => <option key={value} value={value} />)}
      </datalist>
      {kind === 'defect' && <label>Cách xử lý<select value={resolution} onChange={(event) => setResolution(event.target.value)}>
        <option value="remake">Làm lại</option><option value="replace">Đổi món</option><option value="other">Khác</option>
      </select></label>}
      <label>Ghi chú món<input maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <button disabled={pending || !reason.trim()}>Lưu ghi nhận món</button>
    </form>}
  </div>;
}

export function EventLog({ endpoint, queryKey }: { endpoint: string; queryKey: string[] }) {
  const rows = useQuery({ queryKey: [...queryKey, 'events', endpoint], queryFn: () => request<Page<EventRow>>(`${endpoint}/item-events`) });
  return <div className="mt-2">
    {rows.isError && <p role="alert">{rows.error.message}</p>}
    {rows.data?.items.length === 0 && <p>Chưa ghi nhận món tặng/lỗi.</p>}
    <ul>{rows.data?.items.map((row) => <li key={row.id}>
      {row.type === 'gift' ? 'Món tặng' : 'Món lỗi'} · {row.quantity} phần · {row.reasonCode} · {stateNames[row.status]}
      {row.resolution && <> · {({ remake: 'Làm lại', replace: 'Đổi món', other: 'Khác' } as Record<string, string>)[row.resolution]}</>}
      {row.note && <> · {row.note}</>}
    </li>)}</ul>
  </div>;
}

export function GiftApprovals({ base, queryKey, send, pending }: { base: string; queryKey: string[]; send: Send; pending: boolean }) {
  const [filter, setFilter] = useState('pending');
  const rows = useQuery({ queryKey: [...queryKey, 'approvals', filter], queryFn: () => request<Page<Approval>>(`${base}/approvals?kind=gift${filter ? `&status=${filter}` : ''}`) });
  return <section className="panel">
    <h2>Duyệt món tặng</h2>
    <label>Trạng thái duyệt<select value={filter} onChange={(event) => setFilter(event.target.value)}>
      <option value="pending">Chờ duyệt</option><option value="approved">Đã duyệt</option><option value="rejected">Đã từ chối</option><option value="">Tất cả</option>
    </select></label>
    {rows.isPending && <p role="status">Đang tải…</p>}
    {rows.isError && <p role="alert">{rows.error.message}</p>}
    {rows.data?.items.length === 0 && <p>Không có món tặng trong trạng thái này.</p>}
    {rows.data?.items.map((row) => <ApprovalCard key={row.targetId} row={row} base={base} queryKey={queryKey} send={send} pending={pending} />)}
  </section>;
}

function ApprovalCard({ row, base, queryKey, send, pending }: { row: Approval; base: string; queryKey: string[]; send: Send; pending: boolean }) {
  const [reason, setReason] = useState('');
  const endpoint = `${base}/bills/${row.billId}`;
  const bill = useQuery({ queryKey: [...queryKey, 'bill', row.billId], queryFn: () => request<Bill>(endpoint) });
  const details = useQuery({ queryKey: [...queryKey, 'events', endpoint], queryFn: () => request<Page<EventRow>>(`${endpoint}/item-events?limit=100`) });
  const event = details.data?.items.find((item) => item.id === row.targetId);
  return <article className="panel" aria-label={`Yêu cầu tặng ${bill.data?.billNo ?? ''}`}>
    <h3>Bill #{bill.data?.billNo ?? '…'} · {stateNames[row.status]}</h3>
    {event && <p>{event.quantity} phần · {event.reasonCode}{event.note && ` · ${event.note}`}</p>}
    {row.status === 'pending' && <form onSubmit={(event) => {
      event.preventDefault();
      void send(`${base}/gift-events/${row.targetId}/decision`, { decision: 'reject', reason: reason.trim() });
    }}>
      <p>Từ chối sẽ trả giá gốc cho phần chưa chốt. Phần đã chốt giữ nguyên.</p>
      <label>Lý do từ chối<input value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} required /></label>
      <div className="flex gap-2">
        <button type="button" disabled={pending} onClick={() => void send(`${base}/gift-events/${row.targetId}/decision`, { decision: 'approve' })}>Duyệt tặng</button>
        <button disabled={pending || !reason.trim()}>Từ chối tặng</button>
      </div>
    </form>}
  </article>;
}

export function History({ endpoint, queryKey }: { endpoint: string; queryKey: string[] }) {
  const query = useQuery({ queryKey: [...queryKey, 'history', endpoint], queryFn: () => request<Page<Revision>>(`${endpoint}/history`) });
  return <section className="mt-3">
    <h3 className="font-semibold">Lịch sử bill</h3>
    {query.isError && <p role="alert">{query.error.message}</p>}
    {query.data?.items.length === 0 && <p>Chưa có phiên bản lịch sử.</p>}
    {query.data?.items.slice().sort((a,b) => b.version - a.version).map((entry) => <details key={entry.version} className="mt-2 border-b border-stone-200 pb-2">
      <summary>{actionNames[entry.action] ?? entry.action} · v{entry.version} · Chênh lệch {money(entry.differenceVnd)}</summary>
      {entry.reason && <p>Lý do: {entry.reason}</p>}
      <p>{new Date(entry.actedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · Người thao tác: {entry.actedBy}</p>
      {entry.before && <SnapshotView label="Trước thay đổi" snapshot={entry.before} />}
      <SnapshotView label="Sau thay đổi" snapshot={entry.after} />
    </details>)}
  </section>;
}

function SnapshotView({ label, snapshot }: { label: string; snapshot: Snapshot }) {
  return <div><p>{label} · {billStates[snapshot.status]} · {money(snapshot.effectiveTotalVnd)}</p>
    <ul>{snapshot.items.map((item) => <li key={item.id}>{item.name} × {item.quantity} · {money(item.lineTotalVnd)}</li>)}</ul></div>;
}

export function PaidAdjustment({ bill, endpoint, menu, send, pending, done }: { bill: Bill; endpoint: string; menu: MenuItem[]; send: Send; pending: boolean; done: () => void }) {
  const [kind, setKind] = useState<'modify' | 'cancel'>('modify');
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState<Record<string, number>>({});
  const [added, setAdded] = useState('');
  const [addedQty, setAddedQty] = useState(1);
  const changes = bill.items.flatMap<Record<string, unknown>>((item) => {
    const next = qty[item.id];
    return next === undefined || next === item.quantity ? [] : [next === 0 ? { action: 'remove', itemId: item.id } : { action: 'set_quantity', itemId: item.id, quantity: next }];
  });
  if (added) changes.push({ action: 'add', menuItemId: added, quantity: addedQty });
  const addedItem = menu.find((item) => item.id === added);
  const preview = kind === 'cancel' ? 0n : bill.items.reduce((sum, item) => sum + (item.isGift ? 0n : BigInt(item.unitPriceVnd) * previewQuantity(qty[item.id] ?? item.quantity)), 0n)
    + (addedItem ? BigInt(addedItem.priceVnd) * previewQuantity(addedQty) : 0n);
  return <form onSubmit={async (event) => {
    event.preventDefault();
    const result = await send(`${endpoint}/adjustments`, { expectedVersion: bill.version, action: kind, reason: reason.trim(), ...(kind === 'modify' ? { changes } : {}) });
    if (result) done();
  }}>
    <label>Thao tác với bill đã chốt<select value={kind} onChange={(event) => setKind(event.target.value as 'modify' | 'cancel')}>
      <option value="modify">Sửa bill</option><option value="cancel">Hủy bill</option>
    </select></label>
    {kind === 'modify' && <>
      {bill.items.map((item) => <label key={item.id}>Sửa số lượng · {item.name}<input type="number" min={0}
        max={item.isGift ? item.quantity : 2147483647} value={qty[item.id] ?? item.quantity} onChange={(event) => setQty({...qty, [item.id]:Number(event.target.value)})} /></label>)}
      <label>Món bổ sung<select value={added} onChange={(event) => setAdded(event.target.value)}><option value="">Không thêm món</option>
        {menu.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {added && <label>Số lượng thêm<input min={1} max={2147483647} type="number" value={addedQty} onChange={(event) => setAddedQty(Number(event.target.value))} required /></label>}
    </>}
    <p>Giá trị hiệu lực sau khi lưu: {money(preview)} · Chênh lệch: {money(preview - BigInt(bill.effectiveTotalVnd))}</p>
    <p>Khoản thu gốc vẫn được lưu. V1 không ghi giao dịch hoàn tiền hoặc thu thêm.</p>
    <label>Lý do sửa hoặc hủy<input maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
    <button disabled={pending || !reason.trim() || (kind === 'modify' && !changes.length)}>{kind === 'modify' ? 'Lưu sửa bill' : 'Xác nhận hủy bill'}</button>
  </form>;
}
