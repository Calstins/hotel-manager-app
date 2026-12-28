import type { Cloud, PullRow, PushManyResult, PushRecord, PushResult, Row } from '@main/sync/cloud';
import type { SyncTable } from '@main/db/schema';

export class GatewayError extends Error { constructor(public code: 'AUTH' | 'NETWORK' | 'SERVER', message: string) { super(message); } }
export interface GatewayUser { id: string; username: string; role: string; full_name: string }

/**
 * Talks to the small Node gateway on Vercel (web/server). One POST per sync step, sent as text/plain so the browser needs no CORS pre-flight
 * (a pre-flight would double the number of Vercel calls). The Neon connection string never reaches the browser.
 */
export class GatewayCloud implements Cloud {
  pageSize = 1500;
  constructor(private cfg: { url: string; getToken: () => string | null; onAuthFailed: () => void; isOnline: () => boolean }) {}

  get configured() { return !!this.cfg.url; }
  async call<T = any>(body: Record<string, unknown>, auth = true): Promise<T> {
    if (!this.cfg.url) throw new GatewayError('SERVER', 'The cloud address is not configured for this build (VITE_API_URL).');
    if (!this.cfg.isOnline()) throw new GatewayError('NETWORK', 'Network unreachable');
    const token = auth ? this.cfg.getToken() : null;
    if (auth && !token) throw new GatewayError('AUTH', 'Sign in while online once to start syncing this device.');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 30_000);
    let res: Response;
    try { res = await fetch(`${this.cfg.url.replace(/\/$/, '')}/api/sync`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ ...body, t: token ?? undefined }), signal: ctl.signal, cache: 'no-store' }); }
    catch (e: any) { throw new GatewayError('NETWORK', `Network unreachable (${e?.name === 'AbortError' ? 'timeout' : String(e?.message ?? e)})`); }
    finally { clearTimeout(timer); }
    let json: any = null; try { json = await res.json(); } catch { /* not json */ }
    if (res.status === 401) { if (auth) this.cfg.onAuthFailed(); throw new GatewayError('AUTH', json?.error ?? 'Your cloud sign-in expired. Sign in again while online to keep syncing.'); }
    if (!res.ok || json?.ok === false) throw new GatewayError(res.status >= 500 ? 'SERVER' : 'SERVER', json?.error ?? `Cloud error ${res.status}`);
    return json as T;
  }

  async ping() {
    if (!this.cfg.isOnline()) throw new GatewayError('NETWORK', 'Network unreachable');
    if (!this.cfg.getToken()) throw new GatewayError('AUTH', 'Sign in while online once to start syncing this device.');
  }
  async push(rec: PushRecord): Promise<PushResult> { const r = (await this.pushMany([rec]))[0]; if (r.status === 'error') throw new Error(r.message); return r; }
  async pushMany(recs: PushRecord[]): Promise<PushManyResult[]> { return (await this.call<{ results: PushManyResult[] }>({ a: 'push', records: recs })).results; }
  async pull(since: string, limit: number): Promise<PullRow[]> { return (await this.call<{ rows: PullRow[] }>({ a: 'pull', since, limit })).rows; }
  async fetch(table: SyncTable, id: string): Promise<Row | null> { return (await this.call<{ row: Row | null }>({ a: 'fetch', table, id })).row; }
  async login(username: string, password: string): Promise<{ token: string; user: GatewayUser; exp: number }> { return this.call({ a: 'login', username, password }, false); }
}
