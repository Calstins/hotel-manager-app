import { useState } from 'react';
import { Plus, Pencil, Wallet, Search } from 'lucide-react';
import { api, newKey } from '@/lib/api';
import { useQuery, useDebounced } from '@/lib/hooks';
import { dOnly, METHOD_LABEL, naira } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { useTab } from '@/lib/tabs';
import { SheetTools } from '@/components/SheetTools';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Money, Stat, Tabs, Textarea, Toolbar } from '@/components/ui';
import { MoneyInput, moneyToKobo } from '@/components/pickers';
import { localDate } from '@shared/dates';

const TABS = ['all', 'history', 'balances'];
export function SuppliersPage() {
  const { can } = useAuth(); const [tab, setTab] = useTab('all', TABS); const [open, setOpen] = useState<string | null>(null);
  return (<div><PageHeader title="Suppliers" sub="Who you buy from, what you owe them, and how reliable they are" actions={can('suppliers.view') && <SheetTools entity="suppliers" label="Suppliers" />} />
    <Tabs tabs={[{ id: 'all', label: 'All Suppliers' }, { id: 'history', label: 'Supplier History' }, { id: 'balances', label: 'Outstanding Balances' }]} value={tab} onChange={setTab} />
    <div className="mt-4">{tab === 'all' && <All onOpen={setOpen} />}{tab === 'history' && <History />}{tab === 'balances' && <Balances onOpen={setOpen} />}</div>{open && <SupplierDialog id={open} onClose={() => setOpen(null)} />}</div>);
}
function All({ onOpen }: { onOpen: (id: string) => void }) {
  const { can } = useAuth(); const [q, setQ] = useState(''); const dq = useDebounced(q); const [inactive, setInactive] = useState(false); const list = useQuery(() => api('sup.list', { q: dq, include_inactive: inactive }), [dq, inactive]); const [edit, setEdit] = useState<any | false>(false);
  return (<Card><Toolbar><Input className="w-64" placeholder="Search name, contact, phone…" value={q} onChange={(e) => setQ(e.target.value)} /><label className="flex items-center gap-1.5 text-sm text-ink-600"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />Show inactive</label><div className="flex-1" />
    {can('suppliers.manage') && <Button onClick={() => setEdit(null)}><Plus className="h-4 w-4" />Add supplier</Button>}</Toolbar>
    {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} onRetry={list.reload} /></div> : <DataTable rows={list.data ?? []} rowKey={(s: any) => s.id} onRowClick={(s: any) => onOpen(s.id)} empty={<Empty title="No suppliers yet" />} columns={[
      { key: 'n', header: 'Supplier', cell: (s: any) => <div><div className="font-medium">{s.name}{!s.is_active && <Badge tone="inactive" className="ml-2">Inactive</Badge>}</div><div className="text-xs text-ink-500">{s.category ?? ''}</div></div> }, { key: 'c', header: 'Contact', cell: (s: any) => <div className="text-sm">{s.contact_person}<div className="text-xs text-ink-500">{s.phone}</div></div> },
      { key: 'o', header: 'Orders', align: 'right', cell: (s: any) => s.po_count }, { key: 'i', header: 'Goods received', align: 'right', cell: (s: any) => naira(s.invoiced_kobo) }, { key: 'b', header: 'We owe', align: 'right', cell: (s: any) => <b className={s.balance_kobo > 0 ? 'text-danger' : ''}>{naira(s.balance_kobo)}</b> },
      { key: 'e', header: '', align: 'right', cell: (s: any) => can('suppliers.manage') && <button className="text-ink-400 hover:text-ink-800" onClick={(e) => { e.stopPropagation(); setEdit(s); }}><Pencil className="h-4 w-4" /></button> }]} />}
    {edit !== false && <SupplierForm s={edit} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void list.reload(); }} />}</Card>);
}
export function SupplierForm({ s, onClose, onSaved }: { s: any | null; onClose: () => void; onSaved: (row?: any) => void }) {
  const { run, busy } = useAction(); const [f, setF] = useState({ name: s?.name ?? '', contact_person: s?.contact_person ?? '', phone: s?.phone ?? '', email: s?.email ?? '', address: s?.address ?? '', category: s?.category ?? '', tax_id: s?.tax_id ?? '', bank_info: s?.bank_info ?? '', notes: s?.notes ?? '', is_active: s ? !!s.is_active : true });
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return (<Modal open onClose={onClose} width="max-w-2xl" title={s ? 'Edit supplier' : 'Add supplier'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={f.name.trim().length < 2} onClick={async () => { const r = await run(() => api('sup.save', { id: s?.id, ...f }), 'Supplier saved'); if (r) onSaved(r); }}>Save</Button></>}>
    <div className="grid grid-cols-2 gap-3"><Field label="Supplier name *" className="col-span-2"><Input autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} /></Field><Field label="Contact person"><Input value={f.contact_person} onChange={(e) => set('contact_person', e.target.value)} /></Field><Field label="Phone"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
      <Field label="Email"><Input value={f.email} onChange={(e) => set('email', e.target.value)} /></Field><Field label="What they supply" hint="e.g. Beverages, Food, Cleaning"><Input value={f.category} onChange={(e) => set('category', e.target.value)} /></Field><Field label="Address" className="col-span-2"><Input value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
      <Field label="Tax ID"><Input value={f.tax_id} onChange={(e) => set('tax_id', e.target.value)} /></Field><Field label="Bank details"><Input value={f.bank_info} onChange={(e) => set('bank_info', e.target.value)} /></Field><Field label="Notes" className="col-span-2"><Textarea value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
      {s && <label className="col-span-2 flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} />Active</label>}</div></Modal>);
}
function History() {
  const [sup, setSup] = useState(''); const sups = useQuery(() => api('sup.list', { include_inactive: true }), []); const pays = useQuery(() => api('sup.payments', { supplier_id: sup || undefined }), [sup]); const pos = useQuery(() => api('po.list', { supplier_id: sup || undefined }), [sup]);
  return (<div className="space-y-4"><Toolbar><Select className="w-64" value={sup} onChange={(e) => setSup(e.target.value)}><option value="">All suppliers</option>{sups.data?.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Toolbar>
    <Card><div className="border-b border-ink-100 px-4 py-2.5 font-medium">Purchase orders</div><DataTable dense rows={pos.data ?? []} rowKey={(o: any) => o.id} empty={<Empty title="No purchase orders" />} columns={[{ key: 'n', header: 'PO', cell: (o: any) => o.number }, { key: 'd', header: 'Date', cell: (o: any) => dOnly(o.created_at) }, { key: 's', header: 'Supplier', cell: (o: any) => o.supplier_name },
      { key: 't', header: 'Total', align: 'right', cell: (o: any) => naira(o.total_kobo) }, { key: 'x', header: 'Status', cell: (o: any) => o.status_label }]} /></Card>
    <Card><div className="border-b border-ink-100 px-4 py-2.5 font-medium">Payments</div><DataTable dense rows={pays.data ?? []} rowKey={(p: any) => p.id} empty={<Empty title="No payments" />} columns={[{ key: 'd', header: 'Date', cell: (p: any) => dOnly(p.paid_date) }, { key: 's', header: 'Supplier', cell: (p: any) => p.supplier_name }, { key: 'p', header: 'PO', cell: (p: any) => p.po_number ?? '' },
      { key: 'm', header: 'Method', cell: (p: any) => METHOD_LABEL[p.method] }, { key: 'a', header: 'Amount', align: 'right', cell: (p: any) => <span className={p.status === 'reversed' ? 'line-through text-ink-400' : ''}>{naira(p.amount_kobo)}</span> }, { key: 'b', header: 'By', cell: (p: any) => p.recorded_by_name }]} /></Card></div>);
}
function Balances({ onOpen }: { onOpen: (id: string) => void }) {
  const list = useQuery(() => api('sup.balances'), []); const rows: any[] = list.data ?? []; const owed = rows.reduce((s, r) => s + Math.max(0, r.balance_kobo), 0);
  return (<div><div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3"><Stat label="Total owed to suppliers" tone={owed ? 'warn' : 'default'} value={<Money kobo={owed} />} /><Stat label="Suppliers owed" value={rows.filter((r) => r.balance_kobo > 0).length} /></div>
    <Card><DataTable rows={rows} rowKey={(s: any) => s.id} onRowClick={(s: any) => onOpen(s.id)} empty={<Empty title="Nothing owed" hint="Balances appear when goods are received." />} columns={[{ key: 'n', header: 'Supplier', cell: (s: any) => s.name }, { key: 'i', header: 'Goods received', align: 'right', cell: (s: any) => naira(s.invoiced_kobo) }, { key: 'p', header: 'Paid', align: 'right', cell: (s: any) => naira(s.paid_kobo) }, { key: 'b', header: 'Owed', align: 'right', cell: (s: any) => <b className={s.balance_kobo > 0 ? 'text-danger' : ''}>{naira(s.balance_kobo)}</b> }]} /></Card></div>);
}
function SupplierDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth(); const q = useQuery(() => api('sup.get', id), [id]); const s = q.data; const [pay, setPay] = useState(false); const prods = useQuery(() => api('inv.products', {}).catch(() => []), []); const { run } = useAction(); const dialogs = useDialogs(); const [link, setLink] = useState({ product_id: '', price: '' });
  if (!s) return <Modal open onClose={onClose} title="Supplier"><Spinner /></Modal>;
  const perf = s.performance;
  return (<Modal open onClose={onClose} width="max-w-3xl" title={s.name} description={[s.contact_person, s.phone, s.category].filter(Boolean).join(' · ')} footer={<><Button variant="secondary" onClick={onClose}>Close</Button>{can('purchasing.pay') && s.balance_kobo > 0 && <Button onClick={() => setPay(true)}><Wallet className="h-4 w-4" />Pay supplier</Button>}</>}>
    <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="Goods received" value={<Money kobo={s.invoiced_kobo} />} /><Stat label="Paid" value={<Money kobo={s.paid_kobo} />} /><Stat label="We owe" tone={s.balance_kobo > 0 ? 'bad' : 'good'} value={<Money kobo={s.balance_kobo} />} /></div>
    <div className="mb-3 grid grid-cols-4 gap-2 text-center text-xs"><div className="rounded bg-ink-50 p-2"><b className="block text-base">{perf.orders}</b>Orders</div><div className="rounded bg-ink-50 p-2"><b className="block text-base">{perf.on_time_pct == null ? '—' : `${perf.on_time_pct}%`}</b>On time</div><div className="rounded bg-ink-50 p-2"><b className="block text-base">{perf.avg_lead_days ?? '—'}</b>Avg lead days</div><div className="rounded bg-ink-50 p-2"><b className="block text-base">{perf.damaged_pct}%</b>Damaged</div></div>
    <div className="mb-1 text-sm font-medium">Items they supply</div>
    <DataTable dense rows={s.products} rowKey={(p: any) => p.id} empty={<div className="py-3 text-sm text-ink-500">None linked yet (a delivery links items automatically).</div>} columns={[{ key: 'p', header: 'Item', cell: (p: any) => p.product_name }, { key: 'l', header: 'Last price', align: 'right', cell: (p: any) => `${naira(p.last_price_kobo)} / ${p.unit_abbr}` }, { key: 'f', header: '', cell: (p: any) => p.is_preferred ? <Badge tone="active">Preferred</Badge> : '' }]} />
    {can('suppliers.manage') && <div className="mt-2 flex gap-2"><Select value={link.product_id} onChange={(e) => setLink({ ...link, product_id: e.target.value })}><option value="">Link an item…</option>{prods.data?.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select><div className="w-36"><MoneyInput label="" value={link.price} onChange={(v) => setLink({ ...link, price: v })} placeholder="Price" /></div>
      <Button variant="secondary" disabled={!link.product_id} onClick={async () => { if (await run(() => api('sup.link', { supplier_id: id, product_id: link.product_id, last_price_kobo: moneyToKobo(link.price) ?? 0, is_preferred: false }), 'Linked')) { setLink({ product_id: '', price: '' }); void q.reload(); } }}>Link</Button></div>}
    <div className="mb-1 mt-4 text-sm font-medium">Recent payments</div>
    <DataTable dense rows={s.payments} rowKey={(p: any) => p.id} empty={<div className="py-3 text-sm text-ink-500">No payments yet.</div>} columns={[{ key: 'd', header: 'Date', cell: (p: any) => dOnly(p.paid_date) }, { key: 'm', header: 'Method', cell: (p: any) => METHOD_LABEL[p.method] }, { key: 'a', header: 'Amount', align: 'right', cell: (p: any) => <span className={p.status === 'reversed' ? 'line-through text-ink-400' : ''}>{naira(p.amount_kobo)}</span> },
      { key: 'r', header: '', align: 'right', cell: (p: any) => p.status === 'completed' && can('purchasing.approve') && <button className="text-xs text-ink-500 hover:text-danger" onClick={async () => { const reason = await dialogs.prompt({ title: 'Reverse payment', label: 'Reason', minLength: 3 }); if (reason && await run(() => api('sup.reversePayment', { id: p.id, reason }), 'Payment reversed')) void q.reload(); }}>Reverse</button> }]} />
    {pay && <PayDialog s={s} onClose={() => setPay(false)} onSaved={() => { setPay(false); void q.reload(); }} />}</Modal>);
}
export function PayDialog({ s, poId, onClose, onSaved }: { s: any; poId?: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const [f, setF] = useState({ amt: '', method: 'transfer', ref: '', date: localDate(), note: '' }); const [k] = useState(newKey()); const amt = moneyToKobo(f.amt); const full = Math.max(0, s.balance_kobo ?? s.outstanding_kobo ?? 0);
  return (<Modal open onClose={onClose} width="max-w-md" title={`Pay ${s.name ?? s.supplier_name}`} description={`Outstanding: ${naira(full)}. Partial payments are fine.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!amt || amt <= 0 || amt > full}
    onClick={async () => { if (await run(() => api('sup.pay', { supplier_id: s.id ?? s.supplier_id, po_id: poId, amount_kobo: amt, method: f.method, paid_date: f.date, reference: f.ref || undefined, note: f.note || undefined, idempotency_key: k }), 'Payment recorded')) onSaved(); }}>Record payment</Button></>}>
    <div className="grid grid-cols-2 gap-3"><div className="col-span-2"><MoneyInput label="Amount (₦) *" value={f.amt} onChange={(v) => setF({ ...f, amt: v })} /><button className="mt-1 text-xs text-lagoon-700" onClick={() => setF({ ...f, amt: (full / 100).toFixed(2) })}>Pay in full</button></div>
      <Field label="Method"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(METHOD_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field><Field label="Date"><Input type="date" max={localDate()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      <Field label="Reference" className="col-span-2"><Input value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} placeholder="Transfer ref / receipt no." /></Field></div></Modal>);
}

/** Search-as-you-type supplier chooser with "Add new supplier" (same idea as the guest picker in check-in). */
export function SupplierPicker({ value, onChange }: { value: any | null; onChange: (s: any | null) => void }) {
  const { can } = useAuth(); const [q, setQ] = useState(''); const [adding, setAdding] = useState(false); const list = useQuery(() => api('sup.list', {}), [adding]);
  const rows = (list.data ?? []).filter((x: any) => x.is_active !== 0 && (!q.trim() || `${x.name} ${x.phone ?? ''} ${x.category ?? ''} ${x.contact_person ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 8);
  if (value) return (<div className="flex items-center justify-between rounded-md border border-lagoon-200 bg-lagoon-50 px-3 py-2"><div><div className="text-sm font-medium text-lagoon-900">{value.name}</div><div className="text-xs text-ink-500">{value.phone || value.category || 'No phone'}</div></div><Button size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button></div>);
  return (<div className="space-y-2"><div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder="Search supplier by name, phone or what they supply…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <div className="max-h-44 overflow-y-auto rounded-md border border-ink-200">{rows.length === 0 && <div className="px-3 py-3 text-sm text-ink-500">No supplier found.</div>}
      {rows.map((x: any) => <button key={x.id} onClick={() => onChange(x)} className="flex w-full items-center justify-between border-b border-ink-100 px-3 py-2 text-left last:border-0 hover:bg-lagoon-50"><span className="text-sm font-medium">{x.name}</span><span className="text-xs text-ink-500">{x.phone || x.category}</span></button>)}</div>
    {(can('suppliers.manage') || can('purchasing.create')) && <Button variant="secondary" size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" />Add new supplier</Button>}
    {adding && <SupplierForm s={null} onClose={() => setAdding(false)} onSaved={(r) => { setAdding(false); if (r) onChange(r); }} />}</div>);
}
