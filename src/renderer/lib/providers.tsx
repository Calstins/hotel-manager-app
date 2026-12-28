import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, Printer, FileDown, ShieldCheck } from 'lucide-react';
import { api, ApiError, errMsg } from './api';
import { Button, Field, Input, Modal, Textarea, cn } from '@/components/ui';

// ---------------- toasts ----------------
type Toast = { id: number; kind: 'ok' | 'err'; text: string };
const ToastCtx = createContext<{ ok: (t: string) => void; err: (t: string) => void }>({ ok: () => {}, err: () => {} });
export const useToast = () => useContext(ToastCtx);

// ---------------- auth ----------------
export interface Branding { app_name: string; hotel_name: string; tagline: string; logo: string; address: string; phone: string; email: string; developer: { name: string; credit: string; website: string } }
export interface SessionInfo { user: { id: string; username: string; full_name: string; role: string; avatar?: string | null; must_change_password: boolean }; perms: string[]; nav: { key: string; label: string; path: string; perm: string }[]; timeout_minutes: number }
interface AuthState { ready: boolean; needsSetup: boolean; branding: Branding | null; session: SessionInfo | null; can: (perm: string) => boolean; setSession: (s: SessionInfo | null) => void; refresh: () => Promise<void>; logout: () => Promise<void>; refreshBranding: () => Promise<void> }
const AuthCtx = createContext<AuthState>(null as any);
export const useAuth = () => useContext(AuthCtx);

