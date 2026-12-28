import { useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { useAuth } from '@/lib/providers';
import { ProductForm } from '@/pages/Inventory';
import { Button, Input, Select } from '@/components/ui';
import { MoneyInput, moneyToKobo } from '@/components/pickers';
import { naira } from '@/lib/format';

export interface Line { product_id: string; qty: string; unit_id?: string; cost?: string; expiry?: string; yield?: string }
/** Pick products and quantities. `withCost` adds a unit-cost field (purchase orders); units offer the product's conversions (e.g. carton). */
export function LineEditor({ products, lines, onChange, withCost = false, units, onCreated }: { products: any[]; lines: Line[]; onChange: (l: Line[]) => void; withCost?: boolean; units?: any[]; onCreated?: () => void }) {
  const { can } = useAuth(); const [q, setQ] = useState(''); const [open, setOpen] = useState(false); const [adding, setAdding] = useState(false); const cats = useQuery(() => api('inv.categories'), []);
  const byId = (id: string) => products.find((p) => p.id === id);
  const set = (i: number, patch: Partial<Line>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const add = (p: any) => { if (!p || lines.some((l) => l.product_id === p.id)) return; onChange([...lines, { product_id: p.id, qty: '', unit_id: p.unit_id, cost: withCost && p.purchase_price_kobo ? (p.purchase_price_kobo / 100).toFixed(2) : '' }]); setQ(''); setOpen(false); };
  const hits = products.filter((p) => !lines.some((l) => l.product_id === p.id) && (!q.trim() || `${p.name} ${p.sku ?? ''} ${p.barcode ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 30);
  const total = withCost ? lines.reduce((s, l) => s + Math.round((parseFloat(l.qty) || 0) * (moneyToKobo(l.cost ?? '') ?? 0)), 0) : 0;
  return (<div className="space-y-2">
    {lines.length > 0 && <div className="overflow-hidden rounded-md border border-ink-200"><table className="w-full text-sm"><tbody>{lines.map((l, i) => { const p = byId(l.product_id); const conv = p?.conversions ?? []; return (
      <tr key={l.product_id} className="border-b border-ink-100 last:border-0"><td className="px-3 py-1.5"><div className="font-medium">{p?.name ?? '—'}</div><div className="text-xs text-ink-500">{p?.sku}</div></td>
        <td className="w-28 px-1"><Input inputMode="decimal" placeholder="Qty" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
        <td className="w-28 px-1">{p?.variable_yield && units?.length ? <Select value={l.unit_id} onChange={(e) => set(i, { unit_id: e.target.value })}>{units.map((u: any) => <option key={u.id} value={u.id}>{u.abbr || u.name}</option>)}</Select> : conv.length > 0 && units ? <Select value={l.unit_id} onChange={(e) => set(i, { unit_id: e.target.value })}><option value={p.unit_id}>{p.unit_abbr}</option>{conv.map((c: any) => <option key={c.unit_id} value={c.unit_id}>{c.unit_abbr} (×{c.factor})</option>)}</Select> : <span className="px-2 text-ink-500">{p?.unit_abbr}</span>}</td>
        {withCost && p?.variable_yield && <td className="w-36 px-1"><Input inputMode="decimal" placeholder={`${p.unit_abbr} it produces`} title={`How many ${p.unit_name} this purchase produces`} value={l.yield ?? ''} onChange={(e) => set(i, { yield: e.target.value })} /></td>}
        {withCost && <td className="w-36 px-1"><MoneyInput label="" value={l.cost ?? ''} onChange={(v) => set(i, { cost: v })} placeholder="Unit cost" /></td>}
        <td className="w-8 pr-2 text-right"><button className="text-ink-400 hover:text-danger" onClick={() => onChange(lines.filter((_, j) => j !== i))}><X className="h-4 w-4" /></button></td></tr>); })}</tbody></table></div>}
    <div className="flex gap-2"><div className="relative flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-400" /><Input className="pl-9" placeholder="Search item by name or code, then pick it…" value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} /></div>
      {onCreated && can('products.manage') && <Button variant="secondary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" />Add new item</Button>}</div>
    {open && <div className="rounded-md border border-ink-200"><div className="max-h-44 overflow-y-auto">{hits.length === 0 && <div className="px-3 py-3 text-sm text-ink-500">No item found{q.trim() && onCreated && can('products.manage') ? <> — <button type="button" className="font-medium text-lagoon-700 underline" onClick={() => setAdding(true)}>add “{q.trim()}” as a new item</button></> : '.'}</div>}
        {hits.map((p) => <button key={p.id} type="button" onClick={() => add(p)} className="flex w-full items-center justify-between border-b border-ink-100 px-3 py-2 text-left last:border-0 hover:bg-lagoon-50"><span className="text-sm font-medium">{p.name}</span><span className="text-xs text-ink-500">{p.unit_abbr}</span></button>)}</div>
      <div className="border-t border-ink-100 px-3 py-1.5 text-right"><button type="button" className="text-xs text-ink-500 hover:text-ink-700" onClick={() => setOpen(false)}>Close list</button></div></div>}
    {adding && <ProductForm product={null} cats={cats.data ?? []} onClose={() => setAdding(false)} onSaved={(r) => { setAdding(false); onCreated?.(); if (r?.id) add(r); }} />}
    {withCost && lines.length > 0 && <div className="text-right text-sm font-medium">Goods total: {naira(total)}</div>}
  </div>);
}
export const linesToApi = (lines: Line[], withCost = false) => lines.map((l) => ({ product_id: l.product_id, qty: parseFloat(l.qty), unit_id: l.unit_id, ...(withCost ? { unit_cost_kobo: moneyToKobo(l.cost ?? '') ?? 0, yield_qty: l.yield ? parseFloat(l.yield) : undefined } : {}) }));
export const linesValid = (lines: Line[], withCost = false, products: any[] = []) => lines.length > 0 && lines.every((l) => parseFloat(l.qty) > 0 && (!withCost || (moneyToKobo(l.cost ?? '') ?? -1) >= 0) && (!products.find((p) => p.id === l.product_id)?.variable_yield || parseFloat(l.yield ?? '') > 0));
export const STOCK_TONE: Record<string, string> = { ok: 'active', low: 'pending', out: 'void', over: 'sent' };
