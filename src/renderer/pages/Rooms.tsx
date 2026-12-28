import { useState } from 'react';
import { Plus, Pencil, Archive, BedDouble, Tags, Clock } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { naira } from '@/lib/format';
import { useAction, useAuth, useDialogs } from '@/lib/providers';
import { SheetTools } from '@/components/SheetTools';
import { ShortTimePackagesDialog } from '@/components/ShortTimePackages';
import { Button, Card, CardHeader, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, StatusBadge, Tabs, Textarea, Empty, cn } from '@/components/ui';
import { MoneyInput, moneyToKobo, koboToInput } from '@/components/pickers';

const STATUSES = ['available', 'occupied', 'reserved', 'dirty', 'maintenance'];

export function RoomsPage() {
  const { can } = useAuth(); const manage = can('rooms.manage'); const [tab, setTab] = useState('rooms'); const [status, setStatus] = useState(''); const [view, setView] = useState<'grid' | 'table'>('grid');
  const rooms = useQuery(() => api('rooms.list', status ? { status } : {}), [status]); const cats = useQuery(() => api('categories.list'), []);
  const [stp, setStp] = useState(false); const [roomEdit, setRoomEdit] = useState<any | null | false>(false); const [catEdit, setCatEdit] = useState<any | null | false>(false);
  const dialogs = useDialogs(); const { run } = useAction();
  const archive = async (kind: 'room' | 'cat', row: any) => { if (!(await dialogs.confirm({ title: `Archive ${kind === 'room' ? 'room ' + row.number : row.name}?`, message: 'It will be hidden from lists. Existing history is kept.', danger: true, confirmLabel: 'Archive' }))) return;
    await run(() => api(kind === 'room' ? 'rooms.archive' : 'categories.archive', row.id), 'Archived.'); void rooms.reload(); void cats.reload(); };
  const counts = (rooms.data ?? []).reduce((m: any, r: any) => ({ ...m, [r.display_status]: (m[r.display_status] ?? 0) + 1 }), {});
  return (<div><PageHeader title="Rooms" sub="Room inventory, categories and pricing" actions={<><SheetTools entity="rooms" label="Rooms" />{can('shorttime.manage') && <Button variant="secondary" onClick={() => setStp(true)}><Clock className="h-4 w-4" />Short-time</Button>}{manage && <><Button variant="secondary" onClick={() => setCatEdit(null)}><Tags className="h-4 w-4" />New category</Button><Button onClick={() => setRoomEdit(null)}><Plus className="h-4 w-4" />New room</Button></>}</>} />
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'rooms', label: 'Rooms', count: rooms.data?.length }, { id: 'cats', label: 'Categories & pricing', count: cats.data?.length }]} />
    {tab === 'rooms' ? (<div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2"><button onClick={() => setStatus('')} className={cn('rounded-full border px-3 py-1 text-xs font-medium', !status ? 'border-lagoon-600 bg-lagoon-700 text-white' : 'border-ink-200 bg-white')}>All</button>
        {STATUSES.map((s) => <button key={s} onClick={() => setStatus(s)} className={cn('rounded-full border px-3 py-1 text-xs font-medium capitalize', status === s ? 'border-lagoon-600 bg-lagoon-700 text-white' : 'border-ink-200 bg-white')}>{s} {counts[s] ? `(${counts[s]})` : ''}</button>)}
        <div className="ml-auto flex gap-1"><Button size="sm" variant={view === 'grid' ? 'primary' : 'secondary'} onClick={() => setView('grid')}>Grid</Button><Button size="sm" variant={view === 'table' ? 'primary' : 'secondary'} onClick={() => setView('table')}>Table</Button></div></div>
      {rooms.loading && !rooms.data ? <Spinner /> : rooms.error ? <ErrorBox message={rooms.error} onRetry={rooms.reload} /> : !rooms.data?.length ? <Card><Empty title="No rooms yet" hint={manage ? 'Create a category with a price, then add rooms.' : undefined} /></Card> :
        view === 'grid' ? <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">{rooms.data.map((r: any) => (
          <Card key={r.id} className={cn('p-3', r.display_status === 'occupied' && 'border-lagoon-200', r.display_status === 'maintenance' && 'border-red-200')}><div className="flex items-start justify-between"><div className="flex items-center gap-1.5 text-lg font-semibold"><BedDouble className="h-4 w-4 text-ink-400" />{r.number}</div><StatusBadge status={r.display_status} /></div>
            <div className="mt-1 text-xs text-ink-500">{r.category_name}{r.floor ? ` · Floor ${r.floor}` : ''}</div><div className="mt-1 text-sm font-medium tabular-nums">{naira(r.effective_rate_kobo)}<span className="text-xs font-normal text-ink-400"> /night</span></div>
            {r.guest_name && <div className="mt-1 truncate text-xs text-lagoon-800">{r.guest_name} · until {r.stay_until}</div>}
            {manage && <div className="mt-2 flex justify-end gap-2 text-ink-400"><button title="Edit" className="hover:text-lagoon-700" onClick={() => setRoomEdit(r)}><Pencil className="h-4 w-4" /></button><button title="Archive" className="hover:text-danger" onClick={() => archive('room', r)}><Archive className="h-4 w-4" /></button></div>}</Card>))}</div> :
        <Card><DataTable rows={rooms.data} rowKey={(r: any) => r.id} columns={[{ key: 'n', header: 'Room', cell: (r: any) => <b>{r.number}</b> }, { key: 'c', header: 'Category', cell: (r: any) => r.category_name }, { key: 'f', header: 'Floor', cell: (r: any) => r.floor || '—' }, { key: 'r', header: 'Rate / night', align: 'right', cell: (r: any) => naira(r.effective_rate_kobo) },
          { key: 's', header: 'Status', cell: (r: any) => <StatusBadge status={r.display_status} /> }, { key: 'g', header: 'Guest', cell: (r: any) => r.guest_name || '—' },
          { key: 'x', header: '', align: 'right', cell: (r: any) => manage && <div className="flex justify-end gap-3 text-ink-400"><button className="hover:text-lagoon-700" onClick={() => setRoomEdit(r)}><Pencil className="h-4 w-4" /></button><button className="hover:text-danger" onClick={() => archive('room', r)}><Archive className="h-4 w-4" /></button></div> }]} /></Card>}
    </div>) : (<Card className="mt-4"><CardHeader title="Room categories" sub="The category price is the default nightly rate. A room can override it." />
      <DataTable rows={cats.data ?? []} rowKey={(c: any) => c.id} columns={[{ key: 'n', header: 'Category', cell: (c: any) => <b>{c.name}</b> }, { key: 'd', header: 'Description', cell: (c: any) => c.description || '—' }, { key: 'cap', header: 'Sleeps', align: 'right', cell: (c: any) => c.capacity }, { key: 'rc', header: 'Rooms', align: 'right', cell: (c: any) => c.room_count }, { key: 'p', header: 'Rate / night', align: 'right', cell: (c: any) => naira(c.base_rate_kobo) },
        { key: 'x', header: '', align: 'right', cell: (c: any) => manage && <div className="flex justify-end gap-3 text-ink-400"><button className="hover:text-lagoon-700" onClick={() => setCatEdit(c)}><Pencil className="h-4 w-4" /></button><button className="hover:text-danger" onClick={() => archive('cat', c)}><Archive className="h-4 w-4" /></button></div> }]} /></Card>)}
    {roomEdit !== false && <RoomForm room={roomEdit} cats={cats.data ?? []} onClose={() => setRoomEdit(false)} onSaved={() => { setRoomEdit(false); void rooms.reload(); void cats.reload(); }} />}
    {catEdit !== false && <CatForm cat={catEdit} onClose={() => setCatEdit(false)} onSaved={() => { setCatEdit(false); void cats.reload(); void rooms.reload(); }} />}
  {stp && <ShortTimePackagesDialog onClose={() => setStp(false)} />}</div>);
}

