import { useEffect, useRef, useState } from 'react';
import { Search, UserPlus, Check, Upload, Image as ImageIcon } from 'lucide-react';
import { shrinkImage } from '@/lib/image';
import { api, errMsg } from '@/lib/api';
import { useDebounced } from '@/lib/hooks';
import { Button, Field, Input, Modal, Select, cn } from './ui';
import { koboToInput, parseNaira } from '@/lib/format';
import { useAuth, useToast } from '@/lib/providers';

export function MoneyInput({ value, onChange, label, error, disabled, placeholder }: { value: string; onChange: (v: string) => void; label: string; error?: string | null; disabled?: boolean; placeholder?: string }) {
  return <Field label={label} error={error}><div className="relative"><span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">₦</span>
    <Input className="pl-7 text-right tabular-nums" inputMode="decimal" value={value} disabled={disabled} placeholder={placeholder ?? '0.00'} onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ''))} /></div></Field>;
}
export const moneyToKobo = (v: string) => (v.trim() === '' ? null : parseNaira(v));
export { koboToInput };

export function GuestForm({ initial, onSaved, onCancel }: { initial?: any; onSaved: (g: any) => void; onCancel: () => void }) {
  const toast = useToast(); const [f, setF] = useState<any>({ full_name: '', phone: '', email: '', address: '', id_type: '', id_number: '', nationality: '', notes: '', ...(initial ?? {}) }); const [busy, setBusy] = useState(false); const [dup, setDup] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async (force = false) => {
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? null : v])); body.full_name = f.full_name;
      const g = initial?.id ? await api('guests.update', initial.id, body) : await api('guests.create', body, { force });
      toast.ok(initial?.id ? 'Guest updated.' : 'Guest registered.'); onSaved(g);
    } catch (e: any) { if (e.code === 'DUPLICATE_GUEST') setDup(e.details?.existing); else toast.err(errMsg(e)); } finally { setBusy(false); }
  };
  return (<div className="space-y-3">
    {dup && <div className="rounded-md border border-brass-100 bg-brass-50 p-3 text-sm"><p className="font-medium text-brass-600">A guest with this phone number already exists: {dup.full_name}.</p>
      <div className="mt-2 flex gap-2"><Button size="sm" onClick={() => onSaved(dup)}>Use existing guest</Button><Button size="sm" variant="secondary" onClick={() => save(true)}>Create anyway</Button></div></div>}
    <div className="grid grid-cols-2 gap-3">
      <Field label="Full name *" className="col-span-2"><Input autoFocus value={f.full_name} onChange={set('full_name')} /></Field>
      <Field label="Phone"><Input value={f.phone ?? ''} onChange={set('phone')} /></Field><Field label="Email"><Input value={f.email ?? ''} onChange={set('email')} /></Field>
      <Field label="Residential address" className="col-span-2"><Input value={f.address ?? ''} onChange={set('address')} /></Field>
      <Field label="ID type"><Select value={f.id_type ?? ''} onChange={set('id_type')}><option value="">—</option>{['National ID', 'Driver’s licence', 'International passport', 'Voter’s card', 'Other'].map((t) => <option key={t}>{t}</option>)}</Select></Field>
      <Field label="ID number"><Input value={f.id_number ?? ''} onChange={set('id_number')} /></Field>
      <Field label="Nationality"><Input value={f.nationality ?? ''} onChange={set('nationality')} /></Field><Field label="Notes"><Input value={f.notes ?? ''} onChange={set('notes')} /></Field>
    </div>
    <div className="flex justify-end gap-2 pt-1"><Button variant="secondary" onClick={onCancel}>Cancel</Button><Button loading={busy} disabled={f.full_name.trim().length < 2} onClick={() => save()}>{initial?.id ? 'Save changes' : 'Register guest'}</Button></div></div>);
}

