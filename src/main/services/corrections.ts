import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';

/**
 * OWNER ONLY. Correct any record at any level (purchase documents, stock, reservations, check-ins, payments, orders…).
 * Every change needs a written reason, goes through the normal store (so it syncs like any edit) and is written to the
 * activity log with the before and after values. Nobody else (not even a manager) holds the `owner.edit` permission.
 */
export const EDITABLE: Record<string, { label: string; group: string }> = {
  reservations: { label: 'Reservations & short stays', group: 'Front desk' }, check_ins: { label: 'Check-ins', group: 'Front desk' }, check_outs: { label: 'Check-outs', group: 'Front desk' }, guests: { label: 'Guests', group: 'Front desk' }, rooms: { label: 'Rooms', group: 'Front desk' },
  invoices: { label: 'Invoices', group: 'Billing' }, invoice_items: { label: 'Invoice items / charges', group: 'Billing' }, payments: { label: 'Payments', group: 'Billing' }, refunds: { label: 'Refunds', group: 'Billing' }, expenses: { label: 'Expenses', group: 'Billing' },
  orders: { label: 'Restaurant & bar orders', group: 'Restaurant & bar' }, order_items: { label: 'Order items', group: 'Restaurant & bar' }, menu_items: { label: 'Menu items', group: 'Restaurant & bar' },
  purchase_orders: { label: 'Purchase orders', group: 'Purchasing' }, purchase_order_items: { label: 'Purchase order lines', group: 'Purchasing' }, goods_receipts: { label: 'Goods receipts', group: 'Purchasing' }, goods_receipt_items: { label: 'Goods receipt lines', group: 'Purchasing' },
  supplier_invoices: { label: 'Supplier invoices', group: 'Purchasing' }, supplier_payments: { label: 'Supplier payments', group: 'Purchasing' },
  products: { label: 'Items', group: 'Stock' }, stock_movements: { label: 'Stock movements (ledger)', group: 'Stock' }, stock_transfers: { label: 'Stock transfers', group: 'Stock' }, stock_transfer_items: { label: 'Stock transfer lines', group: 'Stock' }, stock_adjustments: { label: 'Stock adjustments', group: 'Stock' },
  hotel_services: { label: 'Other services', group: 'Services' }, service_sales: { label: 'Service sales', group: 'Services' }, attendance: { label: 'Attendance', group: 'Staff' },
};
const LOCKED = new Set(['id', 'created_at', 'updated_at', 'version', 'device_id', 'idempotency_key', 'password_hash']);
const cols = (ctx: Ctx, table: string) => ctx.store.db.all<any>(`PRAGMA table_info(${table})`).filter((c) => !LOCKED.has(c.name));
function guard(ctx: Ctx, table: string) {
  requirePerm(ctx, 'owner.edit');
  if (ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Only the owner can correct records.');
  if (!EDITABLE[table]) throw new AppError('VALIDATION', 'That record type cannot be corrected here.');
}
export function editableTables(ctx: Ctx) { guard(ctx, 'guests'); return Object.entries(EDITABLE).map(([table, v]) => ({ table, ...v })); }

export function searchRecords(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ table: z.string(), q: z.string().trim().max(80).optional(), limit: z.number().int().min(1).max(100).default(40) }), input);
  guard(ctx, d.table);
  const all = ctx.store.db.all<any>(`PRAGMA table_info(${d.table})`); const text = all.filter((c) => /TEXT/i.test(c.type) && !LOCKED.has(c.name) && c.name !== 'details' && !/_at$|_date$/.test(c.name));
  const where: string[] = []; const args: any[] = [];
  if (d.q) { const like = `%${d.q.replace(/[%_]/g, '')}%`; for (const c of text) { where.push(`${c.name} LIKE ?`); args.push(like); } where.push('id LIKE ?'); args.push(like);
    if (all.some((c) => c.name === 'guest_id')) { where.push('guest_id IN (SELECT id FROM guests WHERE full_name LIKE ? OR phone LIKE ?)'); args.push(like, like); }
    if (all.some((c) => c.name === 'product_id')) { where.push('product_id IN (SELECT id FROM products WHERE name LIKE ?)'); args.push(like); }
    if (all.some((c) => c.name === 'room_id')) { where.push('room_id IN (SELECT id FROM rooms WHERE number LIKE ?)'); args.push(like); } }
  const rows = ctx.store.db.all(`SELECT * FROM ${d.table} ${where.length ? 'WHERE ' + where.join(' OR ') : ''} ORDER BY updated_at DESC LIMIT ${d.limit}`, ...args);
  return { columns: cols(ctx, d.table).map((c) => ({ name: c.name, type: /INT/i.test(c.type) ? 'int' : 'text', required: !!c.notnull && c.dflt_value === null })), rows };
}
export function recordHistory(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ table: z.string(), id: z.string() }), input);
  guard(ctx, d.table);
  return ctx.store.db.all('SELECT at, username, action, details FROM audit_logs WHERE entity_id=? ORDER BY at DESC LIMIT 30', d.id);
}

