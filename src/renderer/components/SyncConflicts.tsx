import { naira } from '@/lib/format';
import { Button } from '@/components/ui';

const TABLES: Record<string, string> = {
  reservations: 'Reservation', guests: 'Guest', rooms: 'Room', room_categories: 'Room category', invoices: 'Bill', invoice_items: 'Bill line', payments: 'Payment', refunds: 'Refund', expenses: 'Expense',
  orders: 'Restaurant / bar order', order_items: 'Order item', menu_items: 'Menu item', menu_categories: 'Menu category', menu_item_prices: 'Menu price', price_categories: 'Price list', products: 'Stock item', product_categories: 'Stock category',
  suppliers: 'Supplier', purchase_orders: 'Purchase order', purchase_order_items: 'Purchase order line', goods_receipts: 'Goods receipt', stock_movements: 'Stock movement', stock_transfers: 'Stock transfer', stock_adjustments: 'Stock adjustment',
  users: 'Staff account', attendance: 'Attendance', shift_assignments: 'Shift', hotel_services: 'Service', service_sales: 'Service sale', audit_counts: 'Audit count', locations: 'Store / outlet', units: 'Unit', settings: 'Setting', check_ins: 'Check-in', check_outs: 'Check-out',
};
const HIDE = new Set(['version', 'updated_at', 'created_at', 'device_id', 'received_at', 'password_hash', 'image']);
const LABELS: Record<string, string> = { status: 'Status', amount_kobo: 'Amount', name: 'Name', full_name: 'Name', phone: 'Phone', email: 'Email', notes: 'Notes', rate_kobo: 'Rate', price_kobo: 'Price', check_in_date: 'Check-in date', check_out_date: 'Check-out date', is_active: 'Active', role: 'Role', method: 'Method', description: 'Description', quantity: 'Quantity' };
const label = (k: string) => LABELS[k] ?? k.replace(/_kobo$/, '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
function show(k: string, v: any) {
  if (v === null || v === undefined || v === '') return '—';
  if (k.endsWith('_kobo') && typeof v === 'number') return naira(v);
  if (typeof v === 'string' && v.length > 60) return v.slice(0, 57) + '…';
  if (k.startsWith('is_') || typeof v === 'boolean') return v === 1 || v === true ? 'Yes' : 'No';
  return String(v);
}
const who = (row: any) => row?.number ?? row?.code ?? row?.reference ?? row?.name ?? row?.full_name ?? row?.username ?? row?.description ?? null;

/** Why a record is waiting, in plain words: the same record was changed on this computer and somewhere else. */
export function SyncConflicts({ rows, onResolve, canResolve }: { rows: any[]; onResolve: (id: string, choice: 'keep_local' | 'use_cloud') => void; canResolve: boolean }) {
  return (<div className="space-y-3">
    <div className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600"><b>What this means.</b> The same record was changed on this computer and also in the cloud (usually by another computer, or after data was restored or corrected). The app will not choose for you, so nothing is lost. For each one, look at what is different and choose which version should stand. Nothing here stops the hotel from working.</div>
    {rows.map((r) => {
      const local = r.conflict?.local_row ?? {}, cloud = r.conflict?.cloud_row ?? {}; const keys = [...new Set([...Object.keys(local), ...Object.keys(cloud)])].filter((k) => !HIDE.has(k) && k !== 'id' && JSON.stringify(local[k]) !== JSON.stringify(cloud[k]));
      const name = who(local) ?? who(cloud); const cloudMissing = !Object.keys(cloud).length;
      return (<div key={r.id} className="rounded-lg border border-orange-200 bg-white p-3 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><div><b>{TABLES[r.table_name] ?? r.table_name.replace(/_/g, ' ')}</b>{name ? <span className="ml-2 font-medium text-lagoon-800">{String(name)}</span> : null}</div><span className="text-xs text-ink-400">changed here {local.updated_at ? new Date(local.updated_at).toLocaleString() : ''}</span></div>
        <p className="mt-1 text-xs text-ink-500">{cloudMissing ? 'The cloud could not accept this change (for example a duplicate name or number already exists there).' : 'Changed on another device since this computer last synced.'}{r.last_error && cloudMissing ? ` (${r.last_error})` : ''}</p>
        {keys.length > 0 && <table className="mt-2 w-full text-xs"><thead><tr className="text-left text-ink-500"><th className="py-1 pr-2 font-medium">What is different</th><th className="py-1 pr-2 font-medium">On this computer</th><th className="py-1 font-medium">In the cloud</th></tr></thead>
          <tbody>{keys.map((k) => <tr key={k} className="border-t border-ink-100"><td className="py-1 pr-2 text-ink-600">{label(k)}</td><td className="py-1 pr-2 font-medium">{show(k, local[k])}</td><td className="py-1 font-medium">{cloudMissing ? '—' : show(k, cloud[k])}</td></tr>)}</tbody></table>}
        {keys.length === 0 && <p className="mt-2 text-xs text-ink-500">Only background details differ; the visible values are the same. Either choice is safe.</p>}
        {canResolve ? <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" onClick={() => onResolve(r.id, 'keep_local')} title="Send this computer's version to the cloud, replacing the cloud one">Keep this computer's version</Button><Button size="sm" variant="secondary" onClick={() => onResolve(r.id, 'use_cloud')} title="Replace what is on this computer with the cloud version">Use the cloud version</Button></div>
          : <p className="mt-2 text-xs text-ink-500">Only the owner can decide this one.</p>}
      </div>);
    })}
  </div>);
}
