import { useState } from 'react';
import { Plus } from 'lucide-react';
import { api, newKey } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dOnly, dt, qty, STATUS_TONE } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { useTab } from '@/lib/tabs';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, Textarea, Toolbar } from '@/components/ui';
import { LineEditor, linesToApi, linesValid, type Line } from '@/components/stock';

const TABS = ['all', 'new', 'pending', 'receive'];
export function TransfersPage() {
  const { can } = useAuth(); const [tab, setTab] = useTab('all', TABS); const [open, setOpen] = useState<string | null>(null);
  const list = useQuery(() => api('tr.mine', {}), [tab]); const rows: any[] = list.data ?? [];
  const pending = rows.filter((t) => t.status === 'pending_approval'); const toReceive = rows.filter((t) => ['issued', 'partially_received'].includes(t.status));
  const show = tab === 'pending' ? pending : tab === 'receive' ? toReceive : rows;
  return (<div><PageHeader title="Stock Requests & Transfers" sub="Outlets request stock; the warehouse approves, issues, and the outlet confirms receipt" actions={can('stock.request') && <Button onClick={() => setTab('new')}><Plus className="h-4 w-4" />New request</Button>} />
    <Tabs tabs={[{ id: 'all', label: 'All requests' }, { id: 'new', label: 'New request' }, { id: 'pending', label: 'Awaiting approval', count: pending.length || undefined }, { id: 'receive', label: 'To receive', count: toReceive.length || undefined }]} value={tab} onChange={setTab} />
    <div className="mt-4">{tab === 'new' ? <NewRequest onDone={(id) => { setTab('all'); void list.reload(); setOpen(id); }} /> : <Card>{list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} onRetry={list.reload} /></div> :
      <DataTable rows={show} rowKey={(t: any) => t.id} onRowClick={(t: any) => setOpen(t.id)} empty={<Empty title={tab === 'all' ? 'No stock requests yet' : 'Nothing here'} />} columns={[{ key: 'n', header: 'No.', cell: (t: any) => <b>{t.number}</b> }, { key: 'd', header: 'Date', cell: (t: any) => dOnly(t.created_at) },
        { key: 'f', header: 'From', cell: (t: any) => t.source_name }, { key: 't', header: 'To', cell: (t: any) => t.dest_name }, { key: 'i', header: 'Lines', align: 'right', cell: (t: any) => t.item_count }, { key: 'b', header: 'Requested by', cell: (t: any) => t.requested_by_name },
        { key: 's', header: 'Status', cell: (t: any) => <Badge tone={STATUS_TONE[t.status]}>{t.status.replace(/_/g, ' ')}</Badge> }]} />}</Card>}</div>
    {open && <TransferDialog id={open} onClose={() => setOpen(null)} onChanged={list.reload} />}</div>);
}

