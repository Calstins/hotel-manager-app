import { useState } from 'react';
import { Plus, Pencil, Dumbbell, Ban } from 'lucide-react';
import { api, newKey } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dt, naira, METHOD_LABEL } from '@/lib/format';
import { useAction, useAuth, useAuthorized, useDialogs } from '@/lib/providers';
import { useTab } from '@/lib/tabs';
import { Badge, Button, Card, DataTable, Empty, Field, Input, Modal, PageHeader, Select, Spinner, Stat, Tabs, Toolbar } from '@/components/ui';
import { MoneyInput, moneyToKobo } from '@/components/pickers';
import { localDate } from '@shared/dates';

/** Other services (gym, laundry, spa…). The owner creates them and fixes the price; staff sell at that price. */
export function ServicesPage() {
  const { can } = useAuth(); const [tab, setTab] = useTab('sell', ['sell', 'sales', 'manage']); const [edit, setEdit] = useState<any | false>(false); const [sell, setSell] = useState<any | null>(null);
  const svcs = useQuery(() => api('svc.list', { include_inactive: can('services.manage') }), []); const [from, setFrom] = useState(localDate()); const [to, setTo] = useState(localDate());
  const sales = useQuery(() => api('svc.sales', { from, to }), [from, to, tab]); const { run } = useAction(); const authz = useAuthorized(); const dialogs = useDialogs(); const rows: any[] = sales.data ?? [];
  const total = rows.filter((s) => s.status === 'active').reduce((a, s) => a + s.total_kobo, 0);
  const cancel = async (s: any) => { const reason = await dialogs.prompt({ title: `Cancel sale of ${s.service_name}`, label: 'Reason', minLength: 3 }); if (reason && await run(() => authz((override) => api('svc.void', { id: s.id, reason, override })), 'Sale cancelled')) void sales.reload(); };
  return (<div><PageHeader title="Other Services" sub="Gym, laundry, spa and any other service. Prices are fixed by the owner." />
    <Tabs value={tab} onChange={setTab} tabs={[...(can('services.sell') ? [{ id: 'sell', label: 'Sell a service' }] : []), { id: 'sales', label: 'Sales' }, ...(can('services.manage') ? [{ id: 'manage', label: 'Services & prices' }] : [])]} />
    <div className="mt-4">
      {tab === 'sell' && (svcs.loading && !svcs.data ? <Spinner /> : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{(svcs.data ?? []).filter((s: any) => s.is_active).map((s: any) => (
        <button key={s.id} onClick={() => setSell(s)} className="rounded-lg border border-ink-200 bg-white p-4 text-left shadow-sm hover:border-lagoon-400"><Dumbbell className="mb-2 h-5 w-5 text-lagoon-600" /><div className="font-medium">{s.name}</div><div className="text-xs text-ink-500">{s.category || 'Service'}{s.unit_label ? ` · per ${s.unit_label}` : ''}</div><div className="mt-2 text-lg font-semibold">{naira(s.price_kobo)}</div></button>))}
        {!(svcs.data ?? []).some((s: any) => s.is_active) && <Empty title="No services yet" hint="The owner creates services (e.g. Gym) under Services & prices." />}</div>)}
      {tab === 'sales' && <Card><Toolbar><Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} /><Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} /><span className="ml-auto text-sm text-ink-500">Total <b className="text-ink-900">{naira(total)}</b></span></Toolbar>
        <DataTable rows={rows} rowKey={(s: any) => s.id} empty={<Empty title="No service sales in this period" />} columns={[{ key: 'd', header: 'When', cell: (s: any) => dt(s.sold_at) }, { key: 's', header: 'Service', cell: (s: any) => <b>{s.service_name}</b> }, { key: 'c', header: 'Customer', cell: (s: any) => s.guest_name ?? s.customer_name ?? 'Walk-in' }, { key: 'q', header: 'Qty', align: 'right', cell: (s: any) => s.quantity },
          { key: 'a', header: 'Amount', align: 'right', cell: (s: any) => s.status === 'void' ? <span className="line-through">{naira(s.total_kobo)}</span> : naira(s.total_kobo) }, { key: 'h', header: 'How', cell: (s: any) => s.invoice_number ? `Bill ${s.invoice_number}` : METHOD_LABEL[s.method] ?? s.method }, { key: 'u', header: 'By', cell: (s: any) => s.sold_by_name },
          { key: 'x', header: '', align: 'right', cell: (s: any) => s.status === 'void' ? <Badge tone="void">Cancelled</Badge> : can('services.sell') && <button title="Cancel sale (needs owner/manager approval)" className="text-ink-400 hover:text-danger" onClick={() => cancel(s)}><Ban className="h-4 w-4" /></button> }]} /></Card>}
      {tab === 'manage' && <Card><Toolbar><div className="flex-1" /><Button onClick={() => setEdit({})}><Plus className="h-4 w-4" />New service</Button></Toolbar>
        <DataTable rows={svcs.data ?? []} rowKey={(s: any) => s.id} empty={<Empty title="No services yet" hint="Add Gym, Laundry, Spa…" />} columns={[{ key: 'n', header: 'Service', cell: (s: any) => <b>{s.name}{!s.is_active && <Badge tone="inactive" className="ml-2">Off</Badge>}</b> }, { key: 'c', header: 'Category', cell: (s: any) => s.category || '—' }, { key: 'u', header: 'Per', cell: (s: any) => s.unit_label || '—' }, { key: 'p', header: 'Price', align: 'right', cell: (s: any) => naira(s.price_kobo) },
          { key: 'e', header: '', align: 'right', cell: (s: any) => <button className="text-ink-400 hover:text-ink-800" onClick={() => setEdit(s)}><Pencil className="h-4 w-4" /></button> }]} /></Card>}
    </div>
    {edit !== false && <ServiceForm s={edit} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void svcs.reload(); }} />}
    {sell && <SellDialog svc={sell} onClose={() => setSell(null)} onSold={() => { setSell(null); void sales.reload(); }} />}
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4"><Stat label={tab === 'sales' ? 'Services revenue (selected dates)' : 'Services revenue (today)'} value={naira(tab === 'sales' ? total : rows.filter((s) => s.status === 'active' && s.sold_date === localDate()).reduce((a, s) => a + s.total_kobo, 0))} /></div></div>);
}
function ServiceForm({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const [f, setF] = useState({ name: s.name ?? '', category: s.category ?? '', unit: s.unit_label ?? '', price: s.price_kobo ? (s.price_kobo / 100).toFixed(2) : '', desc: s.description ?? '', on: s.id ? !!s.is_active : true });
  return (<Modal open onClose={onClose} width="max-w-md" title={s.id ? 'Edit service' : 'New service'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={f.name.trim().length < 2 || !(moneyToKobo(f.price) ?? 0)} onClick={async () => { if (await run(() => api('svc.save', { id: s.id, name: f.name, category: f.category || null, unit_label: f.unit || null, price_kobo: moneyToKobo(f.price), description: f.desc || null, is_active: f.on }), 'Service saved')) onSaved(); }}>Save</Button></>}>
    <div className="space-y-3"><Field label="Service name *"><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Gym - day pass" /></Field><div className="grid grid-cols-2 gap-3"><Field label="Group" hint="Gym, Laundry, Spa…"><Input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field><Field label="Charged per" hint="session, month, item…"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field></div>
      <MoneyInput label="Price (₦) *" value={f.price} onChange={(v) => setF({ ...f, price: v })} />{s.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.on} onChange={(e) => setF({ ...f, on: e.target.checked })} />On sale</label>}</div></Modal>);
}
function SellDialog({ svc, onClose, onSold }: { svc: any; onClose: () => void; onSold: () => void }) {
  const { run, busy } = useAction(); const [k] = useState(newKey()); const [qty, setQty] = useState('1'); const [mode, setMode] = useState<'bill' | 'pay'>('pay'); const [method, setMethod] = useState('cash'); const [name, setName] = useState(''); const [inv, setInv] = useState('');
  const house = useQuery(() => api('svc.inhouse'), []); const n = Math.max(1, parseInt(qty) || 1);
  return (<Modal open onClose={onClose} width="max-w-md" title={`Sell: ${svc.name}`} description={`${naira(svc.price_kobo)}${svc.unit_label ? ` per ${svc.unit_label}` : ''} - fixed price`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={mode === 'bill' && !inv} onClick={async () => { if (await run(() => api('svc.sell', { service_id: svc.id, quantity: n, idempotency_key: k, customer_name: name || undefined, ...(mode === 'bill' ? { invoice_id: inv } : { method }) }), 'Service sold')) onSold(); }}>{mode === 'bill' ? 'Charge to bill' : 'Take payment'} · {naira(svc.price_kobo * n)}</Button></>}>
    <div className="space-y-3"><Field label="Quantity"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <div className="flex gap-2"><Button variant={mode === 'pay' ? 'primary' : 'secondary'} onClick={() => setMode('pay')}>Pay now (walk-in)</Button><Button variant={mode === 'bill' ? 'primary' : 'secondary'} onClick={() => setMode('bill')}>Charge to in-house guest</Button></div>
      {mode === 'pay' ? <><Field label="Customer name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field><Field label="Paid by"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([a, b]) => <option key={a} value={a}>{b as string}</option>)}</Select></Field></>
        : <Field label="In-house guest"><Select value={inv} onChange={(e) => setInv(e.target.value)}><option value="">Choose guest…</option>{(house.data ?? []).map((g: any) => <option key={g.invoice_id} value={g.invoice_id}>Room {g.room_number} · {g.guest_name}</option>)}</Select></Field>}</div></Modal>);
}
