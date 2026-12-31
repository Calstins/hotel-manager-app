import { useState } from 'react';
import { Plus, Pencil, Check, X as XIcon, AlertTriangle, PackagePlus } from 'lucide-react';
import { api, newKey } from '@/lib/api';
import { useQuery, useDebounced } from '@/lib/hooks';
import { dOnly, dt, naira, qty, STATUS_TONE, titleCase } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { useTab } from '@/lib/tabs';
import { SheetTools } from '@/components/SheetTools';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Money, Stat, Tabs, Textarea, Toolbar } from '@/components/ui';
import { ImagePicker, MoneyInput, moneyToKobo } from '@/components/pickers';
import { STOCK_TONE } from '@/components/stock';
import { addDays, localDate } from '@shared/dates';

const TABS = ['products', 'categories', 'warehouse', 'outlets', 'movements', 'adjustments', 'alerts'];
const LABEL: Record<string, string> = { products: 'Items', categories: 'Categories', warehouse: 'Warehouse Stock', outlets: 'Outlet Stock', movements: 'Stock Movements', adjustments: 'Stock Adjustments', alerts: 'Alerts' };
/** The spinner / error box while a query is not ready, otherwise null (so `Q(x) ?? <Table/>` works). */
const Q = (q: { loading: boolean; error: string | null; data: any; reload: () => void }) => (q.loading && !q.data ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox message={q.error} onRetry={q.reload} /></div> : null);

export function InventoryPage() {
  const { can } = useAuth(); const [tab, setTab] = useTab('products', TABS);
  const alerts = useQuery(() => api('inv.alerts', {}), [], { enabled: can('inventory.view') });
  const a = alerts.data; const n = a ? a.low.length + a.out.length + a.expiring.length : 0;
  return (<div><PageHeader title="Inventory" sub="Items, warehouse and outlet stock, and every movement behind them" actions={can('products.view') && tab === 'products' && <SheetTools entity="products" label="Items" />} />
    <Tabs tabs={TABS.filter((t) => t === 'products' || t === 'categories' || can('inventory.view')).map((t) => ({ id: t, label: LABEL[t], count: t === 'alerts' && n ? n : undefined }))} value={tab} onChange={setTab} />
    <div className="mt-4">{tab === 'products' && <Products />}{tab === 'categories' && <Categories />}{tab === 'warehouse' && <Levels kind="warehouse" />}{tab === 'outlets' && <Levels kind="outlet" />}{tab === 'movements' && <Movements />}{tab === 'adjustments' && <Adjustments />}{tab === 'alerts' && <Alerts />}</div></div>);
}

