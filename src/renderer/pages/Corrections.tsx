import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dt } from '@/lib/format';
import { useAction } from '@/lib/providers';
import { Button, Card, DataTable, Empty, Field, Input, Modal, PageHeader, Select, Spinner, Toolbar } from '@/components/ui';

/** OWNER ONLY. Find any record and correct it. Every change needs a reason and is written to the activity log (before / after). */
export function CorrectionsPage() {
  const tables = useQuery(() => api('owner.tables'), []); const [table, setTable] = useState(''); const [q, setQ] = useState(''); const [go, setGo] = useState(0); const [edit, setEdit] = useState<any | null>(null);
  const res = useQuery(() => (table ? api('owner.search', { table, q: q || undefined }) : Promise.resolve(null)), [table, go]);
  const groups = [...new Set((tables.data ?? []).map((t: any) => t.group))];
  const cols: any[] = (res.data?.columns ?? []).filter((c: any) => !/_id$/.test(c.name) || ['number'].includes(c.name)).slice(0, 7);
  return (<div><PageHeader title="Owner Corrections" sub="Only you can edit records at any level. Every correction needs a reason and is logged with the old and new value." />
    <Card><Toolbar><Select className="w-64" value={table} onChange={(e) => { setTable(e.target.value); setQ(''); setGo((n) => n + 1); }}><option value="">What do you want to correct?</option>{groups.map((g) => <optgroup key={g as string} label={g as string}>{(tables.data ?? []).filter((t: any) => t.group === g).map((t: any) => <option key={t.table} value={t.table}>{t.label}</option>)}</optgroup>)}</Select>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setGo((n) => n + 1); }}><Input className="w-72" placeholder="Search number, name, room, guest…" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit" variant="secondary" disabled={!table}>Search</Button></form></Toolbar>
      {!table ? <Empty title="Choose a record type" hint="Reservations, check-ins, payments, purchase orders, stock movements, orders and more." /> : res.loading && !res.data ? <Spinner /> : <DataTable dense rows={res.data?.rows ?? []} rowKey={(r: any) => r.id} onRowClick={(r: any) => setEdit({ row: r, columns: res.data.columns })} empty={<Empty title="Nothing found" />}
        columns={[...cols.map((c: any) => ({ key: c.name, header: c.name.replace(/_/g, ' '), cell: (r: any) => <span className="block max-w-[180px] truncate">{String(r[c.name] ?? '')}</span> })), { key: 'ed', header: '', align: 'right' as const, cell: () => <Pencil className="h-4 w-4 text-ink-400" /> }]} />}</Card>
    {edit && <EditDialog table={table} label={(tables.data ?? []).find((t: any) => t.table === table)?.label} row={edit.row} columns={edit.columns} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setGo((n) => n + 1); }} />}</div>);
}
function EditDialog({ table, label, row, columns, onClose, onSaved }: { table: string; label?: string; row: any; columns: any[]; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(columns.map((c) => [c.name, row[c.name] === null || row[c.name] === undefined ? '' : String(row[c.name])]))); const [why, setWhy] = useState(''); const hist = useQuery(() => api('owner.history', { table, id: row.id }), [row.id]);
  const changed = columns.filter((c) => v[c.name] !== (row[c.name] === null || row[c.name] === undefined ? '' : String(row[c.name])));
  return (<Modal open onClose={onClose} width="max-w-3xl" title={`Correct: ${label ?? table}`} description={`Record ${row.number ?? row.id}. Changed fields are highlighted. Money is in kobo (₦1 = 100) and stock quantities in thousandths.`}
    footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!changed.length || why.trim().length < 5} onClick={async () => { if (await run(() => api('owner.edit', { table, id: row.id, reason: why, patch: Object.fromEntries(changed.map((c) => [c.name, v[c.name]])) }), 'Record corrected and logged')) onSaved(); }}>Save correction ({changed.length})</Button></>}>
    <div className="grid grid-cols-2 gap-3">{columns.map((c) => <Field key={c.name} label={c.name.replace(/_/g, ' ')}><Input className={changed.includes(c) ? 'border-brass-400 bg-brass-50' : ''} value={v[c.name]} onChange={(e) => setV({ ...v, [c.name]: e.target.value })} inputMode={c.type === 'int' ? 'numeric' : undefined} /></Field>)}</div>
    <Field label="Reason for this correction *" className="mt-3"><Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Receptionist entered the wrong check-out date" /></Field>
    {!!hist.data?.length && <div className="mt-3 rounded border border-ink-200 p-2 text-xs"><div className="mb-1 font-medium">History of this record</div>{hist.data.map((h: any, i: number) => <div key={i} className="truncate text-ink-600">{dt(h.at)} · {h.username ?? 'system'} · {h.action}</div>)}</div>}</Modal>);
}
