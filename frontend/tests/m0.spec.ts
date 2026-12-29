import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('Chrome signs in, shows only permitted branches and signs out', async ({ page }) => {
  const credentials = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  await expect(page.getByText('Đã kết nối', { exact: true })).toBeVisible();
  await page.getByLabel('Tên đăng nhập').fill('nhanvien.demo');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(`${credentials['nhanvien.demo']}-m0-verified`);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByRole('heading', { name: 'Chi nhánh' })).toBeVisible();
  await expect(page.getByLabel('Chi nhánh đang xem').locator('option')).toHaveCount(1);
  await expect(page.getByText('Bàn A1', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Bàn A1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
});

test('Chrome on 127.0.0.1 can change the temporary password and view tables', async ({ page, baseURL }) => {
  const credentials = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  const temporary = `${credentials['thungan.demo']}-m0-verified`;
  const updated = `${temporary}-chrome`;
  const signIn = async (password: string) => {
    await page.getByLabel('Tên đăng nhập').fill('thungan.demo');
    await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
  };
  const loopback = new URL('/', baseURL);
  loopback.hostname = '127.0.0.1';
  await page.goto(loopback.href);
  await signIn(temporary);
  await expect(page.getByRole('heading', { name: 'Đổi mật khẩu lần đầu' })).toBeVisible();
  await page.getByLabel('Mật khẩu tạm', { exact: true }).fill(temporary);
  await page.getByLabel('Mật khẩu mới', { exact: true }).fill(updated);
  await page.getByLabel('Nhập lại mật khẩu mới', { exact: true }).fill(updated);
  await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  await signIn(updated);
  await expect(page.getByText('Bàn A1', { exact: true })).toBeVisible();
});
