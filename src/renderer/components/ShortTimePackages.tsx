import { useState } from 'react';
import { Clock, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { naira } from '@/lib/format';
import { lenText } from '@shared/duration';
import { useAction } from '@/lib/providers';
import { Badge, Button, DataTable, Empty, ErrorBox, Field, Input, Modal, Select, Spinner } from './ui';
import { MoneyInput, moneyToKobo, koboToInput } from './pickers';

function PackageForm({ item, onClose, onSaved }: { item: any | null; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const cats = useQuery(() => api('categories.list'), []); const rooms = useQuery(() => api('rooms.list'), []);
  const [f, setF] = useState<any>({ name: item?.name ?? '', category_id: item?.category_id ?? '', room_id: item?.room_id ?? '', hours: item ? String(item.minutes / 60) : '3', price: item ? koboToInput(item.price_kobo) : '', extra: item?.extra_hour_kobo ? koboToInput(item.extra_hour_kobo) : '', active: item ? !!item.is_active : true });
  const category = f.category_id || cats.data?.[0]?.id || ''; const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const minutes = Math.round(parseFloat(f.hours) * 60), price = moneyToKobo(f.price); const okHours = Number.isFinite(minutes) && minutes >= 60 && minutes <= 720;
  const roomOptions = (rooms.data ?? []).filter((r: any) => r.category_id === category);
  const save = async () => { const r = await run(() => api('shorttime.save', { id: item?.id, name: f.name, category_id: category, room_id: f.room_id || null, minutes, price_kobo: price, extra_hour_kobo: moneyToKobo(f.extra) || 0, is_active: !!f.active }), 'Package saved.'); if (r) onSaved(); };
  return (<Modal open onClose={onClose} width="max-w-lg" title={item ? 'Edit short-time package' : 'New short-time package'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={f.name.trim().length < 2 || !okHours || !price || price <= 0 || !category} onClick={save}>Save</Button></>}>
    <div className="grid grid-cols-2 gap-3"><Field label="Name *" className="col-span-2"><Input autoFocus value={f.name} onChange={set('name')} placeholder="e.g. 3 hours" /></Field>
      <Field label="Room category *"><Select value={category} onChange={(e) => setF({ ...f, category_id: e.target.value, room_id: '' })}>{(cats.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label="Room" hint="Leave on “Any room” to cover the whole category."><Select value={f.room_id} onChange={set('room_id')}><option value="">Any room in the category</option>{roomOptions.map((r: any) => <option key={r.id} value={r.id}>Room {r.number}</option>)}</Select></Field>
      <Field label="Hours *" hint="At least 1 hour, up to 12. Half hours are fine." error={!okHours ? 'Between 1 and 12 hours' : null}><Input type="number" step="0.5" min={1} max={12} value={f.hours} onChange={set('hours')} /></Field>
      <MoneyInput label="Price *" value={f.price} onChange={(v) => setF({ ...f, price: v })} />
      <MoneyInput label="Each extra hour (optional)" value={f.extra} onChange={(v) => setF({ ...f, extra: v })} />
      <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Available</label></div>
    <p className="mt-3 text-xs text-ink-500">The time counts from the moment of check-in. Nobody can change the price at check-in; only a discount can be given. If a guest stays past the end (after 10 minutes of grace), each extra hour started is added at the extra-hour price. Leave it empty to add no charge. With an extra-hour price set, reception can also choose a longer time at check-in (for example 3 hours from a 2-hour package) or extend the guest later, and the price is worked out from this amount.</p>
  </Modal>);
}

export function ShortTimePackagesDialog({ onClose }: { onClose: () => void }) {
  const q = useQuery(() => api('shorttime.packages', true), []); const [edit, setEdit] = useState<any | null | false>(false); const rows: any[] = q.data ?? [];
  return (<Modal open onClose={onClose} width="max-w-3xl" title="Short-time packages" description="For walk-in guests who take a room for a few hours. Set by the owner or a manager." footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button onClick={() => setEdit(null)}><Plus className="h-4 w-4" />New package</Button></>}>
    {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorBox message={q.error} onRetry={q.reload} /> : <DataTable rows={rows} rowKey={(p: any) => p.id} empty={<Empty title="No short-time packages yet" hint="Example: Standard room, 3 hours, ₦6,000." />} columns={[
      { key: 'n', header: 'Package', cell: (p: any) => <span className="flex items-center gap-1.5 font-medium"><Clock className="h-4 w-4 text-ink-400" />{p.name}</span> },
      { key: 'c', header: 'Room', cell: (p: any) => <span>{p.category_name}{p.room_number ? ` · Room ${p.room_number}` : ' · any room'}</span> }, { key: 'h', header: 'Time', cell: (p: any) => lenText(p.minutes) },
      { key: 'p', header: 'Price', align: 'right', cell: (p: any) => naira(p.price_kobo) }, { key: 'x', header: 'Extra hour', align: 'right', cell: (p: any) => (p.extra_hour_kobo ? naira(p.extra_hour_kobo) : '—') },
      { key: 's', header: '', cell: (p: any) => <Badge tone={p.is_active ? 'ok' : 'neutral'}>{p.is_active ? 'On' : 'Off'}</Badge> }, { key: 'e', header: '', align: 'right', cell: (p: any) => <button className="text-ink-400 hover:text-lagoon-700" onClick={() => setEdit(p)}><Pencil className="h-4 w-4" /></button> }]} />}
    {edit !== false && <PackageForm item={edit} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void q.reload(); }} />}</Modal>);
}
