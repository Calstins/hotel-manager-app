import { PasteButton } from '@/components/PasteButton';
import { useEffect, useRef, useState } from 'react';
import { Upload, Trash2, Save, DatabaseBackup, RefreshCw, Cloud, FolderOpen, Download, RotateCcw, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dt } from '@/lib/format';
import { useAction, useAuth, useAuthorized, useDialogs, useToast } from '@/lib/providers';
import { Badge, Button, Card, CardHeader, DataTable, Empty, ErrorBox, Field, Input, PageHeader, Select, Spinner, Tabs, Textarea } from '@/components/ui';
import { Activity } from './Staff';
import { SyncConflicts } from '@/components/SyncConflicts';
import { DevCredit } from './Login';

export function SettingsPage() {
  const { can } = useAuth(); const [tab, setTab] = useState(can('settings.manage') ? 'hotel' : can('backup.manage') && !(window as any).hotelWeb ? 'backup' : 'sync');
  const tabs = [...(can('settings.manage') ? [{ id: 'hotel', label: 'Hotel profile' }, { id: 'ops', label: 'Operations & printing' }] : []), ...(can('backup.manage') && !(window as any).hotelWeb ? [{ id: 'backup', label: 'Backup & restore' }] : []), ...(can('sync.view') ? [{ id: 'sync', label: 'Cloud sync' }] : []), ...(can('audit.view') ? [{ id: 'audit', label: 'Audit log' }] : []), { id: 'about', label: 'About' }];
  return (<div><PageHeader title="Settings" sub="Hotel details appear on invoices, receipts, reports and the sign-in screen" /><Tabs value={tab} onChange={setTab} tabs={tabs} />
    <div className="mt-4">{tab === 'hotel' && <HotelProfile />}{tab === 'ops' && <Operations />}{tab === 'backup' && <Backup />}{tab === 'sync' && <SyncPanel />}{tab === 'audit' && <Activity />}{tab === 'about' && <About />}</div></div>);
}

function useSettings() { const q = useQuery(() => api('settings.get'), []); const [f, setF] = useState<Record<string, string> | null>(null); useEffect(() => { if (q.data) setF(q.data); }, [q.data]); return { q, f, setF }; }

function HotelProfile() {
  const { q, f, setF } = useSettings(); const { run, busy } = useAction(); const auth = useAuth(); const toast = useToast(); const file = useRef<HTMLInputElement>(null);
  if (!f) return q.error ? <ErrorBox message={q.error} /> : <Spinner />;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => { const { hotel_logo, ...rest } = f; const r = await run(() => api('settings.update', rest), 'Hotel profile saved.'); if (r) await auth.refreshBranding(); };
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; if (file.size > 1_000_000) { toast.err('Logo must be under 1 MB.'); return; }
    const rd = new FileReader(); rd.onload = async () => { const r = await run(() => api('settings.setLogo', rd.result as string), 'Logo updated.'); if (r) { setF({ ...f, hotel_logo: r.logo }); await auth.refreshBranding(); } }; rd.readAsDataURL(file); };
  const rm = async () => { const r = await run(() => api('settings.setLogo', null), 'Logo removed.'); if (r) { setF({ ...f, hotel_logo: '' }); await auth.refreshBranding(); } };
  return (<div className="grid gap-4 lg:grid-cols-3"><Card className="lg:col-span-2"><CardHeader title="Hotel details" />
    <div className="grid grid-cols-2 gap-3 p-4"><Field label="Hotel name *" className="col-span-2"><Input value={f.hotel_name} onChange={set('hotel_name')} /></Field><Field label="Tagline" className="col-span-2"><Input value={f.hotel_tagline} onChange={set('hotel_tagline')} /></Field>
      <Field label="Address" className="col-span-2"><Input value={f.hotel_address} onChange={set('hotel_address')} /></Field><Field label="City"><Input value={f.hotel_city} onChange={set('hotel_city')} /></Field><Field label="State"><Input value={f.hotel_state} onChange={set('hotel_state')} /></Field>
      <Field label="Phone"><Input value={f.hotel_phone} onChange={set('hotel_phone')} /></Field><Field label="Alternative phone"><Input value={f.hotel_phone2} onChange={set('hotel_phone2')} /></Field><Field label="Email"><Input type="email" value={f.hotel_email} onChange={set('hotel_email')} /></Field><Field label="Website"><Input value={f.hotel_website} onChange={set('hotel_website')} /></Field>
      <Field label="Tax / RC number"><Input value={f.tax_id} onChange={set('tax_id')} /></Field><span />
      <Field label="Bank name"><Input value={f.bank_name} onChange={set('bank_name')} /></Field><Field label="Account name"><Input value={f.bank_account_name} onChange={set('bank_account_name')} /></Field><Field label="Account number"><Input value={f.bank_account_number} onChange={set('bank_account_number')} /></Field><span />
      <Field label="Invoice terms (printed on invoices)" className="col-span-2"><Textarea value={f.invoice_terms} onChange={set('invoice_terms')} /></Field><Field label="Receipt footer" className="col-span-2"><Input value={f.receipt_footer} onChange={set('receipt_footer')} /></Field></div>
    <div className="flex justify-end border-t border-ink-100 p-3"><Button loading={busy} disabled={!f.hotel_name.trim()} onClick={save}><Save className="h-4 w-4" />Save changes</Button></div></Card>
    <Card className="h-fit"><CardHeader title="Hotel logo" sub="PNG, JPEG, WebP or SVG up to 1 MB" /><div className="p-4"><div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-ink-300 bg-ink-50">{f.hotel_logo ? <img src={f.hotel_logo} alt="Logo" className="max-h-36 max-w-full object-contain" /> : <span className="text-sm text-ink-400">No logo yet</span>}</div>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={pick} /><div className="mt-3 flex gap-2"><Button variant="secondary" onClick={() => file.current?.click()}><Upload className="h-4 w-4" />Upload</Button>{f.hotel_logo && <Button variant="ghost" onClick={rm}><Trash2 className="h-4 w-4" />Remove</Button>}</div></div></Card></div>);
}