function RoomForm({ room, cats, onClose, onSaved }: { room: any | null; cats: any[]; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const [f, setF] = useState({ number: room?.number ?? '', category_id: room?.category_id ?? cats[0]?.id ?? '', floor: room?.floor ?? '', description: room?.description ?? '', notes: room?.notes ?? '', rate: koboToInput(room?.rate_kobo) });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value }); const cat = cats.find((c) => c.id === f.category_id); const rate = moneyToKobo(f.rate);
  return (<Modal open onClose={onClose} title={room ? `Edit room ${room.number}` : 'New room'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.number.trim() || !f.category_id || (f.rate !== '' && rate == null)} onClick={async () => { const r = await run(() => api('rooms.save', { id: room?.id, number: f.number, category_id: f.category_id, floor: f.floor || null, description: f.description || null, notes: f.notes || null, rate_kobo: f.rate === '' ? null : rate }), 'Room saved.'); if (r) onSaved(); }}>Save room</Button></>}>
    {cats.length === 0 ? <p className="text-sm text-ink-600">Create a room category first.</p> : <div className="grid grid-cols-2 gap-3"><Field label="Room number *"><Input autoFocus value={f.number} onChange={set('number')} /></Field><Field label="Floor"><Input value={f.floor} onChange={set('floor')} /></Field>
      <Field label="Category *"><Select value={f.category_id} onChange={set('category_id')}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <MoneyInput label="Custom rate (optional)" value={f.rate} onChange={(v) => setF({ ...f, rate: v })} placeholder={cat ? koboToInput(cat.base_rate_kobo) : ''} />
      <Field label="Description" className="col-span-2"><Textarea value={f.description} onChange={set('description')} /></Field></div>}</Modal>);
}
function CatForm({ cat, onClose, onSaved }: { cat: any | null; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const [f, setF] = useState({ name: cat?.name ?? '', description: cat?.description ?? '', capacity: String(cat?.capacity ?? 2), rate: koboToInput(cat?.base_rate_kobo) }); const rate = moneyToKobo(f.rate);
  return (<Modal open onClose={onClose} width="max-w-md" title={cat ? 'Edit category' : 'New category'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.name.trim() || rate == null} onClick={async () => { const r = await run(() => api('categories.save', { id: cat?.id, name: f.name, description: f.description || null, capacity: +f.capacity, base_rate_kobo: rate }), 'Category saved.'); if (r) onSaved(); }}>Save</Button></>}>
    <div className="space-y-3"><Field label="Name *"><Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><div className="grid grid-cols-2 gap-3"><MoneyInput label="Rate per night *" value={f.rate} onChange={(v) => setF({ ...f, rate: v })} /><Field label="Sleeps"><Input type="number" min={1} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field></div>
      <Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div></Modal>);
}
