import { useState } from 'react';
import { Plus, Ban } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dOnly, METHOD_LABEL, naira } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { Button, Card, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Money, Stat, Textarea, Toolbar, Badge } from '@/components/ui';
import { MoneyInput, moneyToKobo } from '@/components/pickers';
import { SheetTools } from '@/components/SheetTools';
import { addDays, localDate, startOfMonth } from '@shared/dates';

export function ExpensesPage() {
  const { can } = useAuth(); const dialogs = useDialogs(); const { run } = useAction(); const manage = can('expenses.manage');
  const [from, setFrom] = useState(startOfMonth(localDate())); const [to, setTo] = useState(localDate()); const [cat, setCat] = useState('');
  const cats = useQuery(() => api('expenses.categories'), []); const list = useQuery(() => api('expenses.list', { from, to, category_id: cat || undefined }), [from, to, cat]); const [form, setForm] = useState(false);
  const active = (list.data ?? []).filter((e: any) => e.status === 'active'); const total = active.reduce((s: number, e: any) => s + e.amount_kobo, 0);
  const byCat = Object.entries(active.reduce((m: any, e: any) => ({ ...m, [e.category_name]: (m[e.category_name] ?? 0) + e.amount_kobo }), {})).sort((a: any, b: any) => b[1] - a[1]).slice(0, 3);
  const voidIt = async (e: any) => { const reason = await dialogs.prompt({ title: 'Void expense', label: 'Reason', minLength: 3, message: 'The record is kept in history, marked void.' }); if (!reason) return; await run(() => api('expenses.void', e.id, reason), 'Expense voided.'); void list.reload(); };
  return (<div><PageHeader title="Expenses" sub="Record and review hotel spending" actions={<><SheetTools entity="expenses" label="Expenses" onDone={() => void list.reload()} />{manage && <Button onClick={() => setForm(true)}><Plus className="h-4 w-4" />Record expense</Button>}</>} />
    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Total in period" value={<Money kobo={total} />} sub={`${active.length} expenses`} />{byCat.map(([k, v]: any) => <Stat key={k} label={k} value={<Money kobo={v} />} />)}</div>
    <Card><Toolbar><Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} /><span className="text-ink-400">to</span><Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
      <Select className="w-52" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.data?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Button size="sm" variant="ghost" onClick={() => { setFrom(addDays(localDate(), -30)); setTo(localDate()); }}>Last 30 days</Button></Toolbar>
      {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} onRetry={list.reload} /></div> : <DataTable rows={list.data ?? []} rowKey={(e: any) => e.id} columns={[
        { key: 'd', header: 'Date', cell: (e: any) => dOnly(e.expense_date) }, { key: 'c', header: 'Category', cell: (e: any) => e.category_name }, { key: 'x', header: 'Description', cell: (e: any) => <div><div className={e.status === 'void' ? 'line-through text-ink-400' : ''}>{e.description}</div>{e.notes && <div className="text-xs text-ink-400">{e.notes}</div>}{e.status === 'void' && <div className="text-xs text-danger">Void: {e.void_reason}</div>}</div> },
        { key: 'm', header: 'Method', cell: (e: any) => METHOD_LABEL[e.method] }, { key: 's', header: 'Recorded by', cell: (e: any) => e.staff_name }, { key: 'a', header: 'Amount', align: 'right', cell: (e: any) => <span className={e.status === 'void' ? 'line-through text-ink-400' : 'font-medium'}>{naira(e.amount_kobo)}</span> },
        { key: 'v', header: '', align: 'right', cell: (e: any) => e.status === 'void' ? <Badge tone="void">Void</Badge> : manage && <button title="Void" className="text-ink-400 hover:text-danger" onClick={() => voidIt(e)}><Ban className="h-4 w-4" /></button> }]} />}</Card>
    {form && <ExpenseForm cats={cats.data ?? []} reloadCats={cats.reload} onClose={() => setForm(false)} onSaved={() => { setForm(false); void list.reload(); }} />}</div>);
}
function ExpenseForm({ cats, reloadCats, onClose, onSaved }: { cats: any[]; reloadCats: () => void; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const dialogs = useDialogs(); const [f, setF] = useState({ category_id: cats[0]?.id ?? '', description: '', amt: '', method: 'cash', date: localDate(), notes: '' }); const amt = moneyToKobo(f.amt);
  const newCat = async () => { const name = await dialogs.prompt({ title: 'New expense category', label: 'Name', minLength: 2 }); if (!name) return; const c = await run(() => api('expenses.saveCategory', { name })); if (c) { await reloadCats(); setF((x) => ({ ...x, category_id: c.id })); } };
  return (<Modal open onClose={onClose} title="Record expense" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.category_id || f.description.trim().length < 2 || !amt || amt <= 0} onClick={async () => { const r = await run(() => api('expenses.record', { category_id: f.category_id, description: f.description, amount_kobo: amt, method: f.method, expense_date: f.date, notes: f.notes || null }), 'Expense recorded.'); if (r) onSaved(); }}>Save expense</Button></>}>
    <div className="grid grid-cols-2 gap-3"><Field label="Category *"><div className="flex gap-1"><Select value={f.category_id} onChange={(e) => setF({ ...f, category_id: e.target.value })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Button size="sm" variant="secondary" onClick={newCat}>+</Button></div></Field><Field label="Date"><Input type="date" max={localDate()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      <Field label="Description *" className="col-span-2"><Input autoFocus value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field><MoneyInput label="Amount *" value={f.amt} onChange={(v) => setF({ ...f, amt: v })} /><Field label="Paid by"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field><Field label="Supporting notes" className="col-span-2"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div></Modal>);
}
