import { useEffect, useState } from 'react';
import { Plus, Search, Printer, Pencil, XCircle, LogIn } from 'lucide-react';
import { api } from '@/lib/api';
import { useDebounced, useQuery } from '@/lib/hooks';
import { dOnly, naira } from '@/lib/format';
import { useAction, useAuth, useAuthorized, useDialogs } from '@/lib/providers';
import { DiscountFields, discountOf, discountPayload, discountValid, noDiscount, type DiscountState } from '@/components/billing';
import { Badge, Button, Card, DataTable, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, StatusBadge, Textarea, Toolbar } from '@/components/ui';
import { GuestPicker, MoneyInput, RoomGrid, koboToInput, moneyToKobo } from '@/components/pickers';
import { addDays, diffDays, localDate } from '@shared/dates';

export function ReservationsPage() {
  const { can } = useAuth(); const dialogs = useDialogs(); const { run } = useAction();
  const [status, setStatus] = useState(''); const [q, setQ] = useState(''); const dq = useDebounced(q);
  const list = useQuery(() => api('reservations.list', { status: status || undefined, q: dq || undefined }), [status, dq]); const [form, setForm] = useState<any | null | false>(false);
  const cancel = async (r: any, st: 'cancelled' | 'no_show') => { const reason = await dialogs.prompt({ title: st === 'cancelled' ? 'Cancel reservation' : 'Mark as no-show', label: 'Reason', minLength: 3 }); if (!reason) return; await run(() => api('reservations.cancel', r.id, reason, st), 'Reservation updated.'); void list.reload(); };
  const printIt = async (r: any) => dialogs.showDoc(await api('documents.reservation', r.id));
  const checkIn = async (r: any) => { const res = await run(() => api('stays.checkIn', { reservation_id: r.id }), `Checked in to room ${r.room_number}.`); if (res) void list.reload(); };
  return (<div><PageHeader title="Reservations" sub="Advance bookings and walk-ins" actions={can('reservations.create') && <Button onClick={() => setForm(null)}><Plus className="h-4 w-4" />New reservation</Button>} />
    <Card><Toolbar><div className="relative w-72"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder="Guest, code or room…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Select className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select></Toolbar>
      {list.loading && !list.data ? <Spinner /> : list.error ? <div className="p-4"><ErrorBox message={list.error} onRetry={list.reload} /></div> :
        <DataTable rows={list.data ?? []} rowKey={(r: any) => r.id} columns={[{ key: 'c', header: 'Code', cell: (r: any) => <span className="font-mono text-xs">{r.code}</span> }, { key: 'g', header: 'Guest', cell: (r: any) => <div><div className="font-medium">{r.guest_name}</div><div className="text-xs text-ink-500">{r.guest_phone}</div></div> },
          { key: 'r', header: 'Room', cell: (r: any) => `${r.room_number} · ${r.category_name}` }, { key: 'i', header: 'Check-in', cell: (r: any) => dOnly(r.check_in_date) }, { key: 'o', header: 'Check-out', cell: (r: any) => dOnly(r.check_out_date) }, { key: 'n', header: 'Nights', align: 'right', cell: (r: any) => r.nights },
          { key: 'by', header: 'Booked by', cell: (r: any) => <span className="text-xs text-ink-600">{r.created_by_name ?? '—'}{r.stay_type === 'short_time' && <Badge tone="neutral" className="ml-1">Short</Badge>}</span> },
          { key: 't', header: 'Expected', align: 'right', cell: (r: any) => naira(r.expected_total_kobo) }, { key: 's', header: 'Status', cell: (r: any) => <StatusBadge status={r.status} /> },
          { key: 'x', header: '', align: 'right', cell: (r: any) => <div className="flex justify-end gap-2 text-ink-400"><button title="Print confirmation" className="hover:text-lagoon-700" onClick={() => printIt(r)}><Printer className="h-4 w-4" /></button>
            {['pending', 'confirmed'].includes(r.status) && r.check_in_date <= localDate() && can('stays.checkin') && <button title="Check in" className="hover:text-emerald-700" onClick={() => checkIn(r)}><LogIn className="h-4 w-4" /></button>}
            {['pending', 'confirmed', 'checked_in'].includes(r.status) && can('reservations.edit') && <button title="Edit" className="hover:text-lagoon-700" onClick={() => setForm(r)}><Pencil className="h-4 w-4" /></button>}
            {['pending', 'confirmed'].includes(r.status) && can('reservations.cancel') && <button title="Cancel" className="hover:text-danger" onClick={() => cancel(r, 'cancelled')}><XCircle className="h-4 w-4" /></button>}
            {r.status === 'confirmed' && r.check_in_date < localDate() && can('reservations.cancel') && <button className="text-xs underline hover:text-orange-700" onClick={() => cancel(r, 'no_show')}>No-show</button>}</div> }]} />}</Card>
    {form !== false && <ReservationForm res={form} onClose={() => setForm(false)} onSaved={() => { setForm(false); void list.reload(); }} />}</div>);
}

