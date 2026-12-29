import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('M2 Chrome records a gift, closes a zero bill, adjusts it and issues a temporary password', async ({ page }) => {
  test.setTimeout(75_000);
  const creds = JSON.parse(await readFile(new URL('../../.local/test/demo-accounts.json', import.meta.url), 'utf8'));
  await page.goto('/');
  await page.getByLabel('Tên đăng nhập').fill('quanly.demo');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(`${creds['quanly.demo']}-m0-verified`);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByRole('button', { name: /^Bàn A1/ }).click();
  await page.getByRole('button', { name: 'Mở bill', exact: true }).click();
  await page.getByRole('combobox', { name: 'Món', exact: true }).selectOption({ label: 'Nước lon · 25.000 đ' });
  await page.getByRole('button', { name: 'Thêm món', exact: true }).click();
  await expect(page.getByText('Tổng: 25.000 đ')).toBeVisible();
  await page.getByRole('button', { name: 'Ghi nhận món tặng/lỗi' }).click();
  await page.getByRole('combobox', { name: 'Loại ghi nhận' }).selectOption('gift');
  await page.getByLabel('Lý do món', { exact: true }).fill('Tặng khách khi dùng thử');
  await page.getByRole('button', { name: 'Lưu ghi nhận món' }).click();
  await expect(page.getByText('Tổng: 0 đ', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Duyệt món tặng', exact: true }).click();
  await expect(page.getByText(/Tặng khách khi dùng thử/)).toBeVisible();
  await page.getByRole('button', { name: 'Duyệt tặng', exact: true }).click();
  await expect(page.getByText('Không có món tặng trong trạng thái này.')).toBeVisible();
  await page.getByRole('button', { name: 'Tại bàn', exact: true }).click();
  await page.getByRole('button', { name: /^Bàn A1/ }).click();
  const local = new Date(Date.now() + 7 * 3_600_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (minutes >= 91 && minutes < 420) {
    await page.getByRole('button', { name: 'Nhập bù bill này' }).click();
    await page.getByLabel('Giờ thực thu (giờ Việt Nam)').fill('2026-06-01T01:30');
    await page.getByLabel('Số tiền trên bill giấy (VND)').fill('0');
    await page.getByRole('button', { name: 'Xác nhận nhập bù' }).click();
  } else {
    await page.getByRole('button', { name: 'Chốt tiền mặt', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận chốt tiền mặt' }).click();
  }
  await expect(page.getByText('Đã thanh toán', {exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'Sửa hoặc hủy bill đã chốt' }).click();
  await page.getByRole('combobox', { name: 'Món bổ sung' }).selectOption({ label:'Nước lon' });
  await page.getByLabel('Lý do sửa hoặc hủy').fill('Bổ sung món đã phục vụ');
  await page.getByRole('button', { name: 'Lưu sửa bill' }).click();
  await expect(page.getByText('Tổng: 25.000 đ', {exact:true})).toBeVisible();
  await expect(page.getByText(/Sửa bill đã chốt · v/)).toBeVisible();

  await page.getByRole('link', { name: 'Quản trị tài khoản' }).click();
  await page.getByLabel('Tên đăng nhập mới').fill('m2.chrome.staff');
  await page.getByLabel('Tên hiển thị').fill('Nhân viên Chrome');
  await page.getByRole('button', { name: 'Tạo tài khoản', exact:true }).click();
  await expect(page.getByRole('region', {name:'Mật khẩu tạm vừa cấp'})).toBeVisible();
  await page.getByRole('button', {name:'Ẩn mật khẩu'}).click();
  await expect(page.getByRole('region', {name:'Mật khẩu tạm vừa cấp'})).toHaveCount(0);
  const account = page.getByRole('article', {name:'m2.chrome.staff'});
  await account.getByRole('button', {name:'Khóa tài khoản'}).click();
  await account.getByRole('button', {name:'Xác nhận khóa'}).click();
  await expect(account.getByText(/Đã khóa/)).toBeVisible();
});