function Operations() {
  const { q, f, setF } = useSettings(); const { run, busy } = useAction(); const auth = useAuth(); const dialogs = useDialogs();
  if (!f) return q.error ? <ErrorBox message={q.error} /> : <Spinner />;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value }); const paper = (k: string) => <Select value={f[k]} onChange={set(k)}><option value="a4">A4 (full page)</option><option value="thermal80">80mm thermal receipt</option></Select>;
  const save = async () => { const { hotel_logo, ...rest } = f; const r = await run(() => api('settings.update', rest), 'Settings saved.'); if (r) await auth.refreshBranding(); };
  const demo = async () => { if (!(await dialogs.confirm({ title: 'Load demo data?', message: 'Adds sample rooms, guests, bookings and menu items so you can explore the system. Use it only on a fresh install.' }))) return; await run(() => api('demo.load'), 'Demo data loaded.'); };
  return (<div className="grid gap-4 lg:grid-cols-2"><Card><CardHeader title="Operations" /><div className="grid grid-cols-2 gap-3 p-4"><Field label="Check-in time"><Input type="time" value={f.check_in_time} onChange={set('check_in_time')} /></Field><Field label="Check-out time"><Input type="time" value={f.check_out_time} onChange={set('check_out_time')} /></Field>
    <Field label="Tax label"><Input value={f.tax_label} onChange={set('tax_label')} /></Field><Field label="Tax rate (%)" hint="0 to disable"><Input value={f.tax_rate_percent} onChange={set('tax_rate_percent')} /></Field><Field label="Invoice prefix"><Input value={f.invoice_prefix} onChange={set('invoice_prefix')} /></Field>
    <Field label="Auto-logout after (minutes)"><Input value={f.session_timeout_minutes} onChange={set('session_timeout_minutes')} /></Field></div></Card>
    <Card><CardHeader title="Printing" /><div className="grid gap-3 p-4"><Field label="Invoices">{paper('paper_invoice')}</Field><Field label="Receipts">{paper('paper_receipt')}</Field><Field label="Kitchen / bar tickets">{paper('paper_kitchen')}</Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.auto_backup === '1'} onChange={(e) => setF({ ...f, auto_backup: e.target.checked ? '1' : '0' })} />Back up automatically every few hours</label>
      <div className="mt-3 border-t border-ink-100 pt-3"><div className="mb-2 text-sm font-medium">Stock control</div><div className="grid grid-cols-2 gap-3"><Field label="Adjustments above this need approval (₦)" hint="Damaged / missing stock worth this much or more waits for a second person"><Input value={String(Math.round(Number(f.adjustment_approval_kobo || 0) / 100))} onChange={(e) => setF({ ...f, adjustment_approval_kobo: String(Math.max(0, Math.round((parseFloat(e.target.value) || 0) * 100))) })} /></Field>
        <Field label="Warn about expiry (days before)"><Input value={f.expiry_alert_days} onChange={set('expiry_alert_days')} /></Field></div>
        <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.allow_negative_stock === '1'} onChange={(e) => setF({ ...f, allow_negative_stock: e.target.checked ? '1' : '0' })} />Let approvers push stock below zero (not recommended)</label></div></div></Card>
    <div className="flex items-center justify-between lg:col-span-2"><Button variant="secondary" onClick={demo}><Sparkles className="h-4 w-4" />Load demo data</Button><Button loading={busy} onClick={save}><Save className="h-4 w-4" />Save settings</Button></div></div>);
}

