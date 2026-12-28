import { SyncDialog } from '@/components/SyncDialog';
import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Boxes, ArrowLeftRight, Truck, ClipboardList, Clock, Menu as MenuIcon, X as XIcon, Hand, Minimize2, LayoutDashboard, CalendarCheck, BedDouble, Users, LogIn, Receipt, Utensils, Wallet, SprayCan, BarChart3, UserCog, Settings as Cog, LogOut, RefreshCw, CloudOff, Cloud, AlertTriangle, Dumbbell, ShieldCheck, Wrench } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth, useToast } from '@/lib/providers';
import { Button, Modal, Spinner, cn } from '@/components/ui';
import { Avatar, ImagePicker } from '@/components/pickers';
import { useUI } from '@/lib/ui-state';
import { DevCredit, ForcePasswordPage, LoginPage } from '@/pages/Login';
import { DashboardPage } from '@/pages/Dashboard';
import { ReservationsPage } from '@/pages/Reservations';
import { RoomsPage } from '@/pages/Rooms';
import { GuestsPage } from '@/pages/Guests';
import { StaysPage } from '@/pages/Stays';
import { BillingPage } from '@/pages/Billing';
import { POSPage } from '@/pages/POS';
import { ExpensesPage } from '@/pages/Expenses';
import { HousekeepingPage } from '@/pages/Housekeeping';
import { ReportsPage } from '@/pages/Reports';
import { StaffPage } from '@/pages/Staff';
import { SettingsPage } from '@/pages/Settings';
import { InventoryPage } from '@/pages/Inventory';
import { TransfersPage } from '@/pages/Transfers';
import { SuppliersPage } from '@/pages/Suppliers';
import { PurchasingPage } from '@/pages/Purchasing';
import { AttendancePage } from '@/pages/Attendance';
import { ServicesPage } from '@/pages/Services';
import { AuditPage } from '@/pages/Audit';
import { CorrectionsPage } from '@/pages/Corrections';
import { ROLES, SUBMENUS } from '@shared/permissions';

const ICONS: Record<string, any> = { services: Dumbbell, audit: ShieldCheck, corrections: Wrench, inventory: Boxes, transfers: ArrowLeftRight, suppliers: Truck, purchasing: ClipboardList, attendance: Clock, dashboard: LayoutDashboard, reservations: CalendarCheck, rooms: BedDouble, guests: Users, stays: LogIn, billing: Receipt, pos: Utensils, expenses: Wallet, housekeeping: SprayCan, reports: BarChart3, staff: UserCog, settings: Cog };
const PAGES: Record<string, React.ReactNode> = { services: <ServicesPage />, audit: <AuditPage />, corrections: <CorrectionsPage />, inventory: <InventoryPage />, transfers: <TransfersPage />, suppliers: <SuppliersPage />, purchasing: <PurchasingPage />, attendance: <AttendancePage />, dashboard: <DashboardPage />, reservations: <ReservationsPage />, rooms: <RoomsPage />, guests: <GuestsPage />, stays: <StaysPage />, billing: <BillingPage />, pos: <POSPage />, expenses: <ExpensesPage />, housekeeping: <HousekeepingPage />, reports: <ReportsPage />, staff: <StaffPage />, settings: <SettingsPage /> };