// ------------------------------------------------------------ products
function Products() {
  const { can } = useAuth(); const manage = can('products.manage'); const [q, setQ] = useState(''); const dq = useDebounced(q); const [cat, setCat] = useState(''); const [inactive, setInactive] = useState(false); const [div, setDiv] = useState('');
  const cats = useQuery(() => api('inv.categories'), []); const list = useQuery(() => api('inv.products', { q: dq, category_id: cat || undefined, include_inactive: inactive }), [dq, cat, inactive]); const [edit, setEdit] = useState<any | false>(false);
  return (<Card><Toolbar><Input className="w-64" placeholder="Search name, SKU or barcode…" value={q} onChange={(e) => setQ(e.target.value)} /><Select className="w-40" value={div} onChange={(e) => { setDiv(e.target.value); setCat(''); }}><option value="">All divisions</option><option value="kitchen">Kitchen</option><option value="operations">Operations</option><option value="bar">Bar</option></Select><Select className="w-52" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.data?.filter((c: any) => !div || c.division === div).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
    <label className="flex items-center gap-1.5 text-sm text-ink-600"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />Show inactive</label><div className="flex-1" />{manage && <Button onClick={() => setEdit(null)}><Plus className="h-4 w-4" />Add item</Button>}</Toolbar>
    {Q(list) ?? <DataTable rows={(list.data ?? []).filter((p: any) => !div || p.division === div)} rowKey={(p: any) => p.id} empty={<Empty title="No items yet" hint="Add the things you buy and stock." />} columns={[
      { key: 'n', header: 'Item', cell: (p: any) => <div className="flex items-center gap-2">{p.image ? <img src={p.image} alt="" className="h-9 w-9 rounded object-cover" /> : <div className="h-9 w-9 rounded bg-ink-100" />}<div><div className="font-medium">{p.name}{!p.is_active && <Badge tone="inactive" className="ml-2">Inactive</Badge>}</div><div className="text-xs text-ink-500">{p.sku}</div></div></div> }, { key: 'c', header: 'Category', cell: (p: any) => p.category_name },
      { key: 'u', header: 'Unit', cell: (p: any) => p.unit_abbr }, { key: 'p', header: 'Cost', align: 'right', cell: (p: any) => naira(p.purchase_price_kobo) },
      { key: 'm', header: 'Min / Reorder', align: 'right', cell: (p: any) => `${qty(p.min_stock_milli)} / ${qty(p.reorder_milli)}` }, { key: 'o', header: 'On hand', align: 'right', cell: (p: any) => <b>{qty(p.on_hand_milli)}</b> },
      { key: 'e', header: '', align: 'right', cell: (p: any) => manage && <button className="text-ink-400 hover:text-ink-800" onClick={() => setEdit(p)}><Pencil className="h-4 w-4" /></button> }]} />}
    {edit !== false && <ProductForm product={edit} cats={cats.data ?? []} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void list.reload(); }} />}</Card>);
}
export function ProductForm({ product, cats, onClose, onSaved }: { product: any | null; cats: any[]; onClose: () => void; onSaved: (saved?: any) => void }) {
  const { run, busy } = useAction(); const units = useQuery(() => api('inv.units'), []); const sups = useQuery(() => api('sup.list', {}).catch(() => []), []);
  const full = useQuery(() => (product ? api('inv.product', product.id) : Promise.resolve(null)), [product?.id]);
  const p = full.data ?? product;
  const [f, setF] = useState<any>(null);
  if (!f && (!product || full.data) && units.data) { setF({ name: p?.name ?? '', sku: p?.sku ?? '', barcode: p?.barcode ?? '', category_id: p?.category_id ?? cats[0]?.id ?? '', unit_id: p?.unit_id ?? units.data[0]?.id ?? '', cost: p ? (p.purchase_price_kobo / 100).toFixed(2) : '', min: p ? String(p.min_stock_milli / 1000) : '', reorder: p ? String(p.reorder_milli / 1000) : '', max: p ? String(p.max_stock_milli / 1000) : '', expiry: !!p?.track_expiry, vyield: !!p?.variable_yield, image: p?.image ?? null, supplier: p?.preferred_supplier_id ?? '', active: p ? !!p.is_active : true, description: p?.description ?? '', conv: (full.data?.conversions ?? []).filter((c: any) => c.factor >= 2).map((c: any) => ({ unit_id: c.unit_id, factor: String(c.factor) })) }); }
  if (!f) return <Modal open onClose={onClose} title={product ? 'Edit item' : 'Add item'}><Spinner /></Modal>;
  const set = (k: string, v: any) => setF({ ...f, [k]: v }); const base = units.data?.find((u: any) => u.id === f.unit_id);
  const save = async () => { const r = await run(() => api('inv.saveProduct', { id: product?.id, name: f.name, sku: f.sku || undefined, barcode: f.barcode || undefined, category_id: f.category_id, unit_id: f.unit_id, description: f.description || undefined, purchase_price_kobo: moneyToKobo(f.cost) ?? 0,
    min_stock: parseFloat(f.min) || 0, reorder_level: parseFloat(f.reorder) || 0, max_stock: parseFloat(f.max) || 0, track_expiry: f.expiry, variable_yield: f.vyield, preferred_supplier_id: f.supplier || null, is_active: f.active, ...(f.image !== (p?.image ?? null) ? { image: f.image } : {}), conversions: f.conv.filter((c: any) => c.unit_id && parseInt(c.factor) >= 2).map((c: any) => ({ unit_id: c.unit_id, factor: parseInt(c.factor) })) }), 'Item saved'); if (r) onSaved(r); };
  return (<Modal open onClose={onClose} width="max-w-2xl" title={product ? 'Edit item' : 'Add item'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={f.name.trim().length < 2} onClick={save}>Save</Button></>}>
    <div className="grid grid-cols-2 gap-3"><div className="col-span-2"><ImagePicker value={f.image} onChange={(v: string | null) => set('image', v)} label="Item picture (optional)" /></div><Field label="Name *" className="col-span-2"><Input autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="SKU" hint="Leave empty to generate one"><Input value={f.sku} onChange={(e) => set('sku', e.target.value)} /></Field><Field label="Barcode"><Input value={f.barcode} onChange={(e) => set('barcode', e.target.value)} /></Field>
      <Field label="Category *"><Select value={f.category_id} onChange={(e) => set('category_id', e.target.value)}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label="Base unit *" hint="Stock is counted in this unit"><Select value={f.unit_id} onChange={(e) => set('unit_id', e.target.value)}>{units.data?.map((u: any) => <option key={u.id} value={u.id}>{u.name} ({u.abbr})</option>)}</Select></Field>
      <MoneyInput label={`Cost per ${base?.abbr ?? 'unit'} (₦)`} value={f.cost} onChange={(v) => set('cost', v)} /><Field label="Preferred supplier"><Select value={f.supplier} onChange={(e) => set('supplier', e.target.value)}><option value="">None</option>{sups.data?.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field label="Minimum stock"><Input inputMode="decimal" value={f.min} onChange={(e) => set('min', e.target.value)} /></Field><Field label="Reorder level"><Input inputMode="decimal" value={f.reorder} onChange={(e) => set('reorder', e.target.value)} /></Field>
      <Field label="Maximum stock" hint="0 = no limit"><Input inputMode="decimal" value={f.max} onChange={(e) => set('max', e.target.value)} /></Field>
      <div className="flex items-end gap-4 pb-2 text-sm"><label className="flex items-center gap-1.5"><input type="checkbox" checked={f.expiry} onChange={(e) => set('expiry', e.target.checked)} />Track expiry dates</label><label className="flex items-center gap-1.5" title="Beef, plantain, potatoes… bought by kg, bunch or basket. Each purchase says how many plates it produces."><input type="checkbox" checked={f.vyield} onChange={(e) => set('vyield', e.target.checked)} />Plates vary per purchase</label>{product && <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />Active</label>}</div>
      <div className="col-span-2"><div className="mb-1 text-sm font-medium">Other units (conversions)</div>
        {f.conv.map((c: any, i: number) => <div key={i} className="mb-1 flex items-center gap-2 text-sm">1 <Select className="w-40" value={c.unit_id} onChange={(e) => set('conv', f.conv.map((x: any, j: number) => (j === i ? { ...x, unit_id: e.target.value } : x)))}><option value="">Unit…</option>{units.data?.filter((u: any) => u.id !== f.unit_id).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>
          = <Input className="w-24" inputMode="numeric" value={c.factor} onChange={(e) => set('conv', f.conv.map((x: any, j: number) => (j === i ? { ...x, factor: e.target.value } : x)))} /> {base?.abbr}<button className="ml-1 text-ink-400 hover:text-danger" onClick={() => set('conv', f.conv.filter((_: any, j: number) => j !== i))}><XIcon className="h-4 w-4" /></button></div>)}
        <Button size="sm" variant="ghost" onClick={() => set('conv', [...f.conv, { unit_id: '', factor: '' }])}><Plus className="h-3.5 w-3.5" />Add unit</Button></div></div></Modal>);
}

// ------------------------------------------------------------ categories
function Categories() {
  const { can } = useAuth(); const manage = can('products.manage'); const { run } = useAction(); const dialogs = useDialogs(); const q = useQuery(() => api('inv.categories'), []);
  const add = async () => { const name = await dialogs.prompt({ title: 'New category', label: 'Name', minLength: 2 }); if (name && (await run(() => api('inv.saveCategory', { name }), 'Category added'))) void q.reload(); };
  const rename = async (c: any) => { const name = await dialogs.prompt({ title: 'Rename category', label: 'Name', minLength: 2 }); if (name && (await run(() => api('inv.saveCategory', { id: c.id, name }), 'Saved'))) void q.reload(); };
  return (<Card><Toolbar><div className="flex-1" />{manage && <Button onClick={add}><Plus className="h-4 w-4" />Add category</Button>}</Toolbar>{Q(q) ?? <DataTable rows={q.data ?? []} rowKey={(c: any) => c.id} columns={[{ key: 'n', header: 'Category', cell: (c: any) => c.name }, { key: 'dv', header: 'Warehouse division', cell: (c: any) => manage ? <Select className="w-40" value={c.division ?? ''} onChange={async (e) => { if (await run(() => api('inv.saveCategory', { id: c.id, name: c.name, division: e.target.value || null }), 'Saved')) void q.reload(); }}><option value="">—</option><option value="kitchen">Kitchen</option><option value="operations">Operations</option><option value="bar">Bar</option></Select> : (c.division ?? '—') }, { key: 'k', header: 'Items', align: 'right', cell: (c: any) => c.products },
    { key: 'e', header: '', align: 'right', cell: (c: any) => manage && <button className="text-ink-400 hover:text-ink-800" onClick={() => rename(c)}><Pencil className="h-4 w-4" /></button> }]} />}</Card>);
}

// ------------------------------------------------------------ stock levels (warehouse / outlets) + opening stock
function Levels({ kind }: { kind: 'warehouse' | 'outlet' }) {
  const { can } = useAuth(); const locs = useQuery(() => api('inv.locations', {}), []); const mine = (locs.data ?? []).filter((l: any) => l.kind === kind);
  const [loc, setLoc] = useState(''); const [q, setQ] = useState(''); const dq = useDebounced(q); const [status, setStatus] = useState(''); const [opening, setOpening] = useState(false);
  const list = useQuery(() => api('inv.levels', { kind, location_id: loc || undefined, q: dq, status: status || undefined }), [kind, loc, dq, status]); const rows = list.data ?? [];
  const value = rows.reduce((s: number, r: any) => s + r.value_kobo, 0);
  return (<div><div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Stock value" value={<Money kobo={value} />} /><Stat label="Lines" value={rows.length} /><Stat label="Low" tone="warn" value={rows.filter((r: any) => r.status === 'low').length} /><Stat label="Out of stock" tone="bad" value={rows.filter((r: any) => r.status === 'out').length} /></div>
    <Card><Toolbar>{mine.length > 1 && <Select className="w-52" value={loc} onChange={(e) => setLoc(e.target.value)}><option value="">All {kind === 'warehouse' ? 'warehouses' : 'outlets'}</option>{mine.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
      <Input className="w-56" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} /><Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="ok">OK</option><option value="low">Low</option><option value="out">Out</option><option value="over">Overstocked</option></Select>
      <div className="flex-1" />{can('inventory.opening') && <Button variant="secondary" onClick={() => setOpening(true)}><PackagePlus className="h-4 w-4" />Opening stock</Button>}</Toolbar>
      {Q(list) ?? <DataTable dense rows={rows} rowKey={(r: any) => r.product_id + r.location_id} empty={<Empty title="No stock recorded here yet" hint="Record opening stock, receive a delivery, or transfer stock in." />} columns={[
        { key: 'l', header: 'Location', cell: (r: any) => r.location_name }, { key: 'p', header: 'Item', cell: (r: any) => <div><div className="font-medium">{r.product_name}</div><div className="text-xs text-ink-500">{r.sku} · {r.category_name}</div></div> },
        { key: 'q', header: 'Quantity', align: 'right', cell: (r: any) => <b className={r.qty_milli < 0 ? 'text-danger' : ''}>{qty(r.qty_milli)} {r.unit_abbr}</b> }, { key: 'm', header: 'Min', align: 'right', cell: (r: any) => qty(r.min_stock_milli) },
        { key: 'c', header: 'Unit cost', align: 'right', cell: (r: any) => naira(r.cost_kobo) }, { key: 'v', header: 'Value', align: 'right', cell: (r: any) => naira(r.value_kobo) }, { key: 's', header: 'Status', cell: (r: any) => <Badge tone={STOCK_TONE[r.status]}>{r.status}</Badge> }]} />}
      {opening && <OpeningStock locs={locs.data ?? []} kind={kind} onClose={() => setOpening(false)} onSaved={() => { setOpening(false); void list.reload(); }} />}</Card></div>);
}
function OpeningStock({ locs, kind, onClose, onSaved }: { locs: any[]; kind: string; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const prods = useQuery(() => api('inv.products', {}), []); const mine = locs.filter((l) => l.kind === kind); const [loc, setLoc] = useState(mine[0]?.id ?? ''); const [rows, setRows] = useState<Record<string, { q: string; exp: string }>>({});
  const lines = Object.entries(rows).filter(([, v]) => parseFloat(v.q) > 0);
  return (<Modal open onClose={onClose} width="max-w-3xl" title="Opening stock" description="Enter what is physically on the shelf today. Each product can have opening stock recorded once per location; later changes are stock adjustments."
    footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!loc || !lines.length} onClick={async () => { if (await run(() => api('inv.opening', { location_id: loc, lines: lines.map(([id, v]) => ({ product_id: id, qty: parseFloat(v.q), expiry_date: v.exp || undefined })) }), 'Opening stock recorded')) onSaved(); }}>Save {lines.length} line{lines.length === 1 ? '' : 's'}</Button></>}>
    <Field label="Location"><Select value={loc} onChange={(e) => setLoc(e.target.value)}>{mine.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
    <div className="mt-3 max-h-80 overflow-y-auto rounded-md border border-ink-200"><table className="w-full text-sm"><tbody>{(prods.data ?? []).map((p: any) => <tr key={p.id} className="border-b border-ink-100 last:border-0"><td className="px-3 py-1.5">{p.name}<span className="ml-2 text-xs text-ink-500">{p.unit_abbr}</span></td>
      <td className="w-28 px-1"><Input inputMode="decimal" placeholder="Qty" value={rows[p.id]?.q ?? ''} onChange={(e) => setRows({ ...rows, [p.id]: { q: e.target.value, exp: rows[p.id]?.exp ?? '' } })} /></td>
      <td className="w-40 px-1 pr-2">{p.track_expiry ? <Input type="date" value={rows[p.id]?.exp ?? ''} onChange={(e) => setRows({ ...rows, [p.id]: { q: rows[p.id]?.q ?? '', exp: e.target.value } })} /> : null}</td></tr>)}</tbody></table></div></Modal>);
}

// ------------------------------------------------------------ movements
function Movements() {
  const locs = useQuery(() => api('inv.locations', {}), []); const [loc, setLoc] = useState(''); const [type, setType] = useState(''); const [from, setFrom] = useState(addDays(localDate(), -30)); const [to, setTo] = useState(localDate()); const [q, setQ] = useState(''); const dq = useDebounced(q);
  const list = useQuery(() => api('inv.movements', { location_id: loc || undefined, type: type || undefined, from, to, q: dq }), [loc, type, from, to, dq]);
  const TYPES = ['opening', 'purchase', 'transfer_out', 'transfer_in', 'transfer_return', 'sale', 'sale_reversal', 'consumption', 'damaged', 'expired', 'missing', 'wastage', 'internal_use', 'correction_in', 'correction_out'];
  return (<Card><Toolbar><Select className="w-48" value={loc} onChange={(e) => setLoc(e.target.value)}><option value="">All locations</option>{locs.data?.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select><Select className="w-44" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{TYPES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}</Select>
    <Input type="date" className="w-36" value={from} onChange={(e) => setFrom(e.target.value)} /><Input type="date" className="w-36" value={to} onChange={(e) => setTo(e.target.value)} /><Input className="w-44" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} /></Toolbar>
    {Q(list) ?? <DataTable dense rows={list.data ?? []} rowKey={(m: any) => m.id} empty={<Empty title="No movements in this period" />} columns={[{ key: 'd', header: 'When', cell: (m: any) => dt(m.moved_at) }, { key: 'l', header: 'Location', cell: (m: any) => m.location_name }, { key: 'p', header: 'Item', cell: (m: any) => m.product_name },
      { key: 't', header: 'Type', cell: (m: any) => titleCase(m.movement_type) }, { key: 'q', header: 'Qty', align: 'right', cell: (m: any) => <b className={m.qty_milli < 0 ? 'text-danger' : 'text-emerald-700'}>{m.qty_milli > 0 ? '+' : ''}{qty(m.qty_milli)} {m.unit_abbr}</b> },
      { key: 'r', header: 'Reference', cell: (m: any) => <div className="text-xs">{m.reference_no ?? ''}<div className="text-ink-500">{m.reason ?? ''}</div></div> }, { key: 's', header: 'By', cell: (m: any) => m.staff_name }]} />}</Card>);
}

// ------------------------------------------------------------ adjustments
function Adjustments() {
  const { can } = useAuth(); const { run } = useAction(); const dialogs = useDialogs(); const [status, setStatus] = useState(''); const list = useQuery(() => api('inv.adjustments', { status: status || undefined }), [status]); const [form, setForm] = useState(false);
  const decide = async (a: any, approve: boolean) => { const note = approve ? undefined : await dialogs.prompt({ title: 'Reject adjustment', label: 'Reason', minLength: 3 }); if (!approve && !note) return; if (await run(() => api('inv.decideAdjustment', { id: a.id, approve, note }), approve ? 'Approved and posted' : 'Rejected')) void list.reload(); };
  return (<Card><Toolbar><Select className="w-48" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="pending_approval">Waiting for approval</option><option value="posted">Posted</option><option value="rejected">Rejected</option></Select><div className="flex-1" />{can('inventory.adjust') && <Button onClick={() => setForm(true)}><Plus className="h-4 w-4" />New adjustment</Button>}</Toolbar>
    {Q(list) ?? <DataTable dense rows={list.data ?? []} rowKey={(a: any) => a.id} empty={<Empty title="No adjustments" hint="Damaged, expired, missing or wasted stock is recorded here with a reason." />} columns={[{ key: 'd', header: 'Date', cell: (a: any) => dOnly(a.created_at) }, { key: 'n', header: 'No.', cell: (a: any) => a.number },
      { key: 'l', header: 'Location', cell: (a: any) => a.location_name }, { key: 'p', header: 'Item', cell: (a: any) => a.product_name }, { key: 'k', header: 'Kind', cell: (a: any) => titleCase(a.kind) }, { key: 'q', header: 'Qty', align: 'right', cell: (a: any) => `${qty(a.qty_milli)} ${a.unit_abbr}` },
      { key: 'v', header: 'Value', align: 'right', cell: (a: any) => naira(a.value_kobo) }, { key: 'r', header: 'Reason', cell: (a: any) => <span className="text-xs">{a.reason}<div className="text-ink-500">by {a.requested_by_name}</div></span> }, { key: 's', header: 'Status', cell: (a: any) => <Badge tone={STATUS_TONE[a.status]}>{titleCase(a.status)}</Badge> },
      { key: 'a', header: '', align: 'right', cell: (a: any) => a.status === 'pending_approval' && can('inventory.approve') && <div className="flex justify-end gap-1"><button title="Approve" className="rounded p-1 text-emerald-700 hover:bg-emerald-50" onClick={() => decide(a, true)}><Check className="h-4 w-4" /></button><button title="Reject" className="rounded p-1 text-danger hover:bg-red-50" onClick={() => decide(a, false)}><XIcon className="h-4 w-4" /></button></div> }]} />}
    {form && <AdjustForm onClose={() => setForm(false)} onSaved={() => { setForm(false); void list.reload(); }} />}</Card>);
}
function AdjustForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const locs = useQuery(() => api('inv.locations', {}), []); const prods = useQuery(() => api('inv.products', {}), []); const [f, setF] = useState({ location_id: '', product_id: '', kind: 'damaged', qty: '', reason: '' }); const [k] = useState(newKey());
  const loc = f.location_id || locs.data?.[0]?.id || ''; const p = prods.data?.find((x: any) => x.id === f.product_id);
  const KINDS = [['damaged', 'Damaged'], ['expired', 'Expired'], ['missing', 'Missing / lost'], ['wastage', 'Wastage'], ['internal_use', 'Internal use'], ['consumption', 'Consumed'], ['correction_out', 'Count correction (remove)'], ['correction_in', 'Count correction (add)']];
  return (<Modal open onClose={onClose} title="Stock adjustment" description="Large adjustments wait for a second person to approve. Stock cannot go below zero." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!loc || !f.product_id || !(parseFloat(f.qty) > 0) || f.reason.trim().length < 3}
    onClick={async () => { if (await run(() => api('inv.adjust', { location_id: loc, product_id: f.product_id, kind: f.kind, qty: parseFloat(f.qty), reason: f.reason, idempotency_key: k }), 'Adjustment recorded')) onSaved(); }}>Record</Button></>}>
    <div className="grid grid-cols-2 gap-3"><Field label="Location *"><Select value={loc} onChange={(e) => setF({ ...f, location_id: e.target.value })}>{locs.data?.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field><Field label="Kind *"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
      <Field label="Item *"><Select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })}><option value="">Choose…</option>{prods.data?.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field><Field label={`Quantity (${p?.unit_abbr ?? 'units'}) *`}><Input inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
      <Field label="Reason *" className="col-span-2"><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div></Modal>);
}

