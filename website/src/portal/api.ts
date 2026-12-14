// Calls to the site's own /api. The session lives in an HttpOnly cookie the page can't read;
// requests are same-origin POSTs with JSON, which is what the server accepts.

export interface AccountInfo { name: string; email: string; employeeID: string; verified: boolean }

export interface Device { device: string; deviceName: string; createdAt: number; lastSeen: number }

export interface LicenseInfo {
  id: string;
  plan: 'monthly' | 'yearly';
  status: string;
  active: boolean;
  periodEnd: number;
  assignedEmail: string;
  assignee: { name: string; employeeID: string } | null;
  owned: boolean;
  hint: string;
  devices: Device[];
  /** Team purchase: people paid for and keys made. */
  team: { seats: number; used: number } | null;
  /** Team key: the purchase it belongs to. */
  teamID: string | null;
  /** Past the team's paid size: switched off until a key is removed or people are added. */
  overTeamSize: boolean;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export async function api<T>(path: string, body: Record<string, unknown> = {}): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'Couldn’t reach the server. Check your connection and try again.');
  }
  let data: unknown = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    const err = (data ?? {}) as { error?: string; message?: string };
    throw new ApiError(res.status, err.error ?? 'error', err.message ?? 'Something went wrong. Try again.');
  }
  return { status: res.status, data: data as T };
}

export const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Try again.');

/** The signed-in account, or null. */
export async function currentAccount(): Promise<AccountInfo | null> {
  try {
    return (await api<{ account: AccountInfo }>('auth/me')).data.account;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export const formatDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