function Backup() {
  const list = useQuery(() => api('backup.list'), []); const { run, busy } = useAction(); const dialogs = useDialogs(); const authz = useAuthorized(); const toast = useToast();
  const make = async () => { const r: any = await run(() => api('backup.saveCopy')); if (r) { toast.ok(r.copied ? `Backup saved to ${r.path}` : 'Backup created in the app data folder.'); void list.reload(); } };
  const restore = async (file?: string) => { const f = file ?? (await api('backup.pick')); if (!f) return; try { const v = await api('backup.validate', f); if (!(await dialogs.confirm({ title: 'Restore this backup?', danger: true, message: `This replaces ALL current data with the backup (${v.users} users, schema v${v.schema_version}). A safety copy of the current data is made first. The app will reload.` }))) return; } catch (e: any) { toast.err(e.message ?? 'Invalid backup'); return; }
    await run(() => authz((override) => api('backup.restore', f, override)), 'Backup restored.'); };
  return (<div className="space-y-4"><Card className="p-4"><div className="flex flex-wrap items-center gap-2"><Button loading={busy} onClick={make}><DatabaseBackup className="h-4 w-4" />Back up now</Button><Button variant="secondary" onClick={() => restore()}><RotateCcw className="h-4 w-4" />Restore from file…</Button><Button variant="ghost" onClick={() => api('app.openDataDir')}><FolderOpen className="h-4 w-4" />Open data folder</Button></div>
    <p className="mt-2 text-xs text-ink-500">Backups are complete copies of your hotel data. Keep one on a flash drive or cloud storage as well. Restoring needs owner authorisation.</p></Card>
    <Card><CardHeader title="Backups on this computer" />{list.loading && !list.data ? <Spinner /> : <DataTable dense rows={list.data ?? []} rowKey={(b: any) => b.file} empty={<Empty title="No backups yet" />} columns={[{ key: 'n', header: 'File', cell: (b: any) => b.name }, { key: 'd', header: 'Created', cell: (b: any) => dt(b.modified) }, { key: 's', header: 'Size', align: 'right', cell: (b: any) => `${(b.size / 1024 / 1024).toFixed(2)} MB` }, { key: 'x', header: '', align: 'right', cell: (b: any) => <Button size="sm" variant="ghost" onClick={() => restore(b.file)}>Restore</Button> }]} />}</Card></div>);
}

