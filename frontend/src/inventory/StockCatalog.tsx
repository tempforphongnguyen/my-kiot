import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { request } from '../api';
import type { Page } from '../api';

type Item = { id: string; code: string; name: string; unit: string; allowsFraction: boolean; tracked: boolean };
type Submit = (path: string, body: object, message: string) => void;

export function StockCatalog({ base, queryKey, owner, blocked, submit }: {
  base: string; queryKey: string[]; owner: boolean; blocked: boolean; submit: Submit;
}) {
  const [cursor, setCursor] = useState<string>();
  const path = base + '/catalog';
  const rows = useQuery({ queryKey: [...queryKey, 'catalog', cursor], queryFn: () => request<Page<Item>>(path + (cursor ? '?cursor=' + cursor : '')) });

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    submit(path, { code: data.get('code'), name: data.get('name'), unit: data.get('unit'), allowsFraction: data.has('fraction') }, 'Đã tạo mặt hàng kho.');
  }

  return <div className="space-y-3">
    {owner && <form onSubmit={create} className="panel" aria-label="Tạo mặt hàng kho">
      <h3>Tạo mặt hàng kho</h3>
      <div className="grid gap-x-3 sm:grid-cols-3">
        <label>Mã mặt hàng<input name="code" maxLength={32} required disabled={blocked} /></label>
        <label>Tên mặt hàng mới<input name="name" maxLength={120} required disabled={blocked} /></label>
        <label>Đơn vị<input name="unit" maxLength={24} required disabled={blocked} /></label>
      </div>
      <label className="flex items-center gap-2"><input className="w-auto" name="fraction" type="checkbox" disabled={blocked} />Cho phép số lượng lẻ</label>
      <button disabled={blocked}>Tạo mặt hàng</button>
    </form>}
    {rows.isPending && <p role="status">Đang tải danh mục kho…</p>}
    {rows.isError && <p role="alert">{rows.error.message}</p>}
    {rows.data?.items.length === 0 && <p>Chưa có mặt hàng trong danh mục chung.</p>}
    {rows.data?.items.map((item) => <article key={item.id} aria-label={item.code} className="rounded border border-stone-200 p-3">
      <h3 className="font-semibold">{item.name} · {item.code}</h3>
      <p>{item.unit} · {item.allowsFraction ? 'Cho phép số lượng lẻ' : 'Số lượng nguyên'}</p>
      {owner && <form key={item.name} onSubmit={(event) => {
        event.preventDefault();
        submit(path + '/' + item.id, { name: new FormData(event.currentTarget).get('name') }, 'Đã lưu tên mặt hàng.');
      }}>
        <label>Tên mặt hàng<input name="name" defaultValue={item.name} maxLength={120} required disabled={blocked} /></label>
        <button type="submit" className="secondary" disabled={blocked}>Lưu tên</button>
      </form>}
      {item.tracked ? <p className="mt-2">Chi nhánh đang theo dõi</p> :
        <button className="mt-2" disabled={blocked} onClick={() => submit(path + '/' + item.id + '/tracking', {}, 'Đã theo dõi tại chi nhánh, tồn ban đầu 0.')}>Theo dõi tại chi nhánh</button>}
    </article>)}
    <div className="flex gap-2">
      {cursor && <button className="secondary" disabled={blocked} onClick={() => setCursor(undefined)}>Trang đầu danh mục</button>}
      {rows.data?.page.nextCursor && <button className="secondary" disabled={blocked} onClick={() => setCursor(rows.data?.page.nextCursor ?? undefined)}>Trang tiếp danh mục</button>}
    </div>
  </div>;
}
