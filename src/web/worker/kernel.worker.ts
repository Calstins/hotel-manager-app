import './polyfills';
import { initSqlite, persistent, StorageLockedError } from '@main/db/driver';
import { GatewayCloud, GatewayError } from './gateway-cloud';
import { Kernel } from '@main/kernel';
import * as auth from '@main/services/auth';
import * as settings from '@main/services/settings';
import { AppError } from '@main/core/errors';

/**
 * The same Hotel Manager kernel as the desktop app, running in a browser worker on a local SQLite database.
 * Every change is saved on the device first (so nothing is ever lost or waits for the network), then pushed to the cloud straight away when online.
 */
const ctx: any = self;
const API_URL: string = (import.meta as any).env?.VITE_API_URL ?? '';
const POLL_MS = Math.max(2, Number((import.meta as any).env?.VITE_POLL_SECONDS ?? 3)) * 1000;
const READ_ONLY = /^(app\.|auth\.(session|ping)|branding\.|sync\.(mini|status|queue|review)$)/;

let kernel: Kernel; let online = true; let visible = true;
const state = (k: string) => kernel.store.getState(k);
const setState = (k: string, v: string | null) => kernel.store.setState(k, v);

const gw = new GatewayCloud({
  url: API_URL,
  getToken: () => { const t = kernel ? state('gw_token') : null; const exp = Number(kernel ? state('gw_exp') ?? 0 : 0); return t && (!exp || exp > Date.now()) ? t : null; },
  onAuthFailed: () => { setState('gw_token', null); setState('last_error', 'Your cloud sign-in expired. Sign out and sign in again while online to resume syncing (nothing is lost).'); },
  isOnline: () => online && (typeof navigator === 'undefined' || navigator.onLine !== false),
});

// ---------------------------------------------------------------- sync scheduling
let syncing = false; let again: 'push' | 'full' | null = null; let timer: any = null;
async function sync(kind: 'push' | 'full') {
  if (syncing) { again = kind === 'full' || again === 'full' ? 'full' : 'push'; return; }
  syncing = true;
  const before = kernel.engine.changeCount;
  try { await kernel.engine.run({ pushOnly: kind === 'push' }); } catch { /* status holds the error */ }
  finally {
    syncing = false;
    // other people's changes have just been saved on this device: tell the open screen to refresh itself
    if (kernel.engine.changeCount !== before) ctx.postMessage({ type: 'changed' });
    const a = again; again = null; if (a) void sync(a); }
}
const pending = () => kernel.db.get<{ n: number }>("SELECT COUNT(*) n FROM sync_queue WHERE status IN ('pending','failed')")!.n;
function syncSoon() { if (!gw.configured || !online || !state('gw_token')) return; clearTimeout(timer); timer = setTimeout(() => void sync('push'), 80); }
function saveToken(g: { token: string; exp: number; user: { username: string } }) { setState('gw_token', g.token); setState('gw_exp', String(g.exp)); setState('gw_user', g.user.username); setState('cloud_configured', '1'); setState('last_error', null); }

// ---------------------------------------------------------------- web-specific handlers
const sha256 = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(24))).map((b) => b.toString(16).padStart(2, '0')).join('');
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
const gwMessage = (e: unknown) => e instanceof GatewayError ? e.message : String((e as any)?.message ?? e);

async function withResume(r: any, uid?: string) {
  if (!r.ok || !r.data) return r;
  const id = uid ?? r.data.user?.id; const token = rand();
  setState('resume', JSON.stringify({ h: await sha256(token), uid: id }));
  return { ok: true, data: { ...r.data, resume: token } };
}

