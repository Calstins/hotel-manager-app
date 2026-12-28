/** Main-thread side of the web build: gives the unchanged desktop UI its `window.hotel.call(...)`, backed by the kernel worker plus browser versions of the few "native" actions. */
type Env = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } };
const SESSION_KEY = 'hm-resume'; const ACTIVE_KEY = 'hm-active';
const store = { get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* ignore */ } } };
const err = (code: string, message: string): Env => ({ ok: false, error: { code, message } });

let worker: Worker; let seq = 0; const waiting = new Map<number, (e: Env) => void>(); let resumed = false;
export interface WebInfo { persistent: boolean; api: boolean }

export function startWorker(): Promise<WebInfo> {
  worker = new Worker(new URL('./worker/kernel.worker.ts', import.meta.url), { type: 'module', name: 'hotel-kernel' });
  return new Promise((resolve, reject) => {
    worker.onerror = (e) => reject(new Error(e.message || 'The app engine could not start.'));
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.type === 'ready') { worker.onmessage = onReply; resolve({ persistent: !!m.persistent, api: !!m.api }); }
      else if (m.type === 'fatal') reject(Object.assign(new Error(m.message), { code: m.code }));
    };
  });
}
function onReply(e: MessageEvent) { const m = e.data; if (m?.type === 'changed') { window.dispatchEvent(new Event('data-synced')); return; } if (m?.id != null) { const r = waiting.get(m.id); waiting.delete(m.id); r?.(m.res); } }
const post = (channel: string, args: unknown[]) => new Promise<Env>((resolve) => { const id = ++seq; waiting.set(id, resolve); worker.postMessage({ id, channel, args }); });

// ---------------------------------------------------------------- browser versions of the desktop "native" actions
const isCalstins = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' && (x.hostname === 'calstins.com' || x.hostname.endsWith('.calstins.com')); } catch { return false; } };

function printHtml(html: string, paper: string, title?: string) {
  return new Promise<void>((resolve) => {
    const f = document.createElement('iframe'); f.setAttribute('aria-hidden', 'true'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    const css = paper === 'thermal80' ? '<style>@page{size:80mm auto;margin:0}html,body{width:80mm}</style>' : '<style>@page{size:A4;margin:10mm}</style>';
    f.srcdoc = /<head>/i.test(html) ? html.replace(/<head>/i, `<head>${css}`) : css + html;
    const done = () => { setTimeout(() => { f.remove(); resolve(); }, 1500); };
    f.onload = () => setTimeout(() => {
      const w = f.contentWindow; if (!w) return done();
      const prev = document.title; if (title) document.title = title;
      w.addEventListener('afterprint', () => { document.title = prev; done(); }, { once: true });
      try { w.focus(); w.print(); } catch { /* blocked */ }
      setTimeout(() => { document.title = prev; done(); }, 120_000);
    }, 300);
    document.body.appendChild(f);
  });
}

const native: Record<string, (...a: any[]) => Promise<Env>> = {
  async 'print.doc'(html: string, paper: string) { await printHtml(String(html), String(paper)); return { ok: true, data: { ok: true } }; },
  /** The browser's print box has "Save as PDF" (and page numbers); there is no separate save step to report. */
  async 'print.pdf'(html: string, title: string, paper: string) { await printHtml(String(html), String(paper), String(title)); return { ok: true, data: { ok: false, canceled: true } }; },
  async 'app.readClipboard'() { try { return { ok: true, data: String(await navigator.clipboard.readText()).slice(0, 4000) }; } catch { return err('UNSUPPORTED', 'Allow clipboard access in your browser, or paste with Ctrl+V.'); } },
  async 'app.openExternal'(u: string) { if (!isCalstins(String(u))) return err('FORBIDDEN', 'Link not allowed.'); window.open(String(u), '_blank', 'noopener,noreferrer'); return { ok: true, data: { ok: true } }; },
  async 'app.info'() { return { ok: true, data: { name: 'Hotel Manager', version: 'Web 1.0.0', dataDir: 'Saved privately in this browser and in the cloud', developer: 'Calstins Ltd' } }; },
  async 'app.setFullscreen'(on: boolean) { try { if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen(); else if (!on && document.fullscreenElement) await document.exitFullscreen(); } catch { /* not allowed */ } return { ok: true, data: { fullscreen: !!document.fullscreenElement } }; },
  async 'app.openDataDir'() { return err('UNSUPPORTED', 'Your data is kept inside the browser; there is no folder to open.'); },
  async 'backup.saveCopy'() { return err('UNSUPPORTED', 'Backups are not needed on the web version: your data is saved on this device and in the cloud.'); },
  async 'backup.pick'() { return err('UNSUPPORTED', 'Backups are not needed on the web version.'); },
};

export async function call(channel: string, ...args: unknown[]): Promise<Env> {
  if (typeof channel !== 'string' || channel.length > 80) return err('INVALID', 'Invalid channel');
  if (native[channel]) { try { return await native[channel](...args); } catch (e: any) { return err('INTERNAL', String(e?.message ?? e)); } }
  // after a page reload, pick the signed-in session back up (the person stays signed in until the inactivity timeout)
  if (!resumed) {
    resumed = true; const t = store.get(SESSION_KEY);
    if (t) { const r = await post('auth.resume', [t, Number(store.get(ACTIVE_KEY) ?? 0)]); if (!r.ok) store.set(SESSION_KEY, null); }
  }
  const res = await post(channel, args);
  if (channel !== 'app.bootstrap' && channel !== 'auth.ping' && !channel.startsWith('sync.mini') && res.ok) store.set(ACTIVE_KEY, String(Date.now()));
  if (res.ok && (channel === 'auth.login') && (res.data as any)?.resume) { store.set(SESSION_KEY, (res.data as any).resume); store.set(ACTIVE_KEY, String(Date.now())); delete (res.data as any).resume; }
  if (channel === 'auth.logout') store.set(SESSION_KEY, null);
  if (!res.ok && (res.error.code === 'SESSION' || res.error.code === 'SESSION_TIMEOUT')) store.set(SESSION_KEY, null);
  return res;
}

export function wireNetwork() {
  const online = () => worker.postMessage({ type: 'online', v: navigator.onLine });
  window.addEventListener('online', online); window.addEventListener('offline', online); online();
  document.addEventListener('visibilitychange', () => worker.postMessage({ type: 'visible', v: document.visibilityState === 'visible' }));
}
