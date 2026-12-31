import { useState } from 'react';
import { Gift, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { dOnly, naira } from '@/lib/format';
import { useAction, useAuth, useAuthorized } from '@/lib/providers';
import { Badge, Button, Card, DataTable, Empty, ErrorBox, Field, Input, Modal, Select, Spinner, Money, Stat } from './ui';
import { MoneyInput, moneyToKobo, koboToInput } from './pickers';

const benefit = (c: any) => (c.kind === 'percent' ? `${c.value}% off` : `${naira(c.value)} off`) + (c.applies_to === 'room' ? ' the room charge' : ' the bill');

/** On an open bill: the campaigns this guest qualifies for. Reception can pick one, but an owner or manager must approve it with their password. */
export function LoyaltyOfferDialog({ invoiceId, onClose, onApplied }: { invoiceId: string; onClose: () => void; onApplied: () => void }) {
  const { can } = useAuth(); const authz = useAuthorized(); const { run, busy } = useAction(); const q = useQuery(() => api('loyalty.eligible', invoiceId), [invoiceId]);
  const rows: any[] = q.data ?? []; const direct = can('billing.discount');
  const apply = async (c: any) => { const r = await run(() => authz((override) => api('loyalty.apply', { invoice_id: invoiceId, campaign_id: c.id, override }), { title: 'Approval needed', message: 'Loyalty discounts must be approved by the owner or a manager. They enter their own username and password.' }), `${c.name} applied.`); if (r) { onApplied(); onClose(); } };
  return (<Modal open onClose={onClose} width="max-w-xl" title="Loyalty offers" description={direct ? 'Offers this guest qualifies for.' : 'Pick an offer. The owner or a manager will be asked to approve it.'} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
    {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorBox message={q.error} onRetry={q.reload} /> : !rows.length ? <Empty title="No loyalty campaigns yet" hint="The owner or a manager can create them under Guests → Loyalty campaigns." /> :
      <div className="space-y-2">{rows.map((c) => (<div key={c.id} className={`flex items-center gap-3 rounded-lg border p-3 ${c.eligible ? 'border-lagoon-200 bg-white' : 'border-ink-200 bg-ink-50/60 opacity-80'}`}>
        <Gift className={`h-5 w-5 ${c.eligible ? 'text-lagoon-600' : 'text-ink-400'}`} /><div className="flex-1"><div className="font-medium">{c.name}</div><div className="text-xs text-ink-500">{benefit(c)}{c.description ? ` · ${c.description}` : ''}</div>{!c.eligible && <div className="mt-0.5 text-xs text-warn">{c.reasons[0]}</div>}</div>
        {c.eligible ? <><span className="text-sm font-semibold tabular-nums">-{naira(c.amount_kobo)}</span><Button size="sm" loading={busy} onClick={() => apply(c)}>Apply</Button></> : <Badge tone="neutral">Not eligible</Badge>}</div>))}</div>}
  </Modal>);
}

const blank = { name: '', description: '', kind: 'percent', value: '10', fixed: '', applies_to: 'all', min_stays: '0', min_nights: '0', min_spend: '', max_discount: '', max_uses: '', starts_on: '', ends_on: '', is_active: true };
function CampaignForm({ item, onClose, onSaved }: { item: any | null; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [f, setF] = useState<any>(item ? { name: item.name, description: item.description ?? '', kind: item.kind, value: item.kind === 'percent' ? String(item.value) : '', fixed: item.kind === 'fixed' ? koboToInput(item.value) : '', applies_to: item.applies_to, min_stays: String(item.min_stays), min_nights: String(item.min_nights), min_spend: item.min_spend_kobo ? koboToInput(item.min_spend_kobo) : '', max_discount: item.max_discount_kobo ? koboToInput(item.max_discount_kobo) : '', max_uses: item.max_uses_per_guest ? String(item.max_uses_per_guest) : '', starts_on: item.starts_on ?? '', ends_on: item.ends_on ?? '', is_active: !!item.is_active } : blank);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const value = f.kind === 'percent' ? parseInt(f.value, 10) : moneyToKobo(f.fixed); const valid = f.name.trim().length >= 2 && !!value && value > 0 && (f.kind !== 'percent' || value <= 100);
  const save = async () => {
    const r = await run(() => api('loyalty.save', { id: item?.id, name: f.name, description: f.description || null, kind: f.kind, value, applies_to: f.applies_to, min_stays: parseInt(f.min_stays, 10) || 0, min_nights: parseInt(f.min_nights, 10) || 0, min_spend_kobo: moneyToKobo(f.min_spend) || 0, max_discount_kobo: moneyToKobo(f.max_discount) || null, max_uses_per_guest: parseInt(f.max_uses, 10) || null, starts_on: f.starts_on || null, ends_on: f.ends_on || null, is_active: !!f.is_active }), 'Campaign saved.'); if (r) onSaved();
  };
  return (<Modal open onClose={onClose} width="max-w-xl" title={item ? 'Edit campaign' : 'New loyalty campaign'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!valid} onClick={save}>Save</Button></>}>
    <div className="grid grid-cols-2 gap-3"><Field label="Name *" className="col-span-2"><Input autoFocus value={f.name} onChange={set('name')} placeholder="e.g. Returning guest 10%" /></Field>
      <Field label="Description" className="col-span-2"><Input value={f.description} onChange={set('description')} placeholder="Shown to reception (optional)" /></Field>
      <Field label="Discount type"><Select value={f.kind} onChange={set('kind')}><option value="percent">Percentage</option><option value="fixed">Fixed amount</option></Select></Field>
      {f.kind === 'percent' ? <Field label="Percent (1–100)"><Input type="number" min={1} max={100} value={f.value} onChange={set('value')} /></Field> : <MoneyInput label="Amount" value={f.fixed} onChange={(v) => setF({ ...f, fixed: v })} />}
      <Field label="Applies to"><Select value={f.applies_to} onChange={set('applies_to')}><option value="all">Whole bill</option><option value="room">Room charges only</option></Select></Field>
      <MoneyInput label="Most it can take off (optional)" value={f.max_discount} onChange={(v) => setF({ ...f, max_discount: v })} />
      <div className="col-span-2 rounded-lg border border-ink-200 bg-ink-50/60 p-3"><div className="mb-2 text-sm font-medium">Who qualifies</div><p className="mb-2 text-xs text-ink-500">Counts earlier, completed stays only. Leave at 0 for no condition.</p>
        <div className="grid grid-cols-3 gap-2"><Field label="Earlier stays"><Input type="number" min={0} value={f.min_stays} onChange={set('min_stays')} /></Field><Field label="Earlier nights"><Input type="number" min={0} value={f.min_nights} onChange={set('min_nights')} /></Field><MoneyInput label="Earlier spend" value={f.min_spend} onChange={(v) => setF({ ...f, min_spend: v })} /></div></div>
      <Field label="Starts (optional)"><Input type="date" value={f.starts_on} onChange={set('starts_on')} /></Field><Field label="Ends (optional)"><Input type="date" value={f.ends_on} onChange={set('ends_on')} /></Field>
      <Field label="Uses per guest (optional)"><Input type="number" min={1} value={f.max_uses} onChange={set('max_uses')} placeholder="unlimited" /></Field>
      <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />Switched on</label></div>
  </Modal>);
}

/** Owner / manager: create and edit campaigns. */
export function CampaignsPanel() {
  const q = useQuery(() => api('loyalty.campaigns', true), []); const [edit, setEdit] = useState<any | null | false>(false); const rows: any[] = q.data ?? [];
  return (<Card><div className="flex items-center justify-between border-b border-ink-100 px-4 py-3"><div><div className="font-semibold">Loyalty campaigns</div><div className="text-xs text-ink-500">Reception can apply these to a bill, but the owner or a manager must approve each one.</div></div><Button onClick={() => setEdit(null)}><Plus className="h-4 w-4" />New campaign</Button></div>
    {q.loading && !q.data ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox message={q.error} onRetry={q.reload} /></div> :
      <DataTable rows={rows} rowKey={(c: any) => c.id} empty={<Empty title="No campaigns yet" hint="Example: 10% off the room for guests with 3 or more earlier stays." />} columns={[
        { key: 'n', header: 'Campaign', cell: (c: any) => <div><div className="font-medium">{c.name}</div>{c.description && <div className="text-xs text-ink-500">{c.description}</div>}</div> },
        { key: 'b', header: 'Benefit', cell: (c: any) => benefit(c) },
        { key: 'w', header: 'Qualifies', cell: (c: any) => [c.min_stays && `${c.min_stays}+ stays`, c.min_nights && `${c.min_nights}+ nights`, c.min_spend_kobo && `${naira(c.min_spend_kobo)}+ spent`].filter(Boolean).join(' · ') || 'Every guest' },
        { key: 'd', header: 'Dates', cell: (c: any) => (c.starts_on || c.ends_on ? `${c.starts_on ? dOnly(c.starts_on) : '…'} – ${c.ends_on ? dOnly(c.ends_on) : '…'}` : 'Always') },
        { key: 'u', header: 'Used', align: 'right', cell: (c: any) => `${c.uses} · ${naira(c.given_kobo)}` }, { key: 's', header: '', cell: (c: any) => <Badge tone={c.is_active ? 'ok' : 'neutral'}>{c.is_active ? 'On' : 'Off'}</Badge> },
        { key: 'e', header: '', align: 'right', cell: (c: any) => <button className="text-ink-400 hover:text-lagoon-700" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /></button> }]} />}
    {edit !== false && <CampaignForm item={edit} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void q.reload(); }} />}</Card>);
}