const web: Record<string, (...a: any[]) => Promise<any>> = {
  async 'auth.login'(input: any) {
    const username = String(input?.username ?? '').trim(); const password = String(input?.password ?? '');
    let r: any = await kernel.call('auth.login', input);
    if (!r.ok && r.error.code === 'BAD_CREDENTIALS' && online && gw.configured && username && password) {
      // maybe this account is new, or its password was changed on another device: ask the cloud, catch up, try again
      try { saveToken(await gw.login(username.toLowerCase(), password)); await kernel.engine.run(); const again = await kernel.call('auth.login', input); if (again.ok) r = again; } catch { /* keep the original message */ }
    } else if (r.ok && online && gw.configured && password) {
      // refresh the cloud pass in the background and catch up with other devices
      void gw.login(username.toLowerCase(), password).then((g) => { saveToken(g); return sync('full'); }).catch((e) => { if (e instanceof GatewayError && e.code === 'AUTH') { setState('gw_token', null); setState('last_error', e.message); } });
    }
    return withResume(r);
  },
  async 'auth.logout'() { setState('resume', null); return kernel.call('auth.logout'); },
  async 'auth.resume'(token: string, lastActive: number) {
    try {
      const st = JSON.parse(state('resume') ?? 'null');
      if (!st || !token || st.h !== (await sha256(String(token)))) return fail('SESSION', 'Please sign in.');
      const mins = Math.max(1, parseFloat(settings.getSetting(kernel.store, 'session_timeout_minutes') || '30'));
      if (Date.now() - Number(lastActive || 0) > mins * 60_000) { setState('resume', null); return fail('SESSION_TIMEOUT', 'You were signed out due to inactivity.'); }
      kernel.ctx = auth.buildCtx(kernel.store, st.uid); (kernel as any).lastActive = Date.now();
      return { ok: true, data: kernel.sessionInfo() };
    } catch { return fail('SESSION', 'Please sign in.'); }
  },
  /** A new browser joins an existing hotel: sign in to the cloud, then download everything. */
  async 'sync.connect'(input: any) {
    try {
      if (!auth.needsSetup(kernel.store)) throw new AppError('FORBIDDEN', 'This device is already set up.');
      const username = String(input?.username ?? '').trim().toLowerCase(); const password = String(input?.password ?? '');
      if (!username || !password) throw new AppError('VALIDATION', 'Enter your username and password.');
      if (!gw.configured) throw new AppError('CLOUD', 'The cloud address is not configured for this build.');
      if (!online) throw new AppError('CLOUD', 'You need an internet connection to connect this device the first time.');
      try { saveToken(await gw.login(username, password)); } catch (e) { throw new AppError('BAD_CREDENTIALS', gwMessage(e)); }
      let st: any; try { st = await kernel.engine.bootstrap(); } catch (e: any) { console.error('[connect]', e); throw new AppError('CLOUD', `Download failed: ${String(e?.message || e?.name || e)}`); }
      if (st.last_error && auth.needsSetup(kernel.store)) throw new AppError('CLOUD', `Download stopped: ${st.last_error}`);
      if (auth.needsSetup(kernel.store)) throw new AppError('EMPTY_CLOUD', st.last_error || 'No hotel data was found in the cloud yet. Set up the hotel in the Hotel Manager desktop app first.');
      return { ok: true, data: { status: st, branding: settings.branding(kernel.store) } };
    } catch (e) { return { ok: false, error: kernel.toError(e) }; }
  },
};

// ---------------------------------------------------------------- message loop
async function handle(channel: string, args: unknown[]) {
  const res: any = web[channel] ? await web[channel](...args) : await kernel.call(channel, ...args);
  if (res?.ok && !READ_ONLY.test(channel) && !channel.startsWith('sync.') && pending() > 0) syncSoon();
  return res;
}
ctx.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'online') { online = !!m.v; if (kernel) { if (!online) kernel.engine.online = false; else setTimeout(() => void sync('full'), 400); } return; }
  if (m.type === 'visible') { visible = !!m.v; if (visible && online && kernel) void sync('full'); return; }
  try { ctx.postMessage({ id: m.id, res: await handle(m.channel, m.args ?? []) }); }
  catch (err: any) { ctx.postMessage({ id: m.id, res: { ok: false, error: { code: 'INTERNAL', message: String(err?.message || err?.name || err || 'Unknown error') } } }); }
};

(async () => {
  try {
    await initSqlite({ allowMemory: true });
    kernel = new Kernel({ dataDir: '/', dbFile: '/hotel.db', cloud: gw, log: (...a) => console.warn(...a) });
    ctx.postMessage({ type: 'ready', persistent, api: !!API_URL });
    // keep other devices' changes flowing in, only while the app is on screen
    setInterval(() => { if (visible && online && state('gw_token')) void sync('full'); }, POLL_MS);
    setTimeout(() => { if (online && state('gw_token')) void sync('full'); }, 1500);
  } catch (e: any) {
    ctx.postMessage({ type: 'fatal', code: e instanceof StorageLockedError ? 'LOCKED' : 'INIT', message: String(e?.message ?? e) });
  }
})();
