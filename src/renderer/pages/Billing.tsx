import { useState } from 'react';
import { Search, Receipt } from 'lucide-react';
import { api } from '@/lib/api';
import { useDebounced, useQuery } from '@/lib/hooks';
import { dOnly, dt, METHOD_LABEL, naira } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { Button, Card, DataTable, ErrorBox, Input, PageHeader, Select, Spinner, StatusBadge, Tabs, Toolbar } from '@/components/ui';
import { InvoiceModal } from '@/components/billing';
import { addDays, localDate } from '@shared/dates';

export function BillingPage() {
  const { can } = useAuth(); const dialogs = useDialogs(); const { run } = useAction(); const [tab, setTab] = useState(can('billing.view') ? 'invoices' : 'payments');
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [outstanding, setOutstanding] = useState(false); const [from, setFrom] = useState(addDays(localDate(), -30)); const [to, setTo] = useState(localDate()); const [method, setMethod] = useState(''); const [open, setOpen] = useState<string | null>(null);
  const inv = useQuery(() => api('billing.invoices', { q: dq || undefined, outstanding }), [dq, outstanding]); const pay = useQuery(() => api('billing.payments', { q: dq || undefined, from, to, method: method || undefined }), [dq, from, to, method]);
  const receipt = async (p: any) => { await run(async () => dialogs.showDoc(await api('documents.receipt', p.id))); };
  const total = (pay.data ?? []).filter((p: any) => p.status === 'completed').reduce((s: number, p: any) => s + p.amount_kobo, 0);
  return (<div><PageHeader title="Billing & Payments" sub="Invoices, receipts and payment history" />
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'invoices', label: 'Invoices', count: inv.data?.length }, { id: 'payments', label: 'Payment history', count: pay.data?.length }]} />
    <Card className="mt-4"><Toolbar><div className="relative w-72"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder={tab === 'invoices' ? 'Invoice, guest or room…' : 'Reference, guest or invoice…'} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {tab === 'invoices' ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={outstanding} onChange={(e) => setOutstanding(e.target.checked)} />Outstanding only</label> : <><Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} /><span className="text-ink-400">to</span><Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
        <Select className="w-40" value={method} onChange={(e) => setMethod(e.target.value)}><option value="">All methods</option>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select><span className="ml-auto text-sm text-ink-500">Collected: <b className="text-ink-900">{naira(total)}</b></span></>}</Toolbar>
      {tab === 'invoices' ? (inv.loading && !inv.data ? <Spinner /> : inv.error ? <div className="p-4"><ErrorBox message={inv.error} onRetry={inv.reload} /></div> : <DataTable rows={inv.data ?? []} rowKey={(r: any) => r.id} onRowClick={(r: any) => setOpen(r.id)} columns={[
        { key: 'n', header: 'Invoice', cell: (r: any) => <span className="font-mono text-xs font-semibold">{r.number}</span> }, { key: 'g', header: 'Guest', cell: (r: any) => r.guest_name }, { key: 'r', header: 'Room', cell: (r: any) => r.room_number || '—' }, { key: 'd', header: 'Issued', cell: (r: any) => dOnly(r.created_at) },
        { key: 't', header: 'Total', align: 'right', cell: (r: any) => naira(r.total_kobo) }, { key: 'p', header: 'Paid', align: 'right', cell: (r: any) => naira(r.paid_kobo) }, { key: 'b', header: 'Balance', align: 'right', cell: (r: any) => <span className={r.balance_kobo > 0 ? 'font-semibold text-danger' : 'text-ok'}>{naira(r.balance_kobo)}</span> }, { key: 's', header: 'Status', cell: (r: any) => <StatusBadge status={r.status} /> }]} />)
        : (pay.loading && !pay.data ? <Spinner /> : pay.error ? <div className="p-4"><ErrorBox message={pay.error} onRetry={pay.reload} /></div> : <DataTable rows={pay.data ?? []} rowKey={(r: any) => r.id} columns={[
          { key: 'r', header: 'Reference', cell: (r: any) => <span className="font-mono text-xs">{r.reference}</span> }, { key: 'd', header: 'Date & time', cell: (r: any) => dt(r.paid_at) }, { key: 'g', header: 'Guest', cell: (r: any) => r.guest_name || 'Walk-in' }, { key: 'i', header: 'Invoice / Order', cell: (r: any) => r.invoice_number || r.order_number || '—' },
          { key: 'm', header: 'Method', cell: (r: any) => METHOD_LABEL[r.method] }, { key: 'a', header: 'Amount', align: 'right', cell: (r: any) => <span className={r.status === 'reversed' ? 'line-through text-ink-400' : 'font-medium'}>{naira(r.amount_kobo)}</span> }, { key: 'b', header: 'Received by', cell: (r: any) => r.received_by_name }, { key: 's', header: 'Status', cell: (r: any) => <StatusBadge status={r.status} /> },
          { key: 'x', header: '', align: 'right', cell: (r: any) => <Button size="sm" variant="ghost" onClick={() => receipt(r)}><Receipt className="h-4 w-4" /></Button> }]} />)}</Card>
    <InvoiceModal invoiceId={open} open={!!open} onClose={() => setOpen(null)} onChanged={() => { void inv.reload(); void pay.reload(); }} /></div>);
}