function useNarrow() {
  const q = '(max-width: 1023px)';
  const [n, setN] = useState(() => !!(window as any).hotelWeb && window.matchMedia(q).matches);
  useEffect(() => { if (!(window as any).hotelWeb) return; const m = window.matchMedia(q); const f = () => setN(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return n;
}

function SyncChip() {
  const [s, setS] = useState<any>(null); const [open, setOpen] = useState(false);
  useEffect(() => { let alive = true; const load = async () => { try { const r = await api('sync.mini'); if (alive) setS(r); } catch { /* ignore */ } }; void load(); const t = setInterval(load, 8000); return () => { alive = false; clearInterval(t); }; }, []);
  if (!s) return null; const pending = s.pending + s.failed + s.syncing; const connected = s.configured && s.has_connection;
  const label = !connected ? (s.configured ? 'Not connected' : 'Local only') : s.requires_review ? `${s.requires_review} to review` : s.failed ? 'Sync failed' : pending ? `${pending} pending` : s.online ? 'Synced' : 'Offline';
  const tone = !connected && s.configured ? 'text-orange-300' : !connected ? 'text-ink-300' : s.requires_review || s.failed ? 'text-orange-300' : s.online && !pending ? 'text-emerald-300' : 'text-ink-300';
  return (<><button onClick={() => setOpen(true)} title={s.last_error ?? (s.last_sync_at ? `Last sync ${s.last_sync_at}` : 'Open sync panel')} className={cn('flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs hover:bg-white/10', tone)}>{s.running ? <RefreshCw className="h-4 w-4 animate-spin" /> : s.requires_review ? <AlertTriangle className="h-4 w-4" /> : connected && s.online ? <Cloud className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}<span>{label}</span></button>
    {open && <SyncDialog onClose={() => setOpen(false)} onStatus={setS} />}</>);
}

function ProfileDialog({ onClose }: { onClose: () => void }) {
  const { session, refresh } = useAuth(); const toast = useToast(); const u = session!.user; const [pic, setPic] = useState<string | null>(u.avatar ?? null); const [busy, setBusy] = useState(false);
  return (<Modal open onClose={onClose} width="max-w-sm" title="My profile" description={`${u.full_name} · @${u.username}`} footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button loading={busy} disabled={pic === (u.avatar ?? null)} onClick={async () => { setBusy(true); try { await api('staff.setAvatar', u.id, pic); await refresh(); toast.ok('Photo updated.'); onClose(); } catch (e: any) { toast.err(e.message); } finally { setBusy(false); } }}>Save photo</Button></>}>
    <ImagePicker shape="round" name={u.full_name} value={pic} onChange={setPic} label="Your photo" /></Modal>);
}

function Shell() {
  const { session, branding, logout } = useAuth(); const loc = useLocation(); const nav = session!.nav; const first = nav[0]?.path ?? '/dashboard';
  const { focus: focusMode, setFocus, touch, setTouch, touchActive } = useUI(); const narrow = useNarrow(); const focus = focusMode || narrow; const [drawer, setDrawer] = useState(false); const [profile, setProfile] = useState(false);
  useEffect(() => setDrawer(false), [loc.pathname]);
  const links = (onClick?: () => void) => nav.map((n) => { const I = ICONS[n.key] ?? LayoutDashboard; const subs = SUBMENUS[n.key]; const open = !!subs && loc.pathname.startsWith(n.path); const curTab = new URLSearchParams(loc.search).get('tab');
    return <div key={n.key}><NavLink to={n.path} onClick={onClick} className={({ isActive }) => cn('flex items-center gap-3 rounded-md px-3 py-2 text-sm', isActive ? 'bg-lagoon-700 font-medium text-white' : 'text-ink-200 hover:bg-white/10')}><I className="h-4 w-4" />{n.label}</NavLink>
      {open && <div className="mb-1 ml-5 mt-0.5 space-y-0.5 border-l border-white/10 pl-2">{subs.map((m, i) => { const active = (curTab ?? subs[0].tab) === m.tab; return <NavLink key={m.tab} to={`${n.path}?tab=${m.tab}`} onClick={onClick} className={cn('block rounded px-2 py-1 text-xs', active ? 'bg-white/15 font-medium text-white' : 'text-ink-300 hover:bg-white/10')}>{m.label}</NavLink>; })}</div>}</div>; });
  const nextTouch = () => setTouch(touch === 'auto' ? 'on' : touch === 'on' ? 'off' : 'auto');
  return (<div className="flex h-full">
    {!focus && <aside className="flex w-60 shrink-0 flex-col bg-ink-900 text-ink-100"><div className="flex items-center gap-3 border-b border-white/10 px-4 py-4">{branding?.logo ? <img src={branding.logo} alt="" className="h-10 w-10 rounded bg-white object-contain p-0.5" /> : <div className="flex h-10 w-10 items-center justify-center rounded bg-brass-500 text-lg font-bold text-ink-900">{(branding?.hotel_name ?? 'H').slice(0, 1)}</div>}<div className="min-w-0"><div className="truncate text-sm font-semibold leading-tight">{branding?.hotel_name}</div><div className="truncate text-[11px] text-ink-300">{branding?.tagline || 'Hotel management'}</div></div></div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">{links()}</nav>
      <div className="space-y-1 border-t border-white/10 p-2"><SyncChip />
        <button onClick={() => setProfile(true)} title="Change my photo" className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-white/10"><Avatar name={session!.user.full_name} src={session!.user.avatar} size={34} /><span className="min-w-0 text-xs"><span className="block truncate font-medium text-white">{session!.user.full_name}</span><span className="text-ink-300">{((ROLES as Record<string, string>)[session!.user.role] ?? session!.user.role)}</span></span></button>
        <button onClick={nextTouch} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-ink-200 hover:bg-white/10"><Hand className="h-4 w-4" />Touch mode: {touch === 'auto' ? `Auto (${touchActive ? 'on' : 'off'})` : touch === 'on' ? 'On' : 'Off'}</button>
        <button onClick={logout} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-ink-200 hover:bg-white/10"><LogOut className="h-4 w-4" />Sign out</button>
        <div className="px-3 pb-1 pt-2 text-[10px] text-ink-400"><DevCredit className="!text-ink-400 hover:!text-ink-200" /></div></div></aside>}
    {focus && <>
      <div className="fixed left-3 top-3 z-40 flex gap-2"><button onClick={() => setDrawer(true)} title="Menu" className="touch-target flex h-10 w-10 items-center justify-center rounded-full bg-ink-900/90 text-white shadow-lg hover:bg-ink-900"><MenuIcon className="h-5 w-5" /></button>
        {focusMode && !narrow && <button onClick={() => setFocus(false)} title="Exit full screen (Esc)" className="touch-target flex h-10 items-center gap-1.5 rounded-full bg-ink-900/90 px-4 text-sm font-medium text-white shadow-lg hover:bg-ink-900"><Minimize2 className="h-4 w-4" />Exit full screen</button>}
        {narrow && <div className="flex h-10 max-w-[60vw] items-center gap-2 rounded-full bg-ink-900/90 px-4 text-sm font-medium text-white shadow-lg"><span className="truncate">{branding?.hotel_name}</span></div>}</div>
      {drawer && <div className="fixed inset-0 z-50 flex"><div className="flex w-72 flex-col bg-ink-900 p-3 text-ink-100 shadow-2xl"><div className="mb-2 flex items-center justify-between px-2"><span className="text-sm font-semibold">{branding?.hotel_name}</span><button onClick={() => setDrawer(false)} className="touch-target text-ink-300"><XIcon className="h-5 w-5" /></button></div><nav className="flex-1 space-y-0.5 overflow-y-auto">{links(() => setDrawer(false))}</nav><SyncChip /><button onClick={logout} className="mt-2 flex items-center gap-2 rounded-md px-3 py-2 text-sm text-ink-200 hover:bg-white/10"><LogOut className="h-4 w-4" />Sign out</button></div><div className="flex-1 bg-black/40" onClick={() => setDrawer(false)} /></div>}</>}
    <main key={loc.pathname.split('/')[1]} className={cn('min-w-0 flex-1 overflow-y-auto bg-ink-50 p-6', focus && 'pt-16', narrow && 'p-3 pt-16')}><Routes>{nav.map((n) => <Route key={n.key} path={`${n.path}/*`} element={PAGES[n.key]} />)}<Route path="*" element={<Navigate to={first} replace />} /></Routes></main>
    {profile && <ProfileDialog onClose={() => setProfile(false)} />}</div>);
}

export function App() {
  const { ready, session } = useAuth();
  if (!ready) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!session) return <LoginPage />;
  if (session.user.must_change_password) return <ForcePasswordPage />;
  return <Shell />;
}