export function editRecord(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ table: z.string(), id: z.string(), patch: z.record(z.string(), z.union([z.string(), z.number(), z.null()])), reason: z.string().trim().min(5).max(300) }), input);
  guard(ctx, d.table);
  const allowed = new Map(cols(ctx, d.table).map((c) => [c.name, c]));
  return ctx.store.db.tx(() => {
    const before = ctx.store.find(d.table as any, d.id);
    if (!before) throw new AppError('NOT_FOUND', 'Record not found.');
    const patch: Record<string, any> = {}; const diff: Record<string, { from: any; to: any }> = {};
    for (const [k, v] of Object.entries(d.patch)) {
      const c = allowed.get(k); if (!c) throw new AppError('VALIDATION', `${k} cannot be edited.`);
      let val: any = v;
      if (/INT/i.test(c.type)) { if (val === '' || val === null) val = null; else { val = Number(val); if (!Number.isFinite(val) || !Number.isInteger(val)) throw new AppError('VALIDATION', `${k} must be a whole number.`); } } else if (val === '') val = null;
      if (val === null && c.notnull) throw new AppError('VALIDATION', `${k} cannot be empty.`);
      if (val !== before[k]) { patch[k] = val; diff[k] = { from: before[k], to: val }; }
    }
    if (!Object.keys(patch).length) throw new AppError('VALIDATION', 'Nothing was changed.');
    let row: any;
    try { row = ctx.store.update(d.table as any, d.id, patch); } catch (e: any) { throw new AppError('VALIDATION', `The database refused that change: ${String(e.message ?? e).replace(/^.*constraint failed: /i, '')}`); }
    // keep totals that are derived from this record in step
    if (d.table === 'purchase_order_items' && ('qty_milli' in patch || 'unit_cost_kobo' in patch)) {
      const line = Math.round((row.qty_milli * row.unit_cost_kobo) / 1000); ctx.store.update('purchase_order_items', row.id, { line_kobo: line });
      const po = ctx.store.find('purchase_orders', row.po_id)!; const sub = ctx.store.db.get<{ s: number }>('SELECT COALESCE(SUM(line_kobo),0) s FROM purchase_order_items WHERE po_id=? AND is_removed=0', po.id)!.s;
      ctx.store.update('purchase_orders', po.id, { subtotal_kobo: sub, total_kobo: sub + (po.charges_kobo ?? 0) });
    }
    if (d.table === 'purchase_orders' && 'charges_kobo' in patch) ctx.store.update('purchase_orders', row.id, { total_kobo: row.subtotal_kobo + row.charges_kobo });
    if (d.table === 'invoice_items' && ('quantity' in patch || 'unit_kobo' in patch) && !('amount_kobo' in patch)) ctx.store.update('invoice_items', row.id, { amount_kobo: row.quantity * row.unit_kobo });
    if (d.table === 'service_sales' && ('quantity' in patch || 'unit_kobo' in patch) && !('total_kobo' in patch)) ctx.store.update('service_sales', row.id, { total_kobo: row.quantity * row.unit_kobo });
    audit(ctx, 'owner.edit', d.table, d.id, { table: EDITABLE[d.table].label, reason: d.reason, changes: diff });
    return ctx.store.find(d.table as any, d.id);
  });
}