function NewRequest({ onDone }: { onDone: (id: string) => void }) {
  const { can } = useAuth(); const { run, busy } = useAction(); const locs = useQuery(() => api('inv.locations', { forRequest: true }), []); const prods = useQuery(() => api('inv.products', {}), []);
  const wh = (locs.data ?? []).filter((l: any) => l.kind === 'warehouse'); const outs = (locs.data ?? []).filter((l: any) => l.kind === 'outlet');
  const [src, setSrc] = useState(''); const [dst, setDst] = useState(''); const [note, setNote] = useState(''); const [lines, setLines] = useState<Line[]>([]);
  const s = src || wh[0]?.id || '', d = dst || outs[0]?.id || '';
  if (!can('stock.request')) return <Empty title="You cannot raise stock requests" hint="Ask the owner to give your role the stock request permission." />;
  const send = async (submit: boolean) => { const t = await run(() => api('tr.save', { source_id: s, dest_id: d, note: note || undefined, lines: linesToApi(lines), submit }), submit ? 'Request sent to the warehouse' : 'Draft saved'); if (t) onDone(t.id); };
  return (<Card className="max-w-3xl p-4"><div className="grid grid-cols-2 gap-3"><Field label="Request from (warehouse)"><Select value={s} onChange={(e) => setSrc(e.target.value)}>{wh.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
    <Field label="Deliver to (outlet)"><Select value={d} onChange={(e) => setDst(e.target.value)}>{outs.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field></div>
    <div className="mt-3"><LineEditor products={prods.data ?? []} lines={lines} onChange={setLines} units={[]} /></div>
    <Field label="Note" className="mt-3"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. needed for Saturday's event" /></Field>
    <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" loading={busy} disabled={!linesValid(lines) || !s || !d} onClick={() => send(false)}>Save draft</Button><Button loading={busy} disabled={!linesValid(lines) || !s || !d} onClick={() => send(true)}>Send request</Button></div></Card>);
}

function TransferDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth(); const { run, busy } = useAction(); const dialogs = useDialogs(); const q = useQuery(() => api('tr.get', id), [id]); const t = q.data;
  const [vals, setVals] = useState<Record<string, { a: string; d: string; n: string }>>({}); const [k] = useState(newKey());
  if (!t) return <Modal open onClose={onClose} title="Stock request"><Spinner /></Modal>;
  const items: any[] = t.items; const st = t.status; const v = (i: any, def: number) => vals[i.id]?.a ?? String(def / 1000);
  const act = async (fn: () => Promise<any>, ok: string) => { if (await run(fn, ok)) { await q.reload(); onChanged(); } };
  const cancel = async () => { const reason = await dialogs.prompt({ title: 'Cancel this request', label: 'Reason', minLength: 3 }); if (reason) await act(() => api('tr.cancel', { id, reason }), 'Cancelled'); };
  return (<Modal open onClose={onClose} width="max-w-3xl" title={`${t.number} · ${t.status_label}`} description={`${t.source_name} → ${t.dest_name} · requested by ${t.requested_by_name} on ${dt(t.created_at)}`}
    footer={<div className="flex w-full flex-wrap items-center justify-between gap-2"><div className="flex gap-2">{['draft', 'pending_approval', 'approved', 'partially_approved', 'issued', 'partially_received'].includes(st) && <Button variant="ghost" onClick={cancel}>Cancel request</Button>}
      {['issued', 'partially_received'].includes(st) && can('stock.approve') && <Button variant="ghost" onClick={async () => { const reason = await dialogs.prompt({ title: 'Return what is still in transit', label: 'Reason', minLength: 3 }); if (reason) await act(() => api('tr.return', { id, reason }), 'Returned to the warehouse'); }}>Return remaining</Button>}</div>
      <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Close</Button>
        {st === 'draft' && can('stock.request') && <Button loading={busy} onClick={() => act(() => api('tr.submit', id), 'Sent for approval')}>Send for approval</Button>}
        {st === 'pending_approval' && can('stock.approve') && <><Button variant="danger" loading={busy} onClick={async () => { const note = await dialogs.prompt({ title: 'Reject request', label: 'Reason', minLength: 3 }); if (note) await act(() => api('tr.review', { id, reject_all: true, note }), 'Rejected'); }}>Reject</Button>
          <Button loading={busy} onClick={() => act(() => api('tr.review', { id, lines: items.map((i) => ({ item_id: i.id, approved_qty: parseFloat(v(i, i.requested_milli)) || 0 })) }), 'Approved')}>Approve</Button></>}
        {['approved', 'partially_approved'].includes(st) && can('stock.approve') && <Button loading={busy} onClick={() => act(() => api('tr.issue', { id, idempotency_key: k, lines: items.map((i) => ({ item_id: i.id, issue_qty: parseFloat(v(i, i.approved_milli)) || 0 })) }), 'Stock issued')}>Issue stock</Button>}
        {['issued', 'partially_received'].includes(st) && can('stock.receive') && <Button loading={busy} onClick={() => act(() => api('tr.receive', { id, idempotency_key: k, lines: items.filter((i) => i.in_transit_milli > 0).map((i) => ({ item_id: i.id, received_qty: parseFloat(vals[i.id]?.a ?? String(i.in_transit_milli / 1000)) || 0, discrepancy_qty: parseFloat(vals[i.id]?.d ?? '0') || 0, discrepancy_note: vals[i.id]?.n || undefined })) }), 'Receipt confirmed')}>Confirm receipt</Button>}</div></div>}>
    <table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-ink-500"><th className="py-1">Item</th><th className="text-right">Requested</th><th className="text-right">Approved</th><th className="text-right">Issued</th><th className="text-right">Received</th><th className="text-right">Problem</th>
      {(st === 'pending_approval' || ['approved', 'partially_approved'].includes(st) || ['issued', 'partially_received'].includes(st)) && <th className="w-28 text-right">{st === 'pending_approval' ? 'Approve qty' : ['issued', 'partially_received'].includes(st) ? 'Receive now' : 'Issue qty'}</th>}</tr></thead>
      <tbody>{items.map((i) => <tr key={i.id} className="border-b border-ink-100"><td className="py-1.5"><div className="font-medium">{i.product_name}</div>{i.source_available_milli != null && <div className="text-xs text-ink-500">Warehouse has {qty(i.source_available_milli)} {i.unit_abbr}</div>}</td><td className="text-right">{qty(i.requested_milli)}</td><td className="text-right">{qty(i.approved_milli)}</td><td className="text-right">{qty(i.issued_milli)}</td><td className="text-right">{qty(i.received_milli)}</td><td className="text-right">{i.discrepancy_milli ? <span className="text-danger">{qty(i.discrepancy_milli)}</span> : ''}{i.returned_milli ? <span className="text-ink-500"> ret {qty(i.returned_milli)}</span> : ''}</td>
        {st === 'pending_approval' && <td className="px-1"><Input className="text-right" inputMode="decimal" value={v(i, i.requested_milli)} onChange={(e) => setVals({ ...vals, [i.id]: { ...(vals[i.id] ?? { d: '', n: '' }), a: e.target.value } })} /></td>}
        {['approved', 'partially_approved'].includes(st) && <td className="px-1"><Input className="text-right" inputMode="decimal" value={v(i, i.approved_milli)} onChange={(e) => setVals({ ...vals, [i.id]: { ...(vals[i.id] ?? { d: '', n: '' }), a: e.target.value } })} /></td>}
        {['issued', 'partially_received'].includes(st) && <td className="px-1">{i.in_transit_milli > 0 ? <div className="space-y-1"><Input className="text-right" inputMode="decimal" value={vals[i.id]?.a ?? String(i.in_transit_milli / 1000)} onChange={(e) => setVals({ ...vals, [i.id]: { ...(vals[i.id] ?? { d: '', n: '' }), a: e.target.value } })} />
          <Input className="text-right" inputMode="decimal" placeholder="Damaged / short" value={vals[i.id]?.d ?? ''} onChange={(e) => setVals({ ...vals, [i.id]: { ...(vals[i.id] ?? { a: String(i.in_transit_milli / 1000), n: '' }), d: e.target.value } })} />{parseFloat(vals[i.id]?.d ?? '0') > 0 && <Input placeholder="What happened?" value={vals[i.id]?.n ?? ''} onChange={(e) => setVals({ ...vals, [i.id]: { ...(vals[i.id] ?? { a: '', d: '' }), n: e.target.value } })} />}</div> : <span className="text-xs text-ink-400">done</span>}</td>}</tr>)}</tbody></table>
    {t.note && <p className="mt-3 rounded bg-ink-50 p-2 text-sm text-ink-600">{t.note}</p>}
    {t.receipts?.length > 0 && <div className="mt-3 text-xs text-ink-500">{t.receipts.map((r: any) => <div key={r.id}>Received {dt(r.receipt_at)} by {r.received_by_name}</div>)}</div>}</Modal>);
}
