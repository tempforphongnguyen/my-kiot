import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, request } from '../api';
import type { Branch, Page, Session } from '../api';
import { vietnamTime } from '../sales/types';
import { StockCatalog } from './StockCatalog';

interface Balance {
  inventoryItemId: string;
  name: string;
  unit: string;
  onHand: string;
}

type CountStatus = 'matched' | 'pending' | 'approved' | 'rejected';
interface CountLine {
  id: string;
  name: string;
  unit: string;
  bookQty: string;
  countedQty: string;
  variance: string;
  currentQty: string;
  projectedQty: string;
  reason: string | null;
  status: CountStatus;
  countedAt: string;
  decidedAt: string | null;
  decisionReason: string | null;
  pendingSiblings: number;
}

type Draft = { inventoryItemId: string; expectedBookQty: string; countedQty: string; reason: string };
type Write = { path: string; body: object; key: string; success: string };
type Action = { mode: 'in' | 'out'; item: Balance } | { mode: 'count'; item: Balance };
const statuses: Record<CountStatus, string> = { matched: 'Khớp tồn', pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã từ chối' };
const quantityPattern = '(0|[1-9][0-9]{0,14})([.][0-9]{1,3})?';
const stock = (value: string, unit: string) => value.replace('.', ',') + ' ' + unit;
const problemText = (value: unknown) => value instanceof Error ? value.message : 'Không thể xử lý yêu cầu';

export function InventoryDesk({ session, branch }: { session: Session; branch: Branch }) {
  const client = useQueryClient();
  const base = '/branches/' + branch.id + '/inventory';
  const keyPrefix = ['inventory', session.userId, branch.id];
  const canDecide = session.role === 'manager' || session.role === 'owner';
  const [view, setView] = useState<'stock' | 'history' | 'pending' | 'catalog'>('stock');
  const [batch, setBatch] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const last = useRef<Write | null>(null);
  const active = useRef(false);
  const stockPage = useQuery({
    queryKey: [...keyPrefix, 'balances', cursor], enabled: view === 'stock',
    queryFn: () => request<Page<Balance>>(base + '/balances' + (cursor ? '?cursor=' + cursor : '')),
  });
  const countPage = useQuery({
    queryKey: [...keyPrefix, 'counts', view, cursor], enabled: view === 'history' || view === 'pending',
    queryFn: () => request<Page<CountLine>>(base + '/counts?' + new URLSearchParams({
      ...(view === 'pending' ? { status: 'pending' } : {}), ...(cursor ? { cursor } : {}),
    })),
  });

  async function send(command: Write) {
    if (active.current) return;
    active.current = true;
    last.current = command;
    setPending(true);
    setError('');
    setNotice('');
    try {
      await request(command.path, { method: 'POST', csrf: session.csrfToken, key: command.key, body: command.body });
      last.current = null;
      setUncertain(false);
      setAction(null);
      setRejection(null);
      setBatch(false);
      setDrafts({});
      setNotice(command.success);
      await Promise.all([
        client.invalidateQueries({ queryKey: keyPrefix }),
        client.invalidateQueries({ queryKey: ['reports', session.userId] }),
      ]);
    } catch (err) {
      const definitive = err instanceof ApiError && err.status > 0 && err.status < 500;
      if (definitive) last.current = null;
      setUncertain(!definitive);
      setError(problemText(err) + (definitive ? '' : '. Hãy gửi lại cùng yêu cầu để xác nhận kết quả.'));
      if (err instanceof ApiError && err.status === 401) await client.invalidateQueries({ queryKey: ['session'] });
      if (err instanceof ApiError && err.status === 409) {
        if (err.code === 'STOCK_BALANCE_CHANGED') { setAction(null); setBatch(false); setDrafts({}); }
        await client.invalidateQueries({ queryKey: keyPrefix });
      }
    } finally {
      active.current = false;
      setPending(false);
    }
  }

  function submit(path: string, body: object, success: string) {
    if (!last.current) void send({ path, body, success, key: crypto.randomUUID() });
  }

  function saveStock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    const form = new FormData(event.currentTarget);
    const amount = String(form.get('quantity') ?? '');
    const reason = String(form.get('reason') ?? '').trim();
    const item = { inventoryItemId: action.item.inventoryItemId, ...(reason ? { reason } : {}) };
    if (action.mode === 'count') {
      submit(base + '/counts', { countedAt: new Date().toISOString(), lines: [{ ...item, expectedBookQty: action.item.onHand, countedQty: amount }] }, 'Đã lưu phiếu kiểm kho.');
    } else {
      submit(base + '/movements', { ...item, direction: action.mode, quantity: amount }, action.mode === 'in' ? 'Đã nhập kho.' : 'Đã xuất kho.');
    }
  }

  function decide(line: CountLine, decision: 'approve' | 'reject', reason?: string) {
    submit(base + '/count-lines/' + line.id + '/decision', { decision, ...(reason ? { reason } : {}) },
      decision === 'approve' ? 'Đã duyệt và cập nhật tồn kho.' : 'Đã từ chối chênh lệch. Tồn kho giữ nguyên.');
  }

  function changeView(next: typeof view) {
    if ((action || (batch && Object.keys(drafts).length > 0)) && !window.confirm('Rời biểu mẫu kho đang nhập?')) return;
    setAction(null);
    setRejection(null);
    setCursor(null);
    setBatch(false);
    setDrafts({});
    setError('');
    setNotice('');
    setView(next);
  }

  function setDraft(item: Balance, field: 'countedQty' | 'reason', value: string) {
    setDrafts((current) => {
      const previous = current[item.inventoryItemId] ?? {
        inventoryItemId: item.inventoryItemId, expectedBookQty: item.onHand, countedQty: '', reason: '',
      };
      return { ...current, [item.inventoryItemId]: { ...previous, [field]: value } };
    });
  }

  function saveBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = Object.values(drafts).filter((row) => row.countedQty !== '').map(({ reason, ...row }) => ({
      ...row, ...(reason.trim() ? { reason: reason.trim() } : {}),
    }));
    if (lines.length) submit(base + '/counts', { countedAt: new Date().toISOString(), lines }, 'Đã lưu phiếu kiểm kho.');
  }
  const page = view === 'stock' ? stockPage : countPage;
  const blocked = pending || uncertain;
  return <section aria-label="Kho">
    <h2>Kho</h2>
    <nav className="mt-3 flex flex-wrap gap-2" aria-label="Nghiệp vụ kho">
      <button aria-pressed={view === 'stock'} disabled={blocked} onClick={() => changeView('stock')}>Tồn kho</button>
      <button aria-pressed={view === 'history'} disabled={blocked} onClick={() => changeView('history')}>Lịch sử kiểm kho</button>
      {canDecide && <button aria-pressed={view === 'pending'} disabled={blocked} onClick={() => changeView('pending')}>Duyệt chênh lệch</button>}
      {canDecide && <button aria-pressed={view === 'catalog'} disabled={blocked} onClick={() => changeView('catalog')}>Danh mục kho</button>}
    </nav>
    {notice && <p role="status" className="mt-3">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {uncertain && <button disabled={pending} onClick={() => { if (last.current) void send(last.current); }}>Gửi lại yêu cầu</button>}
    {view === 'catalog' && <StockCatalog base={base} queryKey={keyPrefix} owner={session.role === 'owner'} blocked={blocked} submit={submit} />}
    {view !== 'catalog' && page.isPending && <p role="status">Đang tải dữ liệu kho…</p>}
    {view !== 'catalog' && page.isError && <p role="alert">{problemText(page.error)}</p>}
    {view === 'stock' && stockPage.data && <div className="mt-3 space-y-3">
      {!batch && stockPage.data.items.length > 0 && <button disabled={blocked || !!action} onClick={() => setBatch(true)}>Kiểm nhiều mặt hàng</button>}
      {batch && <form onSubmit={saveBatch} aria-label="Phiếu kiểm nhiều mặt hàng" className="panel">
        <h3>Số đếm thực tế</h3>
        <p>Bỏ trống mặt hàng chưa kiểm. Phiếu giữ các dòng đã nhập khi chuyển trang.</p>
        {stockPage.data.items.map((item) => <fieldset key={item.inventoryItemId} className="my-3 rounded border border-stone-200 p-3">
          <legend>{item.name}</legend>
          <p>Tồn ghi nhận: {stock(drafts[item.inventoryItemId]?.expectedBookQty ?? item.onHand, item.unit)}</p>
          <label>Số đếm · {item.name}
            <input inputMode="decimal" pattern={quantityPattern} disabled={blocked}
              value={drafts[item.inventoryItemId]?.countedQty ?? ''} onChange={(event) => setDraft(item, 'countedQty', event.target.value)} />
          </label>
          <label>Lý do · {item.name}
            <input maxLength={1000} disabled={blocked} value={drafts[item.inventoryItemId]?.reason ?? ''} onChange={(event) => setDraft(item, 'reason', event.target.value)} />
          </label>
        </fieldset>)}
        <div className="flex gap-2">
          <button disabled={blocked || !Object.values(drafts).some((row) => row.countedQty !== '')}>Lưu phiếu kiểm</button>
          <button type="button" className="secondary" disabled={blocked} onClick={() => { setBatch(false); setDrafts({}); }}>Đóng phiếu</button>
        </div>
      </form>}
      {!stockPage.data.items.length && <p>Chưa có mặt hàng trong kho.</p>}
      {!batch && stockPage.data.items.map((item) => <article key={item.inventoryItemId} aria-label={item.name} className="rounded border border-stone-200 p-3">
        <h3 className="font-semibold">{item.name}</h3>
        <p>Tồn ghi nhận: {stock(item.onHand, item.unit)}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button className="secondary" disabled={blocked || !!action} onClick={() => setAction({ mode: 'in', item })}>Nhập kho</button>
          <button className="secondary" disabled={blocked || !!action} onClick={() => setAction({ mode: 'out', item })}>Xuất kho</button>
          <button className="secondary" disabled={blocked || !!action} onClick={() => setAction({ mode: 'count', item })}>Kiểm kho</button>
        </div>
      </article>)}
      {action && <form aria-label="Ghi kho" onSubmit={saveStock} className="rounded border border-stone-200 p-3">
        <h3 className="font-semibold">{action.mode === 'count' ? 'Kiểm kho' : action.mode === 'in' ? 'Nhập kho' : 'Xuất kho'} · {action.item.name}</h3>
        <p>Tồn lúc mở biểu mẫu: {stock(action.item.onHand, action.item.unit)}</p>
        <label>{action.mode === 'count' ? 'Số đếm thực tế' : 'Số lượng'} ({action.item.unit})
          <input name="quantity" inputMode="decimal" pattern={quantityPattern} disabled={blocked} required />
        </label>
        <label>Lý do{action.mode === 'count' ? ' (bắt buộc khi lệch)' : ''}
          <input name="reason" maxLength={1000} disabled={blocked} />
        </label>
        <div className="flex gap-2"><button disabled={blocked}>{action.mode === 'count' ? 'Lưu số đếm' : 'Lưu biến động'}</button>
          <button className="secondary" type="button" disabled={blocked} onClick={() => setAction(null)}>Đóng biểu mẫu</button></div>
      </form>}
    </div>}
    {(view === 'history' || view === 'pending') && countPage.data && <div className="mt-3 space-y-3">
      {!countPage.data.items.length && <p>{view === 'pending' ? 'Không có chênh lệch chờ duyệt.' : 'Chưa có phiếu kiểm kho.'}</p>}
      {countPage.data.items.map((line) => <article key={line.id} aria-label={line.name + ' · ' + statuses[line.status]} className="rounded border border-stone-200 p-3">
        <h3 className="font-semibold">{line.name} · {statuses[line.status]}</h3>
        <p>Đếm lúc {vietnamTime(line.countedAt)}</p>
        <p>Tồn lúc đếm: {stock(line.bookQty, line.unit)} · Số đếm: {stock(line.countedQty, line.unit)} · Chênh lệch: {stock(line.variance, line.unit)}</p>
        {line.reason && <p>Lý do kiểm kho: {line.reason}</p>}
        {line.decidedAt && <p>Quyết định lúc {vietnamTime(line.decidedAt)}{line.decisionReason ? ' · ' + line.decisionReason : ''}</p>}
        {line.status === 'pending' && <>
          {line.pendingSiblings > 0 && <p className="font-semibold">Có dòng chờ trùng. Hãy từ chối các dòng trùng trước khi duyệt.</p>}
          <p>Tồn hiện tại: {stock(line.currentQty, line.unit)} · Nếu duyệt: {stock(line.projectedQty, line.unit)}</p>
          {canDecide && view === 'pending' && <div className="mt-2 flex flex-wrap gap-2">
            <button disabled={blocked || line.pendingSiblings > 0} onClick={() => decide(line, 'approve')}>Duyệt điều chỉnh</button>
            <button className="secondary" disabled={blocked} onClick={() => setRejection(line.id)}>Từ chối</button>
          </div>}
          {rejection === line.id && <form onSubmit={(event) => {
            event.preventDefault();
            const note = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
            if (note) decide(line, 'reject', note);
            else setError('Cần nhập lý do từ chối.');
          }}>
            <label>Lý do từ chối<input name="reason" maxLength={1000} disabled={blocked} required /></label>
            <div className="flex gap-2"><button disabled={blocked}>Xác nhận từ chối</button>
              <button type="button" className="secondary" disabled={blocked} onClick={() => setRejection(null)}>Đóng biểu mẫu</button></div>
          </form>}
        </>}
      </article>)}
    </div>}
    <div className="mt-3 flex gap-2">
      {view !== 'catalog' && cursor && <button className="secondary" disabled={blocked || !!action} onClick={() => setCursor(null)}>Trang đầu</button>}
      {view !== 'catalog' && page.data?.page.nextCursor && <button className="secondary" disabled={blocked || !!action} onClick={() => setCursor(page.data?.page.nextCursor ?? null)}>Trang tiếp</button>}
    </div>
  </section>;
}