/** Owner / manager: statistics of the whole guest base. */
export function InsightsPanel() {
  const [days, setDays] = useState('0'); const q = useQuery(() => api('guests.insights', days === '0' ? {} : { days: Number(days) }), [days]); const d = q.data;
  const top = (title: string, rows: any[]) => (<Card><div className="border-b border-ink-100 px-4 py-2.5 font-semibold">{title}</div><DataTable dense rows={rows} rowKey={(g: any) => g.id} empty={<Empty title="No stays recorded yet" />} columns={[
    { key: 'n', header: 'Guest', cell: (g: any) => <span className="font-medium">{g.full_name}</span> }, { key: 't', header: 'Tier', cell: (g: any) => <Badge tone="neutral">{g.tier}</Badge> },
    { key: 'c', header: 'Check-ins', align: 'right', cell: (g: any) => g.check_ins }, { key: 'p', header: 'Paid', align: 'right', cell: (g: any) => naira(g.paid_kobo) }, { key: 'l', header: 'Last stay', cell: (g: any) => dOnly(g.last_stay) }]} /></Card>);
  return (<div className="space-y-4"><div className="flex items-center justify-between"><p className="text-sm text-ink-500">Owner and manager only.</p><Select className="w-44" value={days} onChange={(e) => setDays(e.target.value)}><option value="0">All time</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></Select></div>
    {q.loading && !d ? <Spinner /> : q.error ? <ErrorBox message={q.error} onRetry={q.reload} /> : d && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Stat label="Guests on record" value={d.guests} sub={`${d.new_guests} registered in this period`} /><Stat label="Check-ins" value={d.check_ins} sub={`${d.avg_check_ins_per_guest} per guest who stayed (all time)`} />
        <Stat label="Repeat guests" value={d.repeat_guests} sub={`${d.repeat_rate_percent}% of guests who stayed`} tone="good" /><Stat label="Loyalty discounts" value={<Money kobo={d.loyalty.discount_kobo} />} sub={`${d.loyalty.uses} used by ${d.loyalty.guests} guests`} /></div>
      <Card className="p-4"><div className="mb-2 text-sm font-semibold">Guests by tier</div><div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{d.tiers.map((t: any) => <div key={t.tier} className="rounded-lg border border-ink-200 p-3"><div className="text-xs uppercase text-ink-500">{t.tier}</div><div className="text-xl font-semibold">{t.guests}</div></div>)}</div><p className="mt-2 text-xs text-ink-500">New = no completed stay · Returning 1–2 · Regular 3–5 · Loyal 6 or more.</p></Card>
      <div className="grid gap-4 lg:grid-cols-2">{top('Most frequent guests', d.top_by_stays)}{top('Highest spending guests', d.top_by_spend)}</div>
      {!!d.loyalty.by_campaign.length && <Card><div className="border-b border-ink-100 px-4 py-2.5 font-semibold">Campaign results</div><DataTable dense rows={d.loyalty.by_campaign} rowKey={(c: any) => c.name} columns={[{ key: 'n', header: 'Campaign', cell: (c: any) => c.name }, { key: 'u', header: 'Times used', align: 'right', cell: (c: any) => c.uses }, { key: 't', header: 'Discount given', align: 'right', cell: (c: any) => naira(c.total_kobo) }]} /></Card>}</>}</div>);
}

