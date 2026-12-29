import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, request } from '../api';
import type { Branch, Page, Session } from '../api';
import { vietnamTime } from '../sales/types';

type Worker = { id: string; loginName: string; displayName: string };
type Shift = { id: string; businessDate: string; startsAt: string; endsAt: string; workers: Worker[] };
type Write = { path: string; key: string; body: object; notice: string };

function vietnamShiftTime(value: string) {
  const parts = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/.exec(value.trim());
  if (!parts) return undefined;
  const [, day, month, year, hour, minute] = parts;
  const local = year + '-' + month + '-' + day + 'T' + hour + ':' + minute;
  const wallClock = new Date(local + 'Z');
  if (!Number.isFinite(wallClock.valueOf()) || wallClock.toISOString().slice(0, 16) !== local) return undefined;
  return local + ':00+07:00';
}

export function ShiftDesk({ session }: { session: Session }) {
  const branches = useQuery({ queryKey: ['branches', session.userId], queryFn: () => request<Page<Branch>>('/branches?limit=100') });
  const [selected, setSelected] = useState('');
  const [locked, setLocked] = useState(false);
  const branch = branches.data?.items.find((entry) => entry.id === selected) ?? branches.data?.items[0];
  return <section className="panel" aria-label="Phân ca">
    <Link className="underline" to="/">Về màn hình bán hàng</Link>
    <h1 className="mt-3">Phân ca</h1>
    {branches.isPending && <p role="status">Đang tải chi nhánh…</p>}
    {branches.isError && <p role="alert">{branches.error.message}</p>}
    {branches.isSuccess && !branch && <p>Bạn chưa được cấp chi nhánh.</p>}
    {branch && <>
      <label>Chi nhánh phân ca<select disabled={locked} value={branch.id} onChange={(event) => setSelected(event.target.value)}>
        {branches.data?.items.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></label>
      <BranchShifts key={branch.id} session={session} branch={branch} lockBranch={setLocked} />
    </>}
  </section>;
}

function BranchShifts({ session, branch, lockBranch }: { session: Session; branch: Branch; lockBranch: (value: boolean) => void }) {
  const client = useQueryClient();
  const last = useRef<Write | null>(null);
  const sending = useRef(false);
  const [shiftCursor, setShiftCursor] = useState<string>();
  const [workerCursor, setWorkerCursor] = useState<string>();
  const [shiftId, setShiftId] = useState('');
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const base = '/branches/' + branch.id;
  const prefix = ['shifts', session.userId, branch.id];
  const shifts = useQuery({
    queryKey: [...prefix, 'schedule', shiftCursor],
    queryFn: () => request<Page<Shift>>(base + '/shifts' + (shiftCursor ? '?cursor=' + shiftCursor : '')),
  });
  const workers = useQuery({
    queryKey: [...prefix, 'workers', workerCursor],
    enabled: Boolean(shiftId),
    queryFn: () => request<Page<Worker>>(base + '/shift-workers' + (workerCursor ? '?cursor=' + workerCursor : '')),
  });
  const blocked = pending || uncertain;

  async function send(command: Write) {
    if (sending.current) return;
    sending.current = true;
    last.current = command;
    lockBranch(true);
    setPending(true);
    setError('');
    setNotice('');
    try {
      await request(command.path, { method: 'POST', csrf: session.csrfToken, key: command.key, body: command.body });
      last.current = null;
      setUncertain(false);
      setNotice(command.notice);
      await client.invalidateQueries({ queryKey: prefix });
    } catch (problem) {
      const definitive = problem instanceof ApiError && problem.status > 0 && problem.status < 500;
      if (definitive) last.current = null;
      setUncertain(!definitive);
      const message = problem instanceof Error ? problem.message : 'Không thể xử lý yêu cầu';
      setError(definitive ? message : message + '. Chưa rõ kết quả. Hãy gửi lại cùng yêu cầu.');
      if (problem instanceof ApiError && problem.status === 401) await client.invalidateQueries({ queryKey: ['session'] });
      if (problem instanceof ApiError && problem.status === 409) await client.invalidateQueries({ queryKey: prefix });
    } finally {
      sending.current = false;
      lockBranch(last.current !== null);
      setPending(false);
    }
  }

  function submit(path: string, body: object, notice: string) {
    if (!last.current) void send({ path, body, notice, key: crypto.randomUUID() });
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const startsAt = vietnamShiftTime(String(form.get('startsAt') ?? ''));
    const endsAt = vietnamShiftTime(String(form.get('endsAt') ?? ''));
    if (!startsAt || !endsAt) { setError('Nhập ngày giờ hợp lệ theo định dạng ngày/tháng/năm giờ:phút, ví dụ 27/12/2026 07:00.'); return; }
    if (Date.parse(startsAt) >= Date.parse(endsAt)) {
      setError('Giờ kết thúc phải sau giờ bắt đầu.');
      return;
    }
    submit(base + '/shifts', { startsAt, endsAt }, 'Đã tạo ca.');
  }
  function assign(id: string, userId: string, assigned: boolean) {
    if (!userId) return;
    submit(base + '/shifts/' + id + '/assignments', { userId, assigned }, assigned ? 'Đã gán vào ca.' : 'Đã bỏ gán khỏi ca.');
  }

  return <>
    <form onSubmit={create}>
      <h2>Tạo ca</h2>
      <div className="grid gap-x-4 sm:grid-cols-2">
        <label>Bắt đầu ca (giờ Việt Nam)<input name="startsAt" placeholder="dd/mm/yyyy hh:mm" maxLength={16} disabled={blocked} required /></label>
        <label>Kết thúc ca (giờ Việt Nam)<input name="endsAt" placeholder="dd/mm/yyyy hh:mm" maxLength={16} disabled={blocked} required /></label>
      </div>
      <button disabled={blocked}>Tạo ca</button>
    </form>
    {notice && <p role="status" className="mt-3">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {uncertain && <button disabled={pending} onClick={() => { if (last.current) void send(last.current); }}>Gửi lại thao tác phân ca</button>}
    <h2>Danh sách ca</h2>
    {shifts.isPending && <p role="status">Đang tải ca…</p>}
    {shifts.isError && <p role="alert">{shifts.error.message}</p>}
    {shifts.data?.items.length === 0 && <p>Chưa có ca ở chi nhánh này.</p>}
    {shifts.data?.items.map((shift) => {
      const remaining = workers.data?.items.filter((worker) => !shift.workers.some((entry) => entry.id === worker.id)) ?? [];
      return <article key={shift.id} className="panel" aria-label={'Ca ' + vietnamTime(shift.startsAt)}>
        <h3 className="font-semibold">{vietnamTime(shift.startsAt)} → {vietnamTime(shift.endsAt)}</h3>
        <p>Ngày kinh doanh {shift.businessDate}</p>
        {shift.workers.length === 0 ? <p>Chưa có người được gán.</p> : <ul>
          {shift.workers.map((worker) => <li key={worker.id} className="my-2">
            {worker.displayName} · {worker.loginName}{' '}
            <button className="secondary" disabled={blocked} aria-label={'Bỏ gán ' + worker.loginName} onClick={() => assign(shift.id, worker.id, false)}>Bỏ gán</button>
          </li>)}
        </ul>}
        {shiftId !== shift.id && <button className="secondary mt-2" disabled={blocked} onClick={() => { setWorkerCursor(undefined); setShiftId(shift.id); }}>Chọn người vào ca</button>}
        {shiftId === shift.id && <>
          {workers.isPending && <p role="status">Đang tải tài khoản…</p>}
          {workers.isError && <p role="alert">{workers.error.message}</p>}
          {workers.isSuccess && <form key={workerCursor ?? 'first'} onSubmit={(event) => {
            event.preventDefault();
            assign(shift.id, String(new FormData(event.currentTarget).get('worker') ?? ''), true);
          }}>
            <label>Nhân viên hoặc thu ngân<select name="worker" defaultValue="" disabled={blocked || !remaining.length} required>
              <option value="">Chọn tài khoản</option>
              {remaining.map((worker) => <option key={worker.id} value={worker.id}>{worker.displayName} · {worker.loginName}</option>)}
            </select></label>
            {!remaining.length && <p>Trang này không có tài khoản có thể gán thêm.</p>}
            <div className="flex flex-wrap gap-2">
              <button disabled={blocked || !remaining.length}>Gán vào ca</button>
              {workerCursor && <button type="button" className="secondary" disabled={blocked} onClick={() => setWorkerCursor(undefined)}>Tài khoản trang đầu</button>}
              {workers.data?.page.nextCursor && <button type="button" className="secondary" disabled={blocked} onClick={() => setWorkerCursor(workers.data?.page.nextCursor ?? undefined)}>Tài khoản trang sau</button>}
            </div>
          </form>}
        </>}
      </article>;
    })}
    <div className="mt-3 flex gap-2">
      {shiftCursor && <button className="secondary" disabled={blocked} onClick={() => { setShiftCursor(undefined); setShiftId(''); }}>Ca trang đầu</button>}
      {shifts.data?.page.nextCursor && <button className="secondary" disabled={blocked} onClick={() => { setShiftCursor(shifts.data?.page.nextCursor ?? undefined); setShiftId(''); }}>Ca trang sau</button>}
    </div>
  </>;
}
