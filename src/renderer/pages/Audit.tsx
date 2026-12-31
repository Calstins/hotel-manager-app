import { useState } from 'react';
import { ClipboardCheck, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dOnly, naira } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { useTab } from '@/lib/tabs';
import { Badge, Button, Card, DataTable, Empty, Field, Input, Modal, PageHeader, Select, Spinner, Money, Stat, Tabs, Toolbar } from '@/components/ui';
import { addDays, localDate } from '@shared/dates';
import { ReportsPage } from '@/pages/Reports';

/** Supervisor / Auditor desk: read-only monitoring by date and outlet, plus blind stock counts. Nothing here changes stock, prices or bills. */
export function AuditPage() {
  const { can } = useAuth(); const [tab, setTab] = useTab('overview', ['overview', 'counts', 'reports']);
  return (<div><PageHeader title="Audit Desk" sub="Monitor outlets, discounts, voids and stock by date. Read-only: an auditor cannot edit, approve or pay." />
    <Tabs value={tab} onChange={setTab} tabs={[...(can('audit.review') ? [{ id: 'overview', label: 'Overview' }] : []), { id: 'counts', label: 'Stock counts' }, ...(can('audit.review') ? [{ id: 'reports', label: 'Audit reports' }] : [])]} />
    <div className="mt-4">{tab === 'overview' && <Overview />}{tab === 'counts' && <Counts />}{tab === 'reports' && <ReportsPage />}</div></div>);
}
function Overview() {
  const [to, setTo] = useState(localDate()); const [from, setFrom] = useState(addDays(localDate(), -6)); const q = useQuery(() => api('audit.overview', { from, to }), [from, to]); const o = q.data;
  return (<div className="space-y-4"><Card><Toolbar><Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></Toolbar></Card>
    {!o ? <Spinner /> : <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Stat label="Items to review" value={o.flagged_total} tone={o.flagged_total ? 'warn' : 'good'} icon={<ShieldAlert className="h-4 w-4" />} /><Stat label="Stock lost (damage, missing, wastage)" value={<Money kobo={o.stock_loss_kobo} />} tone={o.stock_loss_kobo > 0 ? 'bad' : 'good'} /><Stat label="Stock counts done" value={o.counts.length} /><Stat label="Services revenue" value={naira(o.services.reduce((s: number, x: any) => s + x.total_kobo, 0))} /></div>
      <div className="grid gap-4 lg:grid-cols-2"><Card className="p-4"><div className="mb-2 font-medium">What needs a look</div>{o.by_action.length ? o.by_action.map((a: any) => <div key={a.action} className="flex justify-between border-b border-ink-100 py-1 text-sm"><span>{a.label}</span><b>{a.n}</b></div>) : <Empty title="Nothing flagged in this period" />}</Card>
        <Card className="p-4"><div className="mb-2 font-medium">Staff with the most flagged actions</div>{o.by_staff.length ? o.by_staff.map((a: any) => <div key={a.username} className="flex justify-between border-b border-ink-100 py-1 text-sm"><span>{a.username}</span><b>{a.n}</b></div>) : <Empty title="None" />}</Card></div>
      <Card className="p-4"><div className="mb-2 font-medium">Sales by outlet / price list</div><DataTable dense rows={o.sales} rowKey={(r: any) => r.outlet} empty={<Empty title="No paid orders" />} columns={[{ key: 'o', header: 'Outlet', cell: (r: any) => r.outlet }, { key: 'n', header: 'Orders', align: 'right', cell: (r: any) => r.orders }, { key: 'd', header: 'Discounts', align: 'right', cell: (r: any) => naira(r.discount) }, { key: 't', header: 'Net sales', align: 'right', cell: (r: any) => <b>{naira(r.net)}</b> }]} /></Card>
      <p className="text-xs text-ink-500">For the full list of each item (who, when, reason, approver) open the Audit reports tab: "Discounts, voids, reversals & approvals", "Outlet stock listing", "Sales by outlet & staff". Staff activity history shows every action by name and date.</p></>}</div>);
}
function Counts() {
  const { can } = useAuth(); const list = useQuery(() => api('audit.counts', {}), []); const [open, setOpen] = useState<string | null>(null); const [start, setStart] = useState(false);
  return (<Card><Toolbar><div className="flex-1" />{can('audit.count') && <Button onClick={() => setStart(true)}><ClipboardCheck className="h-4 w-4" />New stock count</Button>}</Toolbar>
    <DataTable rows={list.data ?? []} rowKey={(c: any) => c.id} onRowClick={(c: any) => setOpen(c.id)} empty={<Empty title="No stock counts yet" hint="Count an outlet or the warehouse; differences against the system are listed." />} columns={[{ key: 'd', header: 'Date', cell: (c: any) => dOnly(c.count_date) }, { key: 'n', header: 'No.', cell: (c: any) => <b>{c.number}</b> }, { key: 'l', header: 'Location', cell: (c: any) => c.location_name }, { key: 'b', header: 'Counted by', cell: (c: any) => c.counted_by_name }, { key: 'k', header: 'Items', align: 'right', cell: (c: any) => c.lines },
      { key: 'v', header: 'Differences', align: 'right', cell: (c: any) => c.variance_lines ? <Badge tone="void">{c.variance_lines}</Badge> : <Badge tone="available">None</Badge> }]} />
    {open && <CountView id={open} onClose={() => setOpen(null)} />}{start && <CountForm onClose={() => setStart(false)} onSaved={(id) => { setStart(false); void list.reload(); setOpen(id); }} />}</Card>);
}
function CountView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery(() => api('audit.getCount', id), [id]); const c = q.data;
  return (<Modal open onClose={onClose} width="max-w-3xl" title={c ? `${c.number} · ${c.location_name}` : 'Stock count'} description={c ? `${dOnly(c.count_date)} · counted by ${c.counted_by_name}${c.note ? ' · ' + c.note : ''}` : ''}>{!c ? <Spinner /> : <>
    <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-ink-500"><th className="py-1">Item</th><th className="text-right">System</th><th className="text-right">Counted</th><th className="text-right">Difference</th><th className="text-right">Value</th></tr></thead>
      <tbody>{c.items.map((i: any) => <tr key={i.id} className={`border-b border-ink-100 ${i.diff_milli ? 'bg-red-50' : ''}`}><td className="py-1">{i.product_name} <span className="text-xs text-ink-400">({i.unit_abbr})</span></td><td className="text-right">{i.system_milli / 1000}</td><td className="text-right">{i.counted_milli / 1000}</td><td className="text-right font-medium">{i.diff_milli ? (i.diff_milli > 0 ? '+' : '') + i.diff_milli / 1000 : '-'}</td><td className="text-right">{i.diff_milli ? naira(i.diff_value_kobo) : ''}</td></tr>)}</tbody></table>
    <div className="mt-2 text-right text-sm">Net difference value: <b>{naira(c.variance_value_kobo)}</b></div><p className="text-xs text-ink-500">A count never changes stock. The owner or a manager decides on any adjustment.</p></>}</Modal>);
}
function CountForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const { run, busy } = useAction(); const dialogs = useDialogs(); const locs = useQuery(() => api('inv.locations', {}), []); const [loc, setLoc] = useState(''); const [sheet, setSheet] = useState<any>(null); const [v, setV] = useState<Record<string, string>>({}); const [note, setNote] = useState('');
  const start = async (id: string) => { setLoc(id); setV({}); setSheet(id ? await api('audit.countSheet', { location_id: id }) : null); };
  const filled = Object.values(v).filter((x) => x !== '' && !isNaN(parseFloat(x))).length;
  return (<Modal open onClose={onClose} width="max-w-3xl" title="New stock count" description="Count what is physically there and type it in. The system quantity is hidden until you save, so the count is honest." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!filled} onClick={async () => {
    if (filled < sheet.rows.length && !(await dialogs.confirm({ title: 'Save a partial count?', message: `${sheet.rows.length - filled} products were left blank and will not be included.`, confirmLabel: 'Save' }))) return;
    const r: any = await run(() => api('audit.saveCount', { location_id: loc, note: note || null, lines: sheet.rows.filter((p: any) => v[p.id] !== undefined && v[p.id] !== '' && !isNaN(parseFloat(v[p.id]))).map((p: any) => ({ product_id: p.id, counted: parseFloat(v[p.id]) })) }), 'Count saved'); if (r) onSaved(r.id); }}>Save count ({filled})</Button></>}>
    <div className="space-y-3"><Field label="Where are you counting?"><Select value={loc} onChange={(e) => void start(e.target.value)}><option value="">Choose location…</option>{(locs.data ?? []).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
      {sheet && <><Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field><div className="max-h-[50vh] overflow-auto rounded border border-ink-200"><table className="w-full text-sm"><tbody>{sheet.rows.map((p: any) => <tr key={p.id} className="border-b border-ink-100"><td className="px-3 py-1.5"><div className="font-medium">{p.name}</div><div className="text-xs text-ink-400">{p.category}</div></td><td className="w-32 px-2"><Input inputMode="decimal" placeholder={p.unit_abbr} value={v[p.id] ?? ''} onChange={(e) => setV({ ...v, [p.id]: e.target.value })} /></td></tr>)}</tbody></table></div></>}</div></Modal>);
}
