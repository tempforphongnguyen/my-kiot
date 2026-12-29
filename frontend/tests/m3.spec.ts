import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('M3 Chrome counts and approves stock, rejects negative output, and reads reports', async ({ page }) => {
  const creds = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  async function login(name: string) {
    await page.getByLabel('Tên đăng nhập').fill(name);
    await page.getByLabel('Mật khẩu', { exact: true }).fill(creds[name] + '-m0-verified' + (name === 'thungan.demo' ? '-chrome' : ''));
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByRole('button', { name: 'Kho', exact: true }).click();
  }
  await page.goto('/');
  await login('thungan.demo');
  const can = page.getByRole('article', { name: 'Nước lon', exact: true });
  const current = await can.getByText(/Tồn ghi nhận/).innerText();
  const baseline = Number(current.match(/\d+/)?.[0]);
  expect(baseline).toBeGreaterThan(0);
  const stockForm = page.getByRole('form', { name: 'Ghi kho' });

  await can.getByRole('button', { name: 'Xuất kho' }).click();
  await stockForm.getByLabel('Số lượng (lon)').fill(String(baseline + 1));
  await stockForm.getByRole('button', { name: 'Lưu biến động' }).click();
  await expect(page.getByRole('alert')).toContainText('Không đủ tồn kho');
  await stockForm.getByRole('button', { name: 'Đóng biểu mẫu' }).click();

  await can.getByRole('button', { name: 'Kiểm kho' }).click();
  await stockForm.getByLabel('Số đếm thực tế (lon)').fill(String(baseline - 1));
  await stockForm.getByLabel(/Lý do/).fill('M3 Chrome đếm thiếu một lon');
  await stockForm.getByRole('button', { name: 'Lưu số đếm' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Đã lưu phiếu kiểm kho.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Duyệt chênh lệch' })).toHaveCount(0);

  await can.getByRole('button', { name: 'Nhập kho' }).click();
  await stockForm.getByLabel('Số lượng (lon)').fill('10');
  await stockForm.getByRole('button', { name: 'Lưu biến động' }).click();
  await expect(can).toContainText('Tồn ghi nhận: ' + (baseline + 10) + ' lon');
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await login('quanly.demo');
  await page.getByRole('button', { name: 'Duyệt chênh lệch' }).click();
  const line = page.getByRole('article', { name: 'Nước lon · Chờ duyệt' }).filter({ hasText: 'M3 Chrome đếm thiếu một lon' });
  await expect(line).toContainText('Nếu duyệt: ' + (baseline + 9) + ' lon');
  await line.getByRole('button', { name: 'Duyệt điều chỉnh' }).click();
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'Tồn kho', exact: true }).click();
  await expect(can).toContainText('Tồn ghi nhận: ' + (baseline + 9) + ' lon');
  await page.getByRole('button', { name: 'Báo cáo', exact: true }).click();
  await expect(page.getByText(/Tổng doanh thu/)).toBeVisible();
  await page.getByRole('button', { name: 'Nhập xuất tồn' }).click();
  await expect(page.getByRole('row', { name: /Nước lon/ }).getByRole('cell').nth(6)).toHaveText(String(baseline + 9));
});