/** One guest's numbers (owner / manager). */
export function GuestStatsPanel({ guestId }: { guestId: string }) {
  const q = useQuery(() => api('guests.stats', guestId), [guestId]); const s = q.data;
  if (q.loading && !s) return <Spinner />; if (q.error || !s) return null;
  const cell = (l: string, v: React.ReactNode) => <div className="rounded-lg border border-ink-200 p-2.5"><div className="text-[11px] uppercase tracking-wide text-ink-500">{l}</div><div className="text-base font-semibold tabular-nums">{v}</div></div>;
  return (<div><div className="mb-2 flex items-center gap-2"><h4 className="text-sm font-semibold">Guest statistics</h4><Badge tone="neutral">{s.tier}</Badge></div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{cell('Check-ins', s.check_ins)}{cell('Completed stays', s.completed_stays)}{cell('Nights', s.nights)}{cell('Avg nights / stay', s.avg_nights)}
      {cell('Total paid', naira(s.paid_kobo))}{cell('Avg per stay', naira(s.avg_spend_kobo))}{cell('Owing now', naira(s.outstanding_kobo))}{cell('Favourite room type', s.favourite_room_type ?? '—')}
      {cell('First stay', dOnly(s.first_stay))}{cell('Last stay', dOnly(s.last_stay))}{cell('Upcoming', s.upcoming)}{cell('Cancelled / no-show', `${s.cancellations} / ${s.no_shows}`)}
      {cell('Discounts received', `${naira(s.discounts_kobo)} (${s.discounts_count})`)}{cell('Loyalty offers used', `${s.loyalty_uses} · ${naira(s.loyalty_kobo)}`)}</div></div>);
}
