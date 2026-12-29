import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api';
import type { Branch, Page, Session } from '../api';
import { money } from '../sales/types';
import { StockTrace } from './StockTrace';

type Group = 'hour' | 'day' | 'month';
interface Revenue {
  totalVnd: string;
  buckets: { businessDate: string | null; month: string | null; hour: number | null; revenueVnd: string; billCount: number }[];
}
interface StockReport {
  page: Page<never>['page'];
  rows: { inventoryItemId: string; name: string; unit: string; openingQty: string; inQty: string; outQty: string; adjustmentQty: string; closingQty: string }[];
  gifts: { billId: string; itemName: string; quantity: number; status: 'pending' | 'approved' | 'rejected' }[];
}
const giftStatus = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Đã từ chối' };
const vietnamDay = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(new Date(Date.now() - 91 * 60_000));
const labels = { hour: 'Giờ', day: 'Ngày', month: 'Tháng' };
const tableClass = 'mt-3 w-full text-left [&_td]:p-2 [&_th]:p-2 [&_tr]:border-b [&_tr]:border-stone-200';

export function ReportDesk({ session, branch, branches }: { session: Session; branch: Branch; branches: Branch[] }) {
  const [trace, setTrace] = useState<StockReport['rows'][number]>();
  const [mode, setMode] = useState<'revenue' | 'inventory'>('revenue');
  const [period, setPeriod] = useState(() => ({ from: vietnamDay(), to: vietnamDay(), groupBy: 'day' as Group, branchId: '' }));
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const revenue = useQuery({
    queryKey: ['reports', session.userId, 'revenue', period], enabled: mode === 'revenue',
    queryFn: () => request<Revenue>('/reports/revenue?' + new URLSearchParams({
      from: period.from, to: period.to, groupBy: period.groupBy, ...(period.branchId ? { branchId: period.branchId } : {}),
    })),
  });
  const inventory = useQuery({
    queryKey: ['reports', session.userId, 'inventory', branch.id, period.from, period.to, cursor], enabled: mode === 'inventory',
    queryFn: () => request<StockReport>('/branches/' + branch.id + '/reports/inventory?' + new URLSearchParams({
      from: period.from, to: period.to, ...(cursor ? { cursor } : {}),
    })),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const from = String(data.get('from')), to = String(data.get('to'));
    if (from > to) { setError('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.'); return; }
    setError('');
    setCursor(null);
    setTrace(undefined);
    setPeriod({ from, to, groupBy: (data.get('groupBy') ?? period.groupBy) as Group, branchId: String(data.get('branchId') ?? period.branchId) });
  }
  const current = mode === 'revenue' ? revenue : inventory;
  return <section aria-label="Báo cáo">
    <h2>Báo cáo</h2>
    <nav className="my-3 flex gap-2" aria-label="Loại báo cáo">
      <button aria-pressed={mode === 'revenue'} onClick={() => { setError(''); setTrace(undefined); setMode('revenue'); }}>Doanh thu</button>
      <button aria-pressed={mode === 'inventory'} onClick={() => { setError(''); setCursor(null); setMode('inventory'); }}>Nhập xuất tồn</button>
    </nav>
    <form key={mode} onSubmit={submit}>
      <div className="grid gap-x-3 sm:grid-cols-2">
        <label>Từ ngày<input name="from" type="date" defaultValue={period.from} required /></label>
        <label>Đến ngày<input name="to" type="date" defaultValue={period.to} required /></label>
        {mode === 'revenue' && <>
          <label>Phạm vi doanh thu<select name="branchId" defaultValue={period.branchId}>
            <option value="">Tổng hợp các chi nhánh được phân quyền</option>
            {branches.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select></label>
          <label>Nhóm theo<select name="groupBy" defaultValue={period.groupBy}>
            {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </>}
      </div>
      <button>Xem báo cáo</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {current.isPending && <p role="status">Đang tải báo cáo…</p>}
    {current.isError && <p role="alert">{current.error.message}</p>}
    {mode === 'revenue' && revenue.data && <>
      <p className="mt-3 font-semibold">Tổng doanh thu: {money(revenue.data.totalVnd)}</p>
      {revenue.data.buckets.length ? <div className="overflow-x-auto"><table className={tableClass}>
        <thead><tr><th>Ngày kinh doanh / Kỳ</th><th>Doanh thu</th><th>Số bill</th></tr></thead>
        <tbody>{revenue.data.buckets.map((row) => <tr key={[row.businessDate, row.month, row.hour].join('/')}>
          <td>{row.month ?? row.businessDate}{row.hour !== null ? ' · ' + String(row.hour).padStart(2, '0') + ':00' : ''}</td>
          <td>{money(row.revenueVnd)}</td><td>{row.billCount}</td>
        </tr>)}</tbody>
      </table></div> : <p>Không có bill trong kỳ đã chọn.</p>}
    </>}
    {mode === 'inventory' && inventory.data && <>
      <h3 className="mt-3 font-semibold">Nhập xuất tồn · {branch.name}</h3>
      {inventory.data.rows.length ? <div className="overflow-x-auto"><table className={tableClass}>
        <thead><tr><th>Mặt hàng</th><th>Đơn vị</th><th>Đầu kỳ</th><th>Nhập</th><th>Xuất</th><th>Điều chỉnh</th><th>Cuối kỳ</th><th>Đối soát</th></tr></thead>
        <tbody>{inventory.data.rows.map((row) => <tr key={row.inventoryItemId}>
          <td>{row.name}</td><td>{row.unit}</td><td>{row.openingQty}</td><td>{row.inQty}</td><td>{row.outQty}</td><td>{row.adjustmentQty}</td><td>{row.closingQty}</td><td><button className="secondary" aria-label={'Xem sổ kho ' + row.name} onClick={() => setTrace(row)}>Xem sổ kho</button></td>
        </tr>)}</tbody>
      </table></div> : <p>Chưa có mặt hàng trong kỳ đã chọn.</p>}
      <div className="my-3 flex gap-2">
        {cursor && <button className="secondary" onClick={() => setCursor(null)}>Trang đầu</button>}
        {inventory.data.page.nextCursor && <button className="secondary" onClick={() => setCursor(inventory.data?.page.nextCursor ?? null)}>Trang tiếp</button>}
      </div>
      {trace && <StockTrace key={trace.inventoryItemId} item={trace} period={period} branchId={branch.id}
        userId={session.userId} close={() => setTrace(undefined)} />}
      <h3 className="font-semibold">Món tặng trong kỳ</h3>
      {inventory.data.gifts.length ? <ul>{inventory.data.gifts.map((gift, index) =>
        <li key={gift.billId + '/' + index}>{gift.itemName} × {gift.quantity} · {giftStatus[gift.status]}</li>
      )}</ul> : <p>Không có món tặng trong kỳ đã chọn.</p>}
    </>}
  </section>;
}
