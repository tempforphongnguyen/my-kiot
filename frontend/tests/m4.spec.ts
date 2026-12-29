import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('M4 Chrome narrow receipt and retry after a committed cash backfill loses its response', async ({ page, context }) => {
  const creds = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Tên đăng nhập').fill('thungan.demo');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(creds['thungan.demo'] + '-m0-verified-chrome');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByRole('button', { name: /^Bàn A1.*Trống/ }).click();
  await page.getByRole('button', { name: 'Mở bill', exact: true }).click();
  await page.getByRole('combobox', { name: 'Món', exact: true }).selectOption({ label: 'Cà phê sữa · 40.000 đ' });
  await page.getByRole('button', { name: 'Thêm món', exact: true }).click();
  await expect(page.getByText('Tổng: 40.000 đ', { exact: true })).toBeVisible();

  let pdfRequests = 0;
  context.on('request', (request) => { if (request.url().includes('preview.pdf')) pdfRequests++; });
  await page.getByRole('button', { name: 'Bill tạm', exact: true }).click();
  await expect(page.getByText('Tạm tính: 40.000 đ', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'In', exact: true })).toBeVisible();
  expect(pdfRequests).toBe(0);
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();

  await context.setOffline(true);
  await expect(page.getByText(/Mất kết nối/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('Đã kết nối', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Nhập bù bill này' }).click();
  await page.getByLabel('Giờ thực thu (giờ Việt Nam)').fill('2026-06-01T01:30');
  await page.getByLabel('Số tiền trên bill giấy (VND)').fill('40000');

  const writes: { key: string | undefined; status: number; paymentId: string }[] = [];
  await page.route('**/cash-payment', async (route) => {
    const result = await route.fetch();
    const body = await result.json();
    writes.push({ key: route.request().headers()['idempotency-key'], status: result.status(), paymentId: body.payment?.id });
    if (writes.length === 1) await route.abort('connectionreset');
    else await route.fulfill({ response: result });
  });

  await page.getByRole('button', { name: 'Xác nhận nhập bù' }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa rõ kết quả');
  expect(writes).toHaveLength(1);
  expect(writes[0].status).toBe(201);
  await page.getByRole('button', { name: 'Kiểm tra và thử lại yêu cầu trước' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Bàn A1.*Trống/ })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0].key).toBeTruthy();
  expect(writes[0].paymentId).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
});
