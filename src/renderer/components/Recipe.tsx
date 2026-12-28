import { useState } from 'react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { naira } from '@/lib/format';
import { useAction } from '@/lib/providers';
import { Button, Field, Modal, Select, Spinner } from '@/components/ui';
import { LineEditor, type Line } from '@/components/stock';

/** What one portion uses from stock. Paying the order deducts these from the chosen outlet store; a bottled drink is a recipe with one ingredient. */
export function RecipeDialog({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction(); const rec = useQuery(() => api('recipe.get', item.id), [item.id]); const locs = useQuery(() => api('inv.locations', {}), []); const prods = useQuery(() => api('inv.products', {}), []);
  const [lines, setLines] = useState<Line[] | null>(null); const [loc, setLoc] = useState('');
  if (rec.loading || !locs.data || !prods.data) return <Modal open onClose={onClose} title={`Recipe · ${item.name}`}><Spinner /></Modal>;
  const cur = lines ?? (rec.data?.ingredients ?? []).map((i: any) => ({ product_id: i.product_id, qty: String(i.qty_milli / 1000), unit_id: undefined })); const outlets = locs.data.filter((l: any) => l.kind === 'outlet'); const where = loc || rec.data?.location_id || outlets.find((l: any) => /kitchen|restaurant|bar/i.test(l.name))?.id || outlets[0]?.id || '';
  const cost = cur.reduce((s: number, l: Line) => s + Math.round((parseFloat(l.qty) || 0) * (prods.data.find((p: any) => p.id === l.product_id)?.purchase_price_kobo ?? 0)), 0);
  return (<Modal open onClose={onClose} width="max-w-2xl" title={`Recipe · ${item.name}`} description="Ingredients used per portion. Leave empty if this item is not stock-controlled." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!where || cur.some((l: Line) => !(parseFloat(l.qty) > 0))}
    onClick={async () => { if (await run(() => api('recipe.save', { menu_item_id: item.id, location_id: where, ingredients: cur.map((l: Line) => ({ product_id: l.product_id, qty: parseFloat(l.qty) })) }), 'Recipe saved')) onSaved(); }}>Save recipe</Button></>}>
    <Field label="Deduct stock from"><Select value={where} onChange={(e) => setLoc(e.target.value)}>{outlets.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
    <div className="mt-3"><LineEditor products={prods.data} lines={cur} onChange={setLines} /></div>
    <div className="mt-3 flex justify-between text-sm"><span className="text-ink-500">Ingredient cost per portion</span><b>{naira(cost)}</b></div>
    <div className="flex justify-between text-sm"><span className="text-ink-500">Selling price</span><b>{naira(item.price_kobo)}</b></div>
    {item.price_kobo > 0 && cost > 0 && <div className="flex justify-between text-sm"><span className="text-ink-500">Margin</span><b>{Math.round(((item.price_kobo - cost) / item.price_kobo) * 100)}%</b></div>}</Modal>);
}
