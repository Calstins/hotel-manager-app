import { PasteButton } from '@/components/PasteButton';
import { useState } from 'react';
import { Hotel, LogIn, ShieldCheck, CloudDownload } from 'lucide-react';
import { api, errMsg } from '@/lib/api';
import { useAuth, useToast } from '@/lib/providers';
import { Button, Field, Input, Textarea } from '@/components/ui';

export function BrandMark({ size = 56 }: { size?: number }) {
  const { branding } = useAuth();
  return branding?.logo ? <img src={branding.logo} alt="" style={{ height: size, maxWidth: size * 3 }} className="object-contain" /> : <div style={{ height: size, width: size }} className="flex items-center justify-center rounded-xl bg-lagoon-700 text-white"><Hotel style={{ height: size * 0.5, width: size * 0.5 }} /></div>;
}
export const DevCredit = ({ className = '', text }: { className?: string; text?: string }) => { const { branding } = useAuth(); const url = branding?.developer.website ?? 'https://calstins.com'; return <a href={url} onClick={(e) => { e.preventDefault(); void api('app.openExternal', url).catch(() => undefined); }} title={url} className={`cursor-pointer text-xs text-ink-400 underline-offset-2 hover:underline ${className}`}>{text ?? branding?.developer.credit ?? 'Developed by Calstins Ltd'}</a>; };

export function LoginPage() {
  const auth = useAuth(); const toast = useToast(); const { branding, needsSetup } = auth;
  const web = !!(window as any).hotelWeb; // the browser version always joins an existing hotel with a normal account
  const [mode, setMode] = useState<'login' | 'setup' | 'connect'>(needsSetup ? (web ? 'connect' : 'setup') : 'login'); const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ username: '', password: '', full_name: '', hotel_name: '', confirm: '', conn: '' }); const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setBusy(true);
    try {
      if (mode === 'login') auth.setSession(await api('auth.login', { username: f.username, password: f.password }));
      else if (mode === 'setup') { if (f.password !== f.confirm) throw new Error('Passwords do not match.'); auth.setSession(await api('auth.setup', { full_name: f.full_name, username: f.username, password: f.password, hotel_name: f.hotel_name })); await auth.refresh(); }
      else if (web) { await api('sync.connect', { username: f.username, password: f.password }); toast.ok('Hotel data downloaded to this device.'); auth.setSession(await api('auth.login', { username: f.username, password: f.password })); await auth.refresh(); }
      else { await api('sync.connect', f.conn.trim() || undefined); toast.ok('Hotel data downloaded. Sign in with your existing account.'); await auth.refresh(); setMode('login'); }
    } catch (e) { toast.err(errMsg(e)); } finally { setBusy(false); }
  };
  const pwOk = mode !== 'setup' || (f.password.length >= 8 && f.password === f.confirm && f.hotel_name && f.full_name && f.username.length >= 3);
  return (<div className="flex min-h-full items-center justify-center bg-gradient-to-br from-lagoon-900 via-lagoon-800 to-ink-800 p-6">
    <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-2xl">
      <div className="mb-6 flex flex-col items-center text-center"><BrandMark size={64} /><h1 className="mt-3 text-xl font-semibold text-ink-900">{needsSetup && mode !== 'login' ? (web ? 'Welcome to Hotel Manager' : 'Welcome — set up your hotel') : branding?.hotel_name || 'Hotel Manager'}</h1>
        <p className="text-sm text-ink-500">{mode === 'setup' ? 'Create the owner account to get started.' : mode === 'connect' ? (web ? 'First time on this device: sign in with your Hotel Manager account (you need an internet connection once).' : 'Join an existing hotel from the cloud database.') : branding?.tagline || 'Sign in to continue'}</p></div>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {mode === 'setup' && <><Field label="Hotel name"><Input autoFocus value={f.hotel_name} onChange={set('hotel_name')} /></Field><Field label="Your full name"><Input value={f.full_name} onChange={set('full_name')} /></Field></>}
        {(mode !== 'connect' || web) && <><Field label="Username"><Input autoFocus={mode === 'login'} value={f.username} onChange={set('username')} autoComplete="username" /></Field>
          <Field label="Password" hint={mode === 'setup' ? 'At least 8 characters, with letters and numbers.' : undefined}><Input type="password" value={f.password} onChange={set('password')} autoComplete="current-password" /></Field></>}
        {mode === 'setup' && <Field label="Confirm password"><Input type="password" value={f.confirm} onChange={set('confirm')} /></Field>}
        {mode === 'connect' && !web && <Field label="Neon connection string" hint="Optional if this computer is already configured. Stored encrypted; never shown again."><><Textarea value={f.conn} onChange={set('conn')} placeholder="postgresql://user:password@host/db?sslmode=require" /><div className="mt-1"><PasteButton onText={(t) => setF((x: any) => ({ ...x, conn: t }))} /></div></></Field>}
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!pwOk}>{mode === 'login' ? <><LogIn className="h-4 w-4" />Sign in</> : mode === 'setup' ? <><ShieldCheck className="h-4 w-4" />Create owner account</> : <><CloudDownload className="h-4 w-4" />{web ? 'Connect and download data' : 'Download hotel data'}</>}</Button>
      </form>
      {needsSetup && !web && <div className="mt-4 text-center text-sm">{mode === 'setup' ? <button className="text-lagoon-700 underline" onClick={() => setMode('connect')}>This hotel already exists in the cloud — connect this computer</button> : <button className="text-lagoon-700 underline" onClick={() => setMode('setup')}>Set up a new hotel instead</button>}</div>}
      <div className="mt-6 border-t border-ink-100 pt-3 text-center"><DevCredit /></div>
    </div></div>);
}

export function ForcePasswordPage() {
  const auth = useAuth(); const toast = useToast(); const [cur, setCur] = useState(''); const [next, setNext] = useState(''); const [conf, setConf] = useState(''); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await api('auth.changePassword', { current: cur, next }); toast.ok('Password changed.'); await auth.refresh(); } catch (e) { toast.err(errMsg(e)); } finally { setBusy(false); } };
  return (<div className="flex min-h-full items-center justify-center bg-ink-100 p-6"><div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-xl"><h1 className="text-lg font-semibold">Choose a new password</h1><p className="mb-4 text-sm text-ink-500">Your account was created or reset by the owner. Set a private password to continue.</p>
    <div className="space-y-3"><Field label="Current (temporary) password"><Input type="password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field><Field label="New password" hint="At least 8 characters with letters and numbers."><Input type="password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
      <Field label="Confirm new password"><Input type="password" value={conf} onChange={(e) => setConf(e.target.value)} /></Field>
      <div className="flex justify-between"><Button variant="ghost" onClick={() => auth.logout()}>Sign out</Button><Button loading={busy} disabled={!cur || next.length < 8 || next !== conf} onClick={go}>Change password</Button></div></div></div></div>);
}