export function GuestPicker({ value, onChange }: { value: any | null; onChange: (g: any | null) => void }) {
  const { can } = useAuth(); const [q, setQ] = useState(''); const dq = useDebounced(q); const [list, setList] = useState<any[]>([]); const [adding, setAdding] = useState(false);
  useEffect(() => { if (value) return; api('guests.search', dq, 8).then(setList).catch(() => setList([])); }, [dq, value]);
  if (value) return (<div className="flex items-center justify-between rounded-md border border-lagoon-200 bg-lagoon-50 px-3 py-2"><div><div className="text-sm font-medium text-lagoon-900">{value.full_name}</div><div className="text-xs text-ink-500">{value.phone || 'No phone'}</div></div><Button size="sm" variant="ghost" onClick={() => onChange(null)}>Change</Button></div>);
  return (<div className="space-y-2"><div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder="Search guest by name or phone…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <div className="max-h-44 overflow-y-auto rounded-md border border-ink-200">{list.length === 0 && <div className="px-3 py-3 text-sm text-ink-500">No guests found.</div>}
      {list.map((g) => <button key={g.id} onClick={() => onChange(g)} className="flex w-full items-center justify-between border-b border-ink-100 px-3 py-2 text-left last:border-0 hover:bg-lagoon-50"><span className="text-sm font-medium">{g.full_name}</span><span className="text-xs text-ink-500">{g.phone}</span></button>)}</div>
    {can('guests.manage') && <Button variant="secondary" size="sm" onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" />Register new guest</Button>}
    <Modal open={adding} onClose={() => setAdding(false)} title="Register guest"><GuestForm onCancel={() => setAdding(false)} onSaved={(g) => { setAdding(false); onChange(g); }} /></Modal></div>);
}

export function RoomGrid({ rooms, value, onChange }: { rooms: any[]; value: string | null; onChange: (r: any) => void }) {
  if (!rooms.length) return <p className="rounded-md border border-dashed border-ink-200 p-4 text-center text-sm text-ink-500">No rooms are available for these dates.</p>;
  return (<div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">{rooms.map((r) => (
    <button key={r.id} onClick={() => onChange(r)} className={cn('relative rounded-md border p-2 text-left transition', value === r.id ? 'border-lagoon-600 bg-lagoon-50 ring-2 ring-lagoon-200' : 'border-ink-200 hover:border-lagoon-400')}>
      {value === r.id && <Check className="absolute right-1.5 top-1.5 h-3.5 w-3.5 text-lagoon-700" />}<div className="text-sm font-semibold">{r.number}</div><div className="text-[11px] text-ink-500">{r.category_name}</div>
      <div className={cn('mt-1 text-[10px] font-semibold uppercase', r.display_status === 'dirty' ? 'text-orange-600' : 'text-emerald-700')}>{r.display_status === 'dirty' ? 'Needs cleaning' : 'Clean'}</div></button>))}</div>);
}
void errMsg; void Modal;

export function Avatar({ name, src, size = 36, className = '' }: { name: string; src?: string | null; size?: number; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
  return src ? <img src={src} alt="" style={{ width: size, height: size }} className={`shrink-0 rounded-full object-cover ${className}`} />
    : <span style={{ width: size, height: size, fontSize: size * 0.38 }} className={`flex shrink-0 items-center justify-center rounded-full bg-lagoon-700 font-semibold text-white ${className}`}>{initials}</span>;
}

/** Picture chooser: shows the current picture, lets the user pick a new one (resized automatically) or remove it. */
export function ImagePicker({ value, onChange, label = 'Picture', shape = 'square', name = '' }: { value: string | null; onChange: (v: string | null) => void; label?: string; shape?: 'square' | 'round'; name?: string }) {
  const ref = useRef<HTMLInputElement>(null); const toast = useToast();
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; try { onChange(await shrinkImage(f, shape === 'round' ? 256 : 480)); } catch (err: any) { toast.err(err.message ?? 'Could not use that picture.'); } };
  return (<div className="flex items-center gap-3"><div className={`flex h-20 w-20 items-center justify-center overflow-hidden border border-dashed border-ink-300 bg-ink-50 ${shape === 'round' ? 'rounded-full' : 'rounded-lg'}`}>
      {value ? <img src={value} alt="" className="h-full w-full object-cover" /> : shape === 'round' ? <Avatar name={name || '?'} size={80} /> : <ImageIcon className="h-6 w-6 text-ink-300" />}</div>
    <div className="space-y-1"><div className="text-xs font-medium text-ink-600">{label}</div><input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={pick} />
      <div className="flex gap-2"><Button type="button" size="sm" variant="secondary" onClick={() => ref.current?.click()}><Upload className="h-4 w-4" />{value ? 'Change' : 'Upload'}</Button>{value && <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>Remove</Button>}</div></div></div>);
}