function SyncPanel() {
  const { can } = useAuth(); const st = useQuery(() => api('sync.status'), []); const queue = useQuery(() => api('sync.queue'), []); const review = useQuery(() => api('sync.review'), []); const { run, busy } = useAction(); const dialogs = useDialogs(); const [conn, setConn] = useState(''); const admin = can('settings.manage'); const s = st.data;
  const all = () => { void st.reload(); void queue.reload(); void review.reload(); };
  useEffect(() => { const t = setInterval(all, 10000); return () => clearInterval(t); }, []);
  if (!s) return st.error ? <ErrorBox message={st.error} /> : <Spinner />;
  const syncNow = async () => { await run(() => api('sync.run'), 'Sync finished.'); all(); };
  const connect = async () => { const r = await run(() => api('sync.configure', conn.trim()), 'Connected to the cloud database.'); if (r) { setConn(''); all(); } };
  const resolve = async (id: string, choice: 'keep_local' | 'use_cloud') => { await run(() => api('sync.resolve', id, choice), 'Conflict resolved.'); all(); };
  return (<div className="space-y-4"><Card><CardHeader title={(window as any).hotelWeb ? "Sync" : "Cloud sync (NeonDB)"} action={<Badge tone={!s.configured ? 'void' : s.online ? 'available' : 'pending'}>{!s.configured ? 'Not connected' : s.online ? 'Online' : 'Offline'}</Badge>} />
    <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-5">{[['Pending', s.pending], ['Failed', s.failed], ['Needs review', s.requires_review], ['Synced', s.synced], ['Pull errors', s.pull_errors]].map(([l, v]) => <div key={l as string} className="rounded-lg bg-ink-50 p-3"><div className="text-xs text-ink-500">{l}</div><div className="text-xl font-semibold tabular-nums">{v}</div></div>)}</div>
    <div className="flex flex-wrap items-center gap-3 border-t border-ink-100 p-4 text-sm"><span className="text-ink-500">Last sync: {s.last_sync_at ? dt(s.last_sync_at) : 'never'}</span>{s.last_error && <span className="text-danger">{s.last_error}</span>}
      {can('sync.run') && <Button className="ml-auto" loading={busy} disabled={!s.configured} onClick={syncNow}><RefreshCw className="h-4 w-4" />Sync now</Button>}</div>
    <p className="px-4 pb-4 text-xs text-ink-500">The app works fully offline. Changes are queued and sent automatically whenever the internet is available.</p></Card>
    {admin && !(window as any).hotelWeb && <Card><CardHeader title="Connection" /><div className="space-y-3 p-4"><Field label="Neon connection string" hint="postgresql://user:password@host/db?sslmode=require — stored encrypted on this computer."><Input type="password" value={conn} onChange={(e) => setConn(e.target.value)} placeholder={s.configured ? '•••••••• (configured)' : 'postgresql://…'} /><div className="mt-1"><PasteButton onText={setConn} /></div></Field>
      <div className="flex gap-2"><Button loading={busy} disabled={!conn.trim()} onClick={connect}><Cloud className="h-4 w-4" />{s.configured ? 'Replace connection' : 'Connect'}</Button>{s.configured && <><Button variant="secondary" loading={busy} onClick={async () => { await run(() => api('sync.bootstrap'), 'Local data uploaded.'); all(); }}><Download className="h-4 w-4" />Upload existing data</Button><Button variant="ghost" onClick={async () => { if (await dialogs.confirm({ title: 'Disconnect cloud?', message: 'Local data is kept. Syncing stops until you reconnect.', danger: true })) { await run(() => api('sync.disconnect')); all(); } }}>Disconnect</Button></>}</div></div></Card>}
    {!!review.data?.length && <Card><CardHeader title={`Conflicts needing review (${review.data.length})`} sub="The same record was changed in two places. Choose which version to keep." /><div className="p-4"><SyncConflicts rows={review.data} canResolve={admin} onResolve={resolve} /></div></Card>}
    <Card><CardHeader title="Waiting to sync" />{<DataTable dense rows={queue.data ?? []} rowKey={(r: any) => r.id} empty={<Empty title="Everything is synced" />} columns={[{ key: 't', header: 'Table', cell: (r: any) => r.table_name }, { key: 'o', header: 'Action', cell: (r: any) => r.op }, { key: 's', header: 'Status', cell: (r: any) => <Badge tone={r.status}>{r.status.replace('_', ' ')}</Badge> }, { key: 'a', header: 'Tries', align: 'right', cell: (r: any) => r.attempts }, { key: 'e', header: 'Error', cell: (r: any) => <span className="text-xs text-danger">{r.last_error ?? ''}</span> }]} />}</Card></div>);
}

function About() {
  const { branding } = useAuth(); const info = useQuery(() => api('app.info'), []);
  return (<Card className="max-w-xl p-6"><h2 className="text-lg font-semibold">{branding?.app_name ?? 'Hotel Manager'}</h2><p className="text-sm text-ink-500">Basic Hotel Management System with Restaurant & Bar POS</p>
    <dl className="mt-4 grid grid-cols-[120px_1fr] gap-y-1 text-sm"><dt className="text-ink-500">Licensed to</dt><dd>{branding?.hotel_name}</dd><dt className="text-ink-500">Version</dt><dd>{info.data?.version ?? '1.0.0'}</dd><dt className="text-ink-500">Data folder</dt><dd className="break-all text-xs">{info.data?.dataDir}</dd></dl>
    <div className="mt-5 border-t border-ink-100 pt-4"><DevCredit /><p className="mt-1 text-xs text-ink-400"><DevCredit text="Calstins Ltd" /> · Abuja, Nigeria</p></div></Card>);
}
