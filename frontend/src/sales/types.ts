export interface MenuItem { id: string; code: string; name: string; priceVnd: string }

export interface BillItem {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceVnd: string;
  lineTotalVnd: string;
  isGift: boolean;
}

export interface Bill {
  id: string;
  billNo: string;
  branchId: string;
  tableId: string | null;
  parentBillId: string | null;
  status: 'open' | 'paid' | 'cancelled';
  version: number;
  guestArrivedAt: string | null;
  openedAt: string;
  closedAt: string | null;
  businessDate: string | null;
  effectiveTotalVnd: string;
  items: BillItem[];
}

export interface BillPreview { billId: string; billNo: string; version: number; items: BillItem[]; totalVnd: string }
export interface SplitResult { originalBill: Bill; newBill: Bill }
export interface CashResult { bill: Bill; payment: { id: string; mode: string; amountVnd: string; receivedAt: string; recordedAt: string } }

export const money = (amount: string | bigint) => `${BigInt(amount).toLocaleString('vi-VN')} đ`;
export const vietnamTime = (value: string) => new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(value));
export const dateInput = (value: string) => value ? `${value.length === 16 ? `${value}:00` : value}+07:00` : undefined;
