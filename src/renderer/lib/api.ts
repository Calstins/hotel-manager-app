export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}
declare global { interface Window { hotel: { call: (channel: string, ...args: unknown[]) => Promise<any> } } }

export async function api<T = any>(channel: string, ...args: unknown[]): Promise<T> {
  if (!window.hotel) throw new ApiError('NO_BRIDGE', 'The desktop bridge is unavailable. Please run the app through Electron.');
  const res = await window.hotel.call(channel, ...args);
  if (!res?.ok) {
    const e = res?.error ?? { code: 'INTERNAL', message: 'Unknown error' };
    if (e.code === 'SESSION' || e.code === 'SESSION_TIMEOUT') window.dispatchEvent(new CustomEvent('session-expired', { detail: e }));
    throw new ApiError(e.code, e.message, e.details);
  }
  return res.data as T;
}
export const errMsg = (e: unknown) => { const m = e instanceof Error ? e.message : String(e); return m.trim() || (e as any)?.code || (e as any)?.name || 'Something went wrong. Press F12 and check the Console for details.'; };
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);
