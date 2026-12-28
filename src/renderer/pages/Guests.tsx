import { useState } from 'react';
import { Plus, Search, Pencil, History } from 'lucide-react';
import { api } from '@/lib/api';
import { useDebounced, useQuery } from '@/lib/hooks';
import { dOnly, naira } from '@/lib/format';
import { useAuth } from '@/lib/providers';
import { Button, Card, DataTable, ErrorBox, Input, Modal, PageHeader, Spinner, StatusBadge, Tabs, Toolbar } from '@/components/ui';
import { CampaignsPanel, GuestStatsPanel, InsightsPanel } from '@/components/Loyalty';
import { GuestForm } from '@/components/pickers';
import { SheetTools } from '@/components/SheetTools';

export function GuestsPage() {
  const { can } = useAuth(); const [q, setQ] = useState(''); const dq = useDebounced(q); const list = useQuery(() => api('guests.search', dq, 200), [dq]);
  const [tab, setTab] = useState('guests'); const [edit, setEdit] = useState<any | null | false>(false); const [hist, setHist] = useState<any>(null);
  return (<div><PageHeader title="Guests" sub="Guest registry and stay history" actions={<><SheetTools entity="guests" label="Guests" onDone={() => void list.reload()} />{can('guests.manage') && <Button onClick={() => setEdit(null)}><Plus className="h-4 w-4" />Register guest</Button>}</>} />
    {(can('guests.stats') || can('loyalty.manage')) && <div className="mb-3"><Tabs value={tab} onChange={setTab} tabs={[{ id: 'guests', label: 'Guests' }, ...(can('guests.stats') ? [{ id: 'insights', label: 'Insights' }] : []), ...(can('loyalty.manage') ? [{ id: 'campaigns', label: 'Loyalty campaigns' }] : [])]} /></div>}
    {tab === 'insights' && can('guests.stats') && <InsightsPanel />}{tab === 'campaigns' && can('loyalty.manage') && <CampaignsPanel />}
    {tab === 'guests' && <Card><Toolbar><div className="relative w-80"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder="Search by name or phone…" value={q} onChange={(e) => setQ(e.target.value)} /></div></Toolbar>
      {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} onRetry={list.reload} /></div> :
        <DataTable rows={list.data ?? []} rowKey={(g: any) => g.id} onRowClick={async (g) => setHist(await api('guests.history', g.id))} columns={[
          { key: 'n', header: 'Name', cell: (g: any) => <span className="font-medium">{g.full_name}</span> }, { key: 'p', header: 'Phone', cell: (g: any) => g.phone || '—' }, { key: 'e', header: 'Email', cell: (g: any) => g.email || '—' },
          ...(can('guests.stats') ? [{ key: 's', header: 'Check-ins', align: 'right' as const, cell: (g: any) => g.stays }, { key: 'l', header: 'Last stay', cell: (g: any) => dOnly(g.last_stay) }] : []),
          { key: 'a', header: '', align: 'right', cell: (g: any) => can('guests.manage') && <button className="text-ink-400 hover:text-lagoon-700" onClick={(e) => { e.stopPropagation(); setEdit(g); }}><Pencil className="h-4 w-4" /></button> }]} />}</Card>}
    <Modal open={edit !== false} onClose={() => setEdit(false)} title={edit ? 'Edit guest' : 'Register guest'}>{edit !== false && <GuestForm initial={edit ?? undefined} onCancel={() => setEdit(false)} onSaved={() => { setEdit(false); void list.reload(); }} />}</Modal>
    <Modal open={!!hist} onClose={() => setHist(null)} width="max-w-3xl" title={hist?.guest.full_name ?? ''} description={[hist?.guest.phone, hist?.guest.email, hist?.guest.address].filter(Boolean).join(' · ')}>
      {hist && <div className="space-y-3">{hist.guest.notes && <p className="rounded bg-brass-50 p-2 text-sm">Notes: {hist.guest.notes}</p>}{can('guests.stats') && <GuestStatsPanel guestId={hist.guest.id} />}<h4 className="flex items-center gap-1.5 text-sm font-semibold"><History className="h-4 w-4" />Stay history</h4>
        <DataTable dense rows={hist.reservations} rowKey={(r: any) => r.id} empty={<p className="text-sm text-ink-500">No stays yet.</p>} columns={[{ key: 'c', header: 'Code', cell: (r: any) => <span className="font-mono text-xs">{r.code}</span> }, { key: 'r', header: 'Room', cell: (r: any) => r.room_number }, { key: 'i', header: 'Arrival', cell: (r: any) => dOnly(r.check_in_date) }, { key: 'o', header: 'Departure', cell: (r: any) => dOnly(r.check_out_date) },
          { key: 's', header: 'Status', cell: (r: any) => <StatusBadge status={r.status} /> }, ...(can('guests.stats') ? [{ key: 'b', header: 'Billed', align: 'right' as const, cell: (r: any) => naira(r.billed_kobo || r.expected_total_kobo) }, { key: 'p', header: 'Paid', align: 'right' as const, cell: (r: any) => naira(r.paid_kobo) }] : [])]} /></div>}</Modal></div>);
}
