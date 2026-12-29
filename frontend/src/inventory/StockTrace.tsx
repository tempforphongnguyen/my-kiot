import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api';
import type { Page } from '../api';
import { vietnamTime } from '../sales/types';

type Movement = { id: string; kind: 'opening' | 'in' | 'out' | 'adjustment'; delta: string; recordedAt: string; recordedByName: string; reason: string | null; stockCountId: string | null; countLineId: string | null };
type Count = { id: string; name: string; unit: string; bookQty: string; countedQty: string; variance: string; reason: string | null; status: 'matched' | 'pending' | 'approved' | 'rejected'; countedByName: string; countedAt: string; decidedByName: string | null; decidedAt: string | null; decisionReason: string | null };
const movementNames = { opening:'Mở sổ', in:'Nhập', out:'Xuất', adjustment:'Điều chỉnh' };
const statuses = { matched:'Khớp tồn', pending:'Chờ duyệt', approved:'Đã duyệt', rejected:'Đã từ chối' };

export function StockTrace({ branchId, item, period, userId, close }: {
  branchId: string; item: {inventoryItemId: string; name: string; unit: string}; period: {from: string; to: string}; userId: string; close: () => void;
}) {
  const [cursor, setCursor] = useState<string>();
  const [count, setCount] = useState<{ id: string; line: string }>();
  const [countCursor, setCountCursor] = useState<string>();
  const base = '/branches/' + branchId;
  const ledger = useQuery({
    queryKey: ['reports', userId, branchId, 'ledger', item.inventoryItemId, period.from, period.to, cursor],
    queryFn: () => request<Page<Movement>>(base + '/reports/inventory/' + item.inventoryItemId + '/movements?' + new URLSearchParams({
      from: period.from, to: period.to, ...(cursor ? {cursor} : {}),
    })),
  });
  const details = useQuery({
    queryKey: ['reports', userId, branchId, 'count', count?.id, countCursor],
    enabled: Boolean(count),
    queryFn: () => request<Page<Count>>(base + '/inventory/counts?' + new URLSearchParams({
      stockCountId: count?.id ?? '', ...(countCursor ? {cursor:countCursor} : {}),
    })),
  });
  return <section className="panel" aria-label={'Sổ kho · ' + item.name}>
    <h3 className="font-semibold">Sổ kho · {item.name}</h3>
    <p>Kỳ {period.from} – {period.to}</p>
    <button className="secondary my-2" onClick={close}>Đóng sổ kho</button>
    {ledger.isPending && <p role="status">Đang tải biến động…</p>}
    {ledger.isError && <p role="alert">{ledger.error.message}</p>}
    {ledger.data?.items.length === 0 && <p>Không có biến động trong kỳ.</p>}
    {ledger.data?.items.map((row) => <article key={row.id} className="border-t border-stone-200 py-2">
      <h4>{movementNames[row.kind]} · {row.delta} {item.unit}</h4>
      <p>{vietnamTime(row.recordedAt)} · {row.recordedByName}</p>
      {row.reason && <p>Lý do: {row.reason}</p>}
      {row.stockCountId && row.countLineId && <button className="secondary mt-1" onClick={() => {
        if (row.stockCountId && row.countLineId) { setCount({id:row.stockCountId,line:row.countLineId}); setCountCursor(undefined); }
      }}>Mở phiếu kiểm kho</button>}
    </article>)}
    <div className="my-2 flex gap-2">
      {cursor && <button className="secondary" onClick={() => {setCursor(undefined);setCount(undefined);}}>Trang đầu sổ kho</button>}
      {ledger.data?.page.nextCursor && <button className="secondary" onClick={() => {setCursor(ledger.data?.page.nextCursor ?? undefined);setCount(undefined);}}>Trang tiếp sổ kho</button>}
    </div>
    {count && <section className="rounded border border-stone-200 p-3" aria-label="Phiếu kiểm kho nguồn">
      <h4>Phiếu kiểm kho nguồn</h4>
      <button className="secondary my-2" onClick={() => setCount(undefined)}>Đóng phiếu nguồn</button>
      {details.isPending && <p role="status">Đang tải phiếu…</p>}
      {details.isError && <p role="alert">{details.error.message}</p>}
      {details.data?.items.map((row) => <article className="border-t border-stone-200 py-2" key={row.id}>
        <h5>{row.name} · {statuses[row.status]}{row.id === count.line ? ' · Dòng tạo biến động' : ''}</h5>
        <p>Tồn khi đếm {row.bookQty} · Số đếm {row.countedQty} · Chênh lệch {row.variance} {row.unit}</p>
        {row.reason && <p>Lý do kiểm: {row.reason}</p>}
        <p>{row.countedByName} đếm lúc {vietnamTime(row.countedAt)}</p>
        {row.decidedAt && <p>{row.decidedByName} quyết định lúc {vietnamTime(row.decidedAt)}{row.decisionReason ? ' · ' + row.decisionReason : ''}</p>}
      </article>)}
      {countCursor && <button className="secondary" onClick={() => setCountCursor(undefined)}>Trang đầu phiếu</button>}
      {details.data?.page.nextCursor && <button className="secondary" onClick={() => setCountCursor(details.data?.page.nextCursor ?? undefined)}>Trang tiếp phiếu</button>}
    </section>}
  </section>;
}