export function ReservationForm({ res, onClose, onSaved }: { res: any | null; onClose: () => void; onSaved: (r: any) => void }) {
  const { run, busy } = useAction(); const today = localDate(); const editing = !!res; const inStay = res?.status === 'checked_in';
  const [guest, setGuest] = useState<any>(res ? { id: res.guest_id, full_name: res.guest_name, phone: res.guest_phone } : null);
  const [from, setFrom] = useState(res?.check_in_date ?? today); const [to, setTo] = useState(res?.check_out_date ?? addDays(today, 1)); const [room, setRoom] = useState<any>(res ? { id: res.room_id, number: res.room_number } : null);
  const [rooms, setRooms] = useState<any[]>([]); const [adults, setAdults] = useState(String(res?.adults ?? 1)); const [notes, setNotes] = useState(res?.notes ?? ''); const [status, setStatus] = useState(res?.status === 'pending' ? 'pending' : 'confirmed'); const [err, setErr] = useState<string | null>(null);
  const [disc, setDisc] = useState<DiscountState>(res?.discount_kobo ? { on: true, kind: res.discount_kind, val: res.discount_kind === 'percent' ? String(res.discount_value / 100) : koboToInput(res.discount_value), reason: res.discount_reason ?? '' } : noDiscount); const authz = useAuthorized();
  const valid = to > from;
  useEffect(() => { if (!valid) { setRooms([]); return; } api('rooms.availability', { from, to, exclude_reservation_id: res?.id }).then((r) => { setRooms(r); setErr(null); }).catch((e) => setErr(e.message)); }, [from, to, valid, res?.id]);
  const chosen = rooms.find((r) => r.id === room?.id) ?? (res && room?.id === res.room_id ? { ...res, effective_rate_kobo: res.rate_kobo } : null);
  const rateKobo: number | null = res && room?.id === res.room_id ? res.rate_kobo : (chosen?.effective_rate_kobo ?? null); const nights = valid ? diffDays(from, to) : 0; const total = rateKobo != null ? rateKobo * nights : null; const dKobo = discountOf(disc, total) ?? 0; const net = total != null ? total - dKobo : null; const changedDisc = !res || disc.on !== !!res.discount_kobo || (disc.on && (discountOf(disc, total) !== (res.discount_kobo ?? 0) || disc.reason.trim() !== (res.discount_reason ?? '')));
  const submit = async () => {
    const body: any = { guest_id: guest.id, room_id: room.id, check_in_date: from, check_out_date: to, adults: +adults || 1, notes: notes || null };
    const msg = { title: 'Approval needed for the discount', message: 'An owner or manager must approve this discount.' };
    const withDisc = (override?: any) => (changedDisc ? (disc.on ? { discount: discountPayload(disc, total, override) } : editing ? { discount: null } : {}) : {});
    const r = await run(() => authz((override) => editing ? api('reservations.update', res.id, { ...body, ...withDisc(override), status: inStay ? undefined : status }) : api('reservations.create', { ...body, ...withDisc(override), status }), msg), editing ? 'Reservation updated.' : 'Reservation created.'); if (r) onSaved(r);
  };
  return (<Modal open onClose={onClose} width="max-w-2xl" title={editing ? `Edit reservation ${res.code}` : 'New reservation'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!guest || !room || !valid || !discountValid(disc, total)} onClick={submit}>{editing ? 'Save changes' : 'Create reservation'}</Button></>}>
    <div className="space-y-4"><Field label="Guest *">{editing ? <div className="rounded-md bg-ink-50 px-3 py-2 text-sm font-medium">{guest?.full_name}</div> : <GuestPicker value={guest} onChange={setGuest} />}</Field>
      <div className="grid grid-cols-2 gap-3"><Field label="Check-in date *"><Input type="date" disabled={inStay} min={editing ? undefined : today} value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Expected check-out *" error={!valid ? 'Must be after check-in' : null}><Input type="date" min={addDays(from, 1)} value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>
      {err && <ErrorBox message={err} />}<Field label={`Room * ${valid ? `(${rooms.length} available)` : ''}`}>{inStay ? <div className="rounded-md bg-ink-50 px-3 py-2 text-sm">Room {res.room_number}</div> : <RoomGrid rooms={rooms} value={room?.id ?? null} onChange={setRoom} />}</Field>
      <div className="grid grid-cols-3 gap-3"><Field label="Rate per night" hint="Set by the room. It cannot be changed here; use a discount on the bill."><div className="rounded-md bg-ink-50 px-3 py-2 text-right text-sm font-semibold tabular-nums">{rateKobo != null ? naira(rateKobo) : '—'}</div></Field><Field label="Guests"><Input type="number" min={1} value={adults} onChange={(e) => setAdults(e.target.value)} /></Field>
        {!inStay && <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="confirmed">Confirmed</option><option value="pending">Pending</option></Select></Field>}</div>
      <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <DiscountFields value={disc} onChange={setDisc} total={total} />
      <div className="rounded-md bg-lagoon-50 px-4 py-3"><div className="flex items-center justify-between"><span className="text-sm text-lagoon-900">{nights} night{nights === 1 ? '' : 's'} × {rateKobo != null ? naira(rateKobo) : '—'}</span><span className="tabular-nums text-lagoon-900">{total != null ? naira(total) : '—'}</span></div>
        {dKobo > 0 && <div className="flex items-center justify-between text-sm text-lagoon-900"><span>Discount</span><span className="tabular-nums">-{naira(dKobo)}</span></div>}
        <div className="mt-1 flex items-center justify-between border-t border-lagoon-200 pt-1"><span className="text-sm font-medium text-lagoon-900">To pay</span><span className="text-lg font-semibold tabular-nums text-lagoon-900">{net != null ? naira(net) : '—'}</span></div></div></div></Modal>);
}