// ------------------------------------------------------------ alerts
function Alerts() {
  const q = useQuery(() => api('inv.alerts', {}), []); const a = q.data; if (!a) return Q(q);
  const Sec = ({ title, tone, rows, cols }: { title: string; tone: string; rows: any[]; cols: any[] }) => <Card className="mb-4"><div className="flex items-center gap-2 border-b border-ink-100 px-4 py-2.5 font-medium"><AlertTriangle className="h-4 w-4 text-ink-400" />{title}<Badge tone={tone}>{rows.length}</Badge></div>{rows.length ? <DataTable dense rows={rows} rowKey={(r: any, ) => JSON.stringify([r.product_id, r.location_id, r.expiry_date])} columns={cols} /> : <div className="px-4 py-3 text-sm text-ink-500">Nothing to report.</div>}</Card>;
  const base = [{ key: 'l', header: 'Location', cell: (r: any) => r.location_name }, { key: 'p', header: 'Item', cell: (r: any) => r.product_name }, { key: 'q', header: 'Quantity', align: 'right' as const, cell: (r: any) => `${qty(r.qty_milli)} ${r.unit_abbr}` }];
  return (<div>
    {a.conflicts.length > 0 && <Sec title="Needs review: stock below zero (two computers issued the same stock)" tone="void" rows={a.conflicts} cols={base} />}
    <Sec title="Out of stock" tone="void" rows={a.out} cols={base} /><Sec title="Low stock" tone="pending" rows={a.low} cols={[...base, { key: 'm', header: 'Minimum', align: 'right', cell: (r: any) => qty(r.min_stock_milli) }]} />
    <Sec title={`Expiring within ${a.expiry_days} days`} tone="pending" rows={a.expiring} cols={[...base, { key: 'e', header: 'Expiry', cell: (r: any) => <span className={r.expired ? 'font-semibold text-danger' : ''}>{dOnly(r.expiry_date)}{r.expired ? ' (expired)' : ''}</span> }]} />
    <Sec title="Overstocked" tone="sent" rows={a.over} cols={base} />
    <Sec title="Reorder suggestions (warehouse)" tone="active" rows={a.reorder} cols={[{ key: 'p', header: 'Item', cell: (r: any) => r.product_name }, { key: 'h', header: 'In warehouse', align: 'right', cell: (r: any) => `${qty(r.warehouse_milli)} ${r.unit_abbr}` }, { key: 'r', header: 'Reorder at', align: 'right', cell: (r: any) => qty(r.reorder_milli) },
      { key: 's', header: 'Suggested order', align: 'right', cell: (r: any) => <b>{qty(r.suggest_milli)} {r.unit_abbr}</b> }, { key: 'u', header: 'Supplier', cell: (r: any) => r.supplier_name ?? '—' }]} /></div>);
}
