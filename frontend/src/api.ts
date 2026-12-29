export type Role = 'staff' | 'cashier' | 'manager' | 'owner';

export interface Branch {
  id: string;
  code: string;
  name: string;
}

export interface Session {
  userId: string;
  displayName: string;
  role: Role;
  branches: Branch[];
  csrfToken: string;
  idleExpiresAt: string;
  mustChangePassword: boolean;
}

export interface Table {
  id: string;
  code: string;
  name: string;
  openBillIds: string[];
}

export interface Page<T> {
  items: T[];
  page: { nextCursor: string | null };
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, options: { method?: string; body?: unknown; csrf?: string; key?: string } = {}): Promise<T> {
  const headers = new Headers({ Accept: 'application/json, application/problem+json' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.csrf) headers.set('X-CSRF-Token', options.csrf);
  if (options.key) headers.set('Idempotency-Key', options.key);
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: options.method ?? 'GET', headers, credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_UNAVAILABLE', 'Không kết nối được tới Kiot POS');
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new ApiError(response.status, problem.code ?? 'REQUEST_FAILED', problem.title ?? 'Không thể xử lý yêu cầu');
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
