import { useState } from 'react';
import { Plus, Pencil } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { koboToInput, moneyToKobo } from '@/components/pickers';
import { useAction } from '@/lib/providers';
import { Badge, Button, Card, DataTable, Empty, Input, Field, Modal, Spinner, Tabs } from '@/components/ui';
import { naira } from '@/lib/format';

/** Owner/manager: create price categories (VIP, Club, Open bar…) and set what each menu item costs in each one. */
export function PriceCategoriesDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState('prices'); const cats = useQuery(() => api('price.categories', true), []); const matrix = useQuery(() => api('price.matrix'), []);
  const locs = useQuery(() => api('inv.locations', {}), []); const { run, busy } = useAction(); const [edit, setEdit] = useState<any | false>(false); const [q, setQ] = useState('');
  const refresh = () => { void cats.reload(); void matrix.reload(); onChanged(); };
  const saveCat = async () => { if (await run(() => api('price.saveCategory', { id: edit.id, name: edit.name, description: edit.description || null, location_id: edit.location_id || null, is_active: edit.is_active !== 0 && edit.is_active !== false }), 'Saved.')) { setEdit(false); refresh(); } };
  const m = matrix.data; const items = (m?.items ?? []).filter((i: any) => !q || i.name.toLowerCase().includes(q.toLowerCase()) || i.category.toLowerCase().includes(q.toLowerCase()));
  return (<Modal open onClose={onClose} width="max-w-4xl" title="Price categories" description="One menu item, different prices: e.g. a Pepsi at ₦1,200 for VIP, ₦1,500 for Club and ₦1,000 for Open bar. An empty price means the normal price.">
    <Tabs value={tab} onChange={setTab} tabs={[{ id: 'prices', label: 'Prices per item' }, { id: 'cats', label: 'Categories', count: cats.data?.filter((c: any) => c.is_active).length }]} />
    <div className="mt-3">{tab === 'cats' ? <div className="space-y-3"><div className="flex justify-end"><Button size="sm" onClick={() => setEdit({ name: '', description: '' })}><Plus className="h-4 w-4" />New category</Button></div>
      <Card><DataTable dense rows={cats.data ?? []} rowKey={(c: any) => c.id} empty={<Empty title="No price categories yet" hint="Add one, such as VIP, Club or Open bar." />} columns={[{ key: 'n', header: 'Name', cell: (c: any) => <b>{c.name}</b> }, { key: 'd', header: 'Description', cell: (c: any) => c.description || '—' }, { key: 's', header: '', cell: (c: any) => (c.is_active ? '' : <Badge tone="inactive">Hidden</Badge>) },
        { key: 'e', header: '', align: 'right', cell: (c: any) => <button className="text-ink-400 hover:text-ink-800" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /></button> }]} /></Card></div>
      : matrix.loading && !m ? <Spinner /> : !m?.categories.length ? <Empty title="Create a price category first" hint="Use the Categories tab, then come back to enter prices." action={<Button size="sm" onClick={() => { setTab('cats'); setEdit({ name: '', description: '' }); }}>New category</Button>} /> :
      <div className="space-y-2"><Input className="w-64" placeholder="Search items…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-[52vh] overflow-auto rounded-md border border-ink-200"><table className="w-full text-sm"><thead className="sticky top-0 bg-ink-50 text-left text-[11px] uppercase tracking-wide text-ink-500"><tr><th className="px-3 py-2">Item</th><th className="px-3 py-2 text-right">Normal</th>{m.categories.map((c: any) => <th key={c.id} className="px-3 py-2 text-right">{c.name}</th>)}</tr></thead>
          <tbody>{items.map((i: any) => <tr key={i.id} className="border-t border-ink-100"><td className="px-3 py-1.5"><div className="font-medium">{i.name}</div><div className="text-[11px] text-ink-400">{i.category}</div></td><td className="px-3 py-1.5 text-right tabular-nums text-ink-600">{naira(i.price_kobo)}</td>
            {m.categories.map((c: any) => <td key={c.id} className="px-2 py-1"><PriceCell key={`${i.id}-${c.id}-${i.prices[c.id] ?? ''}`} value={i.prices[c.id]} placeholder={koboToInput(i.price_kobo)} onSave={async (k) => { const r = await run(() => api('price.setPrice', { menu_item_id: i.id, price_category_id: c.id, price_kobo: k })); if (r) { await matrix.reload(); onChanged(); } }} /></td>)}</tr>)}</tbody></table></div>
        <p className="text-xs text-ink-400">Type a price and press Tab or Enter to save it. Clear the box to go back to the normal price. Bills already open keep the price they were added at.</p></div>}</div>
    {edit !== false && <Modal open onClose={() => setEdit(false)} width="max-w-sm" title={edit.id ? 'Edit price category' : 'New price category'} footer={<><Button variant="secondary" onClick={() => setEdit(false)}>Cancel</Button><Button loading={busy} disabled={!edit.name.trim()} onClick={saveCat}>Save</Button></>}>
      <div className="space-y-3"><Field label="Name *"><Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="VIP, Club, Open bar…" /></Field><Field label="Description"><Input value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
        <Field label="Sells from outlet store" hint="Bills on this price list deduct stock from this outlet (e.g. VIP list → VIP Bar). Empty = the item's own recipe outlet."><select className="h-9 w-full rounded-md border border-ink-200 px-2 text-sm" value={edit.location_id ?? ''} onChange={(e) => setEdit({ ...edit, location_id: e.target.value })}><option value="">Item's own outlet</option>{(locs.data ?? []).filter((l: any) => l.kind === 'outlet').map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
        {edit.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.is_active !== 0 && edit.is_active !== false} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked ? 1 : 0 })} />In use</label>}</div></Modal>}</Modal>);
}
function PriceCell({ value, placeholder, onSave }: { value?: number; placeholder: string; onSave: (k: number | null) => void }) {
  const [v, setV] = useState(value == null ? '' : koboToInput(value)); const commit = () => { const k = v.trim() === '' ? null : moneyToKobo(v); if (k === undefined || (k !== null && k < 0)) { setV(value == null ? '' : koboToInput(value)); return; } if ((k ?? null) !== (value ?? null)) onSave(k); };
  return <Input className="ml-auto block h-8 w-28 text-right" inputMode="decimal" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}
