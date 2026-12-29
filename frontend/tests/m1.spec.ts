import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('M1b Chrome opens, previews, splits and backfills both types of bill', async ({ page }) => {
  test.setTimeout(60_000);
  const creds = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  await page.goto('/');
  await page.getByLabel('Tên đăng nhập').fill('quanly.demo');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(`${creds['quanly.demo']}-m0-verified`);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByRole('button', { name: /^Bàn A1/ }).click();
  await page.getByRole('button', { name: 'Mở bill', exact: true }).click();
  await page.getByRole('combobox', { name: 'Món', exact: true }).selectOption({ label: 'Nước lon · 25.000 đ' });
  await page.getByLabel('Số lượng', { exact: true }).fill('3');
  await page.getByRole('button', { name: 'Thêm món', exact: true }).click();
  await expect(page.getByText('Tổng: 75.000 đ')).toBeVisible();

  const pdfRequests: string[] = [];
  page.context().on('request', (request) => { if (request.url().includes('preview.pdf')) pdfRequests.push(request.url()); });
  await page.getByRole('button', { name: 'Bill tạm', exact: true }).click();
  await expect(page.getByText('Tạm tính: 75.000 đ')).toBeVisible();
  expect(pdfRequests).toHaveLength(0);
  const print = page.getByRole('link', { name: 'In', exact: true });
  await expect(print).toHaveAttribute('target', '_blank');
  const [pdfResponse] = await Promise.all([
    page.context().waitForEvent('response', (response) => response.url().includes('preview.pdf')),
    print.click(),
  ]);
  expect(pdfResponse.ok()).toBeTruthy();
  expect(pdfResponse.headers()['content-type']).toBe('application/pdf');
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();

  await page.getByRole('button', { name: 'Tách bill', exact: true }).click();
  const splitQuantity = page.getByLabel('Số lượng tách · Nước lon');
  await splitQuantity.fill('3');
  await expect(page.getByText('Bill gốc phải còn ít nhất một món.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận tách' })).toBeDisabled();
  await splitQuantity.fill('1');
  await expect(page.getByText('Bill mới: 25.000 đ · Bill gốc: 50.000 đ')).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận tách' }).click();
  await expect(page.getByRole('button', { name: /^Bàn A1.*2 bill mở/ })).toBeVisible();

  await page.getByRole('button', { name: 'Nhập bù bill này' }).click();
  await page.getByLabel('Giờ thực thu (giờ Việt Nam)').fill('2026-06-01T01:30');
  await page.getByLabel('Số tiền trên bill giấy (VND)').fill('50000');
  await page.getByRole('button', { name: 'Xác nhận nhập bù' }).click();
  await expect(page.getByRole('button', { name: /^Bàn A1.*1 bill mở/ })).toBeVisible();
  await expect(page.getByText(/Ngày kinh doanh 2026-05-31/)).toBeVisible();

  await page.getByRole('button', { name: /^Bàn A1.*1 bill mở/ }).click();
  await page.getByRole('button', { name: 'Nhập bù bill này' }).click();
  await page.getByLabel('Giờ thực thu (giờ Việt Nam)').fill('2026-06-01T01:30');
  await page.getByLabel('Số tiền trên bill giấy (VND)').fill('25000');
  await page.getByRole('button', { name: 'Xác nhận nhập bù' }).click();
  await expect(page.getByRole('button', { name: /^Bàn A1.*Trống/ })).toBeVisible();

  await page.getByRole('button', { name: 'Nhập bù bill mới' }).click();
  await page.getByLabel('Giờ thực thu (giờ Việt Nam)').fill('2026-06-01T01:30');
  await page.getByLabel(/^Số lượng · Nước lon/).fill('2');
  await page.getByLabel('Số tiền trên bill giấy (VND)').fill('49000');
  await page.getByRole('button', { name: 'Tạo và chốt bill nhập bù' }).click();
  await expect(page.getByRole('alert')).toHaveText('Số tiền xác nhận khác tổng bill, vui lòng đối chiếu');
  await page.getByLabel('Số tiền trên bill giấy (VND)').fill('50000');
  await page.getByRole('button', { name: 'Tạo và chốt bill nhập bù' }).click();
  await expect(page.getByRole('heading', { name: 'Tra cứu bill' })).toBeVisible();
  await expect(page.getByText(/Ngày kinh doanh 2026-05-31/)).toBeVisible();
});