// ---------------- dialogs ----------------
interface DocPayload { title: string; html: string; paper: string; ref?: { ch: string; args: unknown[] } }
interface Dialogs {
  confirm: (o: { title: string; message: React.ReactNode; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  prompt: (o: { title: string; label: string; message?: string; multiline?: boolean; secret?: boolean; minLength?: number; placeholder?: string; confirmLabel?: string }) => Promise<string | null>;
  authorize: (o?: { title?: string; message?: string }) => Promise<{ username: string; password: string; reason: string } | null>;
  showDoc: (d: DocPayload) => void;
}
const DialogCtx = createContext<Dialogs>(null as any);
export const useDialogs = () => useContext(DialogCtx);

export function Providers({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: 'ok' | 'err', text: string) => { const id = Date.now() + Math.random(); setToasts((t) => [...t, { id, kind, text }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 7000 : 3500); }, []);
  const toast = useMemo(() => ({ ok: (t: string) => push('ok', t), err: (t: string) => push('err', t) }), [push]);

  const [ready, setReady] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [branding, setBranding] = useState<Branding | null>(null);
  const [session, setSessionState] = useState<SessionInfo | null>(null);
  const lastActivity = useRef(Date.now());

  const refresh = useCallback(async () => {
    try { const b = await api('app.bootstrap'); setNeedsSetup(b.needs_setup); setBranding(b.branding); setSessionState(b.session); }
    catch (e) { toast.err(errMsg(e)); } finally { setReady(true); }
  }, [toast]);
  const refreshBranding = useCallback(async () => { try { setBranding(await api('branding.get')); } catch { /* ignore */ } }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const h = (e: Event) => { setSessionState(null); toast.err((e as CustomEvent).detail?.message ?? 'Please sign in again.'); };
    window.addEventListener('session-expired', h); return () => window.removeEventListener('session-expired', h);
  }, [toast]);
  // idle timeout (the main process enforces it too; this makes the screen lock immediately)
  useEffect(() => {
    if (!session) return;
    const bump = () => { lastActivity.current = Date.now(); };
    for (const ev of ['mousemove', 'keydown', 'click', 'wheel', 'pointerdown', 'touchstart']) window.addEventListener(ev, bump, { passive: true });
    const t = setInterval(() => {
      if (Date.now() - lastActivity.current > session.timeout_minutes * 60_000) { void api('auth.logout').catch(() => {}); setSessionState(null); toast.err('You were signed out due to inactivity.'); }
    }, 15_000);
    lastActivity.current = Date.now();
    return () => { for (const ev of ['mousemove', 'keydown', 'click', 'wheel', 'pointerdown', 'touchstart']) window.removeEventListener(ev, bump); clearInterval(t); };
  }, [session, toast]);

  const logout = useCallback(async () => { try { await api('auth.logout'); } catch { /* ignore */ } setSessionState(null); }, []);
  const can = useCallback((p: string) => !!session?.perms.includes(p), [session]);
  const auth: AuthState = useMemo(() => ({ ready, needsSetup, branding, session, can, setSession: setSessionState, refresh, logout, refreshBranding }), [ready, needsSetup, branding, session, can, refresh, logout, refreshBranding]);

  // ---- dialog state ----
  const [conf, setConf] = useState<any>(null); const [prm, setPrm] = useState<any>(null); const [aut, setAut] = useState<any>(null); const [doc, setDoc] = useState<DocPayload | null>(null);
  const dialogs: Dialogs = useMemo(() => ({
    confirm: (o) => new Promise((res) => setConf({ ...o, res })),
    prompt: (o) => new Promise((res) => setPrm({ ...o, res })),
    authorize: (o) => new Promise((res) => setAut({ ...o, res })),
    showDoc: (d) => setDoc(d),
  }), []);

  return (
    <ToastCtx.Provider value={toast}><AuthCtx.Provider value={auth}><DialogCtx.Provider value={dialogs}>
      {children}
      <div className="no-print pointer-events-none fixed bottom-4 right-4 z-[100] flex w-96 max-w-[92vw] flex-col gap-2">
        {toasts.map((t) => (<div key={t.id} className={cn('pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm shadow-lg', t.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900')}>
          {t.kind === 'ok' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}<span>{t.text}</span></div>))}
      </div>
      {conf && <Modal open onClose={() => { conf.res(false); setConf(null); }} title={conf.title} width="max-w-md" footer={<><Button variant="secondary" onClick={() => { conf.res(false); setConf(null); }}>Cancel</Button><Button variant={conf.danger ? 'danger' : 'primary'} onClick={() => { conf.res(true); setConf(null); }}>{conf.confirmLabel ?? 'Confirm'}</Button></>}><div className="text-sm text-ink-700">{conf.message}</div></Modal>}
      {prm && <PromptDialog p={prm} close={() => setPrm(null)} />}
      {aut && <AuthorizeDialog p={aut} close={() => setAut(null)} />}
      {doc && <DocViewer doc={doc} close={() => setDoc(null)} />}
    </DialogCtx.Provider></AuthCtx.Provider></ToastCtx.Provider>
  );
}

function PromptDialog({ p, close }: { p: any; close: () => void }) {
  const [v, setV] = useState(''); const min = p.minLength ?? 1; const done = (r: string | null) => { p.res(r); close(); };
  return (<Modal open onClose={() => done(null)} title={p.title} width="max-w-md" footer={<><Button variant="secondary" onClick={() => done(null)}>Cancel</Button><Button disabled={v.trim().length < min} onClick={() => done(v.trim())}>{p.confirmLabel ?? 'Continue'}</Button></>}>
    {p.message && <p className="mb-3 text-sm text-ink-600">{p.message}</p>}
    <Field label={p.label}>{p.multiline ? <Textarea autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder={p.placeholder} /> : <Input autoFocus type={p.secret ? "password" : "text"} value={v} onChange={(e) => setV(e.target.value)} placeholder={p.placeholder} onKeyDown={(e) => e.key === 'Enter' && v.trim().length >= min && done(v.trim())} />}</Field>
  </Modal>);
}

function AuthorizeDialog({ p, close }: { p: any; close: () => void }) {
  const [u, setU] = useState(''); const [pw, setPw] = useState(''); const [why, setWhy] = useState(''); const done = (r: any) => { p.res(r); close(); };
  const ok = !!u && !!pw && why.trim().length >= 3; const go = () => ok && done({ username: u.trim(), password: pw, reason: why.trim() });
  return (<Modal open onClose={() => done(null)} title={p.title ?? 'Owner or manager approval required'} description={p.message ?? 'The owner or a manager must approve this action. They type their own username and password and the reason; all three are recorded.'} width="max-w-md"
    footer={<><Button variant="secondary" onClick={() => done(null)}>Cancel</Button><Button disabled={!ok} onClick={go}><ShieldCheck className="h-4 w-4" />Approve</Button></>}>
    <div className="space-y-3"><Field label="Approver username (owner or manager)"><Input autoFocus value={u} onChange={(e) => setU(e.target.value)} autoComplete="off" /></Field>
      <Field label="Approver password"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" /></Field>
      <Field label="Reason for approving *"><Textarea value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Regular guest, 10% goodwill discount" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }} /></Field></div>
  </Modal>);
}

function DocViewer({ doc: first, close }: { doc: DocPayload; close: () => void }) {
  const toast = useToast(); const [busy, setBusy] = useState(false); const [doc, setDoc] = useState<DocPayload>(first);
  /** Receipts, invoices, reservations and tickets can be shown on A4 or on an 80 mm roll. Reports are A4 only (no ref). */
  const switchable = !!doc.ref;
  const pick = async (paper: 'a4' | 'thermal80') => {
    if (!doc.ref || paper === doc.paper) return; setBusy(true);
    try { const d: any = await api(doc.ref.ch, ...doc.ref.args, paper); setDoc(d); } catch (e) { toast.err(errMsg(e)); } finally { setBusy(false); }
  };
  const run = async (ch: 'print.doc' | 'print.pdf') => {
    setBusy(true);
    try {
      const r: any = await api(ch, doc.html, ch === 'print.pdf' ? doc.title : doc.paper, doc.paper);
      if (ch === 'print.pdf' && r?.ok) toast.ok('PDF saved.');
      if (ch === 'print.doc' && r && r.ok === false && r.reason && r.reason !== 'cancelled' && r.reason !== 'Print job canceled') toast.err(`Printing failed: ${r.reason}`);
    } catch (e) { toast.err(errMsg(e)); } finally { setBusy(false); }
  };
  const seg = (k: 'a4' | 'thermal80', label: string) => <button type="button" disabled={busy} onClick={() => pick(k)} className={`px-3 py-1.5 text-sm ${doc.paper === k ? 'bg-lagoon-600 text-white' : 'bg-white text-ink-700 hover:bg-ink-50'}`}>{label}</button>;
  return (<Modal open onClose={close} title={doc.title} width={doc.paper === 'a4' ? 'max-w-4xl' : 'max-w-md'} footer={<>{switchable && <div role="group" aria-label="Paper size" className="mr-auto inline-flex overflow-hidden rounded-lg border border-ink-200">{seg('a4', 'A4 page')}{seg('thermal80', '80 mm receipt')}</div>}<Button variant="secondary" onClick={close}>Close</Button><Button variant="secondary" loading={busy} onClick={() => run('print.pdf')}><FileDown className="h-4 w-4" />Save PDF</Button><Button loading={busy} onClick={() => run('print.doc')}><Printer className="h-4 w-4" />Print</Button></>}>
    <iframe title={doc.title} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={doc.html} className="h-[62vh] w-full rounded border border-ink-200 bg-white" />
  </Modal>);
}

/** Wrap an async action: busy flag + error toast + optional success toast. */
export function useAction() {
  const toast = useToast(); const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (success) toast.ok(success); return r; }
    catch (e) { toast.err(errMsg(e)); return undefined; } finally { setBusy(false); }
  }, [toast]);
  return { run, busy };
}

/** Runs fn without an override first; if the server asks for owner authorisation, prompts for the owner's credentials and retries. */
export function useAuthorized() {
  const { authorize } = useDialogs();
  return useCallback(async <T,>(fn: (override?: { username: string; password: string; reason?: string }) => Promise<T>, o?: { title?: string; message?: string }): Promise<T | undefined> => {
    try { return await fn(undefined); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'AUTH_REQUIRED') { const creds = await authorize(o); if (!creds) return undefined; return fn(creds); }
      throw e;
    }
  }, [authorize]);
}
