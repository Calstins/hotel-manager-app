import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Store } from '../db/store';
import { requirePerm, requireAny, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { localDate, diffDays } from '@shared/dates';
import { MAX_AMOUNT_KOBO, formatNaira } from '@shared/money';
import { docNumber, fromMilli, postMovement, requireLocation, toBaseMilli, valueKobo, milli } from './inventory';

const Kobo = z.number().int().min(0).max(MAX_AMOUNT_KOBO);
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const PO_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', pending_approval: 'Pending approval', approved: 'Approved', sent: 'Sent to supplier', partially_received: 'Partially received', fully_received: 'Fully received', cancelled: 'Cancelled', rejected: 'Rejected',
};

// ---------------------------------------------------------------- suppliers
/** What the hotel owes a supplier = invoices for goods actually received − completed payments. A purchase order alone never creates a debt. */
export function supplierFigures(store: Store, supplierId: string) {
  const inv = store.db.get<{ s: number; n: number }>("SELECT COALESCE(SUM(amount_kobo),0) s, COUNT(*) n FROM supplier_invoices WHERE supplier_id=? AND status='open'", supplierId)!;
  const paid = store.db.get<{ s: number; n: number }>("SELECT COALESCE(SUM(amount_kobo),0) s, COUNT(*) n FROM supplier_payments WHERE supplier_id=? AND status='completed'", supplierId)!;
  return { invoiced_kobo: inv.s, paid_kobo: paid.s, balance_kobo: inv.s - paid.s, invoices: inv.n, payments: paid.n };
}
export function listSuppliers(ctx: Ctx, f: { q?: string; include_inactive?: boolean; category?: string } = {}) {
  requireAny(ctx, ['suppliers.view', 'purchasing.view', 'purchasing.create']);
  const q = f.q?.trim().toLowerCase();
  return ctx.store.db.all(`SELECT * FROM suppliers ${f.include_inactive ? '' : 'WHERE is_active=1'} ORDER BY name COLLATE NOCASE`)
    .filter((s: any) => (!q || s.name.toLowerCase().includes(q) || (s.contact_person ?? '').toLowerCase().includes(q) || (s.phone ?? '').includes(q) || (s.category ?? '').toLowerCase().includes(q)) && (!f.category || s.category === f.category))
    .map((s: any) => ({ ...s, ...supplierFigures(ctx.store, s.id), po_count: ctx.store.db.get<{ n: number }>("SELECT COUNT(*) n FROM purchase_orders WHERE supplier_id=? AND status NOT IN ('draft','cancelled','rejected')", s.id)!.n }));
}
export function saveSupplier(ctx: Ctx, input: unknown) {
  // people who raise purchase orders may add a NEW supplier from the PO page; editing existing suppliers needs suppliers.manage
  if (!(input as any)?.id && ctx.perms.has('purchasing.create')) { /* allowed */ } else requirePerm(ctx, 'suppliers.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(100), contact_person: z.string().max(80).optional().nullable(), phone: z.string().max(30).optional().nullable(), email: z.string().max(120).optional().nullable(),
    address: z.string().max(200).optional().nullable(), category: z.string().max(60).optional().nullable(), tax_id: z.string().max(40).optional().nullable(), bank_info: z.string().max(200).optional().nullable(), notes: z.string().max(300).optional().nullable(), is_active: z.boolean().default(true) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM suppliers WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A supplier with that name exists.');
  const body = { name: d.name, contact_person: d.contact_person || null, phone: d.phone || null, email: d.email || null, address: d.address || null, category: d.category || null, tax_id: d.tax_id || null, bank_info: d.bank_info || null, notes: d.notes || null, is_active: d.is_active ? 1 : 0 };
  const before = d.id ? ctx.store.find('suppliers', d.id) : null;
  if (before && !d.is_active && supplierFigures(ctx.store, before.id).balance_kobo > 0) throw new AppError('CONFLICT', 'This supplier is still owed money. Settle the balance before deactivating.');
  const row = d.id ? ctx.store.update('suppliers', d.id, body) : ctx.store.insert('suppliers', body);
  audit(ctx, d.id ? 'supplier.update' : 'supplier.create', 'suppliers', row.id, { before: before && { ...before, bank_info: before.bank_info ? '[kept]' : null }, after: { ...body, bank_info: body.bank_info ? '[kept]' : null } });
  return row;
}
export function saveSupplierProduct(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'suppliers.manage');
  const d = parse(z.object({ supplier_id: z.string(), product_id: z.string(), last_price_kobo: Kobo.default(0), is_preferred: z.boolean().default(false) }), input);
  if (!ctx.store.find('suppliers', d.supplier_id) || !ctx.store.find('products', d.product_id)) throw new AppError('NOT_FOUND', 'Supplier or item not found.');
  return ctx.store.db.tx(() => {
    const cur = ctx.store.db.get('SELECT * FROM supplier_products WHERE supplier_id=? AND product_id=?', d.supplier_id, d.product_id);
    const row = cur ? ctx.store.update('supplier_products', cur.id, { last_price_kobo: d.last_price_kobo, is_preferred: d.is_preferred ? 1 : 0 }) : ctx.store.insert('supplier_products', { supplier_id: d.supplier_id, product_id: d.product_id, last_price_kobo: d.last_price_kobo, is_preferred: d.is_preferred ? 1 : 0 });
    if (d.is_preferred) ctx.store.update('products', d.product_id, { preferred_supplier_id: d.supplier_id });
    audit(ctx, 'supplier.product_link', 'suppliers', d.supplier_id, d);
    return row;
  });
}
export function getSupplier(ctx: Ctx, id: string) {
  requireAny(ctx, ['suppliers.view', 'purchasing.view']);
  const s = ctx.store.find('suppliers', id);
  if (!s) throw new AppError('NOT_FOUND', 'Supplier not found.');
  const db = ctx.store.db;
  const products = db.all('SELECT sp.*, p.name AS product_name, p.sku, u.abbr AS unit_abbr FROM supplier_products sp JOIN products p ON p.id=sp.product_id JOIN units u ON u.id=p.unit_id WHERE sp.supplier_id=? ORDER BY p.name COLLATE NOCASE', id);
  const orders = db.all('SELECT * FROM purchase_orders WHERE supplier_id=? ORDER BY created_at DESC LIMIT 200', id).map((o: any) => ({ ...o, status_label: PO_STATUS_LABEL[o.status] }));
  const invoices = db.all("SELECT i.*, (SELECT COALESCE(SUM(amount_kobo),0) FROM supplier_payments p WHERE p.invoice_id=i.id AND p.status='completed') AS paid_kobo, po.number AS po_number FROM supplier_invoices i LEFT JOIN purchase_orders po ON po.id=i.po_id WHERE i.supplier_id=? ORDER BY i.invoice_date DESC, i.created_at DESC LIMIT 200", id);
  const payments = db.all('SELECT p.*, u.full_name AS recorded_by_name, po.number AS po_number FROM supplier_payments p JOIN users u ON u.id=p.recorded_by LEFT JOIN purchase_orders po ON po.id=p.po_id WHERE p.supplier_id=? ORDER BY p.paid_date DESC, p.created_at DESC LIMIT 200', id);
  return { ...s, ...supplierFigures(ctx.store, id), products, orders, invoices, payments, performance: supplierPerformance(ctx.store, id) };
}
export function supplierPerformance(store: Store, supplierId: string) {
  const rec = store.db.all<any>(`SELECT g.received_date, po.expected_date, po.approved_at, po.id AS po_id FROM goods_receipts g JOIN purchase_orders po ON po.id=g.po_id WHERE po.supplier_id=? ORDER BY g.receipt_at`, supplierId);
  const firstByPo = new Map<string, any>(); for (const r of rec) if (!firstByPo.has(r.po_id)) firstByPo.set(r.po_id, r);
  const withDate = [...firstByPo.values()].filter((r) => r.expected_date);
  const onTime = withDate.filter((r) => r.received_date <= r.expected_date).length;
  const lead = [...firstByPo.values()].filter((r) => r.approved_at).map((r) => Math.max(0, diffDays(r.approved_at.slice(0, 10), r.received_date)));
  const q = store.db.get<{ r: number; d: number; m: number }>('SELECT COALESCE(SUM(received_milli),0) r, COALESCE(SUM(damaged_milli),0) d, COALESCE(SUM(missing_milli),0) m FROM purchase_order_items i JOIN purchase_orders po ON po.id=i.po_id WHERE po.supplier_id=?', supplierId)!;
  return {
    orders: store.db.get<{ n: number }>("SELECT COUNT(*) n FROM purchase_orders WHERE supplier_id=? AND status NOT IN ('draft','cancelled','rejected')", supplierId)!.n,
    deliveries: rec.length, on_time_pct: withDate.length ? Math.round((onTime / withDate.length) * 100) : null,
    avg_lead_days: lead.length ? Math.round((lead.reduce((a, b) => a + b, 0) / lead.length) * 10) / 10 : null,
    damaged_pct: q.r + q.d > 0 ? Math.round((q.d / (q.r + q.d)) * 1000) / 10 : 0,
  };
}
export function supplierBalances(ctx: Ctx) {
  requireAny(ctx, ['suppliers.view', 'purchasing.view']);
  return listSuppliers(ctx, { include_inactive: true }).filter((s: any) => s.balance_kobo !== 0 || s.invoiced_kobo > 0).sort((a: any, b: any) => b.balance_kobo - a.balance_kobo);
}

// ---------------------------------------------------------------- purchase orders
const poHead = `SELECT po.*, s.name AS supplier_name, w.name AS warehouse_name, c.full_name AS created_by_name, a.full_name AS approved_by_name FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id JOIN locations w ON w.id=po.warehouse_id JOIN users c ON c.id=po.created_by LEFT JOIN users a ON a.id=po.approved_by`;
function poMoney(store: Store, poId: string) {
  const invoiced = store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM supplier_invoices WHERE po_id=? AND status='open'", poId)!.s;
  const paid = store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM supplier_payments WHERE status='completed' AND (po_id=? OR invoice_id IN (SELECT id FROM supplier_invoices WHERE po_id=?))", poId, poId)!.s;
  return { invoiced_kobo: invoiced, paid_kobo: paid, outstanding_kobo: invoiced - paid };
}
export function listPOs(ctx: Ctx, f: { status?: string; supplier_id?: string; from?: string; to?: string; q?: string; outstanding_delivery?: boolean } = {}) {
  requireAny(ctx, ['purchasing.view', 'purchasing.create', 'purchasing.receive']);
  const q = f.q?.trim().toLowerCase();
  return ctx.store.db.all(`${poHead} ORDER BY po.created_at DESC LIMIT 1000`)
    .filter((o: any) => (!f.status || o.status === f.status) && (!f.supplier_id || o.supplier_id === f.supplier_id) && (!f.from || o.created_at.slice(0, 10) >= f.from) && (!f.to || o.created_at.slice(0, 10) <= f.to)
      && (!q || o.number.toLowerCase().includes(q) || o.supplier_name.toLowerCase().includes(q)) && (!f.outstanding_delivery || ['approved', 'sent', 'partially_received'].includes(o.status)))
    .map((o: any) => ({ ...o, status_label: PO_STATUS_LABEL[o.status], ...poMoney(ctx.store, o.id) }));
}
export function getPO(ctx: Ctx, id: string) {
  requireAny(ctx, ['purchasing.view', 'purchasing.create', 'purchasing.receive']);
  const o = ctx.store.db.get(`${poHead} WHERE po.id=?`, id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  const items = ctx.store.db.all(`SELECT i.*, p.name AS product_name, p.sku, p.track_expiry, u.name AS unit_name, u.abbr AS unit_abbr, bu.abbr AS base_abbr FROM purchase_order_items i JOIN products p ON p.id=i.product_id JOIN units u ON u.id=i.unit_id JOIN units bu ON bu.id=p.unit_id WHERE i.po_id=? AND i.is_removed=0 ORDER BY i.created_at, i.rowid`, id)
    .map((i: any) => ({ ...i, remaining_milli: Math.max(0, i.qty_milli - i.received_milli - i.damaged_milli) }));
  const receipts = ctx.store.db.all('SELECT g.*, u.full_name AS received_by_name FROM goods_receipts g JOIN users u ON u.id=g.received_by WHERE g.po_id=? ORDER BY g.receipt_at', id)
    .map((g: any) => ({ ...g, items: ctx.store.db.all('SELECT gi.*, p.name AS product_name FROM goods_receipt_items gi JOIN products p ON p.id=gi.product_id WHERE gi.receipt_id=?', g.id) }));
  const invoices = ctx.store.db.all('SELECT * FROM supplier_invoices WHERE po_id=? ORDER BY created_at', id);
  const payments = ctx.store.db.all("SELECT p.*, u.full_name AS recorded_by_name FROM supplier_payments p JOIN users u ON u.id=p.recorded_by WHERE p.po_id=? OR p.invoice_id IN (SELECT id FROM supplier_invoices WHERE po_id=?) ORDER BY p.paid_date, p.created_at", id, id);
  return { ...o, status_label: PO_STATUS_LABEL[o.status], items, receipts, invoices, payments, ...poMoney(ctx.store, id) };
}

const POLine = z.object({ product_id: z.string(), unit_id: z.string().optional().nullable(), qty: z.number(), unit_cost_kobo: Kobo, yield_qty: z.number().positive().optional().nullable() });
export function savePO(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'purchasing.create');
  const d = parse(z.object({ id: z.string().optional(), supplier_id: z.string().optional().nullable(), warehouse_id: z.string(), expected_date: DateStr.optional().nullable(), notes: z.string().max(400).optional().nullable(),
    charges_kobo: Kobo.default(0), charges_note: z.string().max(120).optional().nullable(), market_purchase: z.boolean().optional(), lines: z.array(POLine).min(1, 'Add at least one item').max(200), submit: z.boolean().default(true) }), input);
  // goods bought in cash at the market need no supplier: they go on a built-in "Market purchase (cash)" supplier
  if (!d.supplier_id) {
    if (!d.market_purchase) throw new AppError('VALIDATION', 'Choose a supplier.');
    const m = ctx.store.db.get<any>("SELECT * FROM suppliers WHERE lower(name)=lower('Market purchase (cash)')");
    d.supplier_id = (m ?? ctx.store.insert('suppliers', { name: 'Market purchase (cash)', category: 'Cash purchases', notes: 'Built-in: goods bought in cash at the market. Never owed money.', is_active: 1 })).id;
  }
  const supplierId = d.supplier_id as string;
  const sup = ctx.store.find('suppliers', supplierId);
  if (!sup || !sup.is_active) throw new AppError('NOT_FOUND', 'Supplier not found or inactive.');
  const wh = ctx.store.find('locations', d.warehouse_id);
  if (!wh || wh.kind !== 'warehouse' || !wh.is_active) throw new AppError('VALIDATION', 'Choose the receiving warehouse.');
  if (d.expected_date && d.expected_date < localDate()) throw new AppError('VALIDATION', 'The expected delivery date is in the past.');
  const seen = new Set<string>();
  const lines = d.lines.map((l) => {
    const p = ctx.store.find('products', l.product_id);
    if (!p || !p.is_active) throw new AppError('NOT_FOUND', 'An item on the order was not found.');
    const unit_id = l.unit_id || p.unit_id;
    if (seen.has(p.id + unit_id)) throw new AppError('VALIDATION', `${p.name} appears twice. Combine the quantities.`);
    seen.add(p.id + unit_id);
    const qty = milli(l.qty, `Quantity of ${p.name}`);
    if (p.variable_yield) {
      // bought by weight / bunch / basket: the number of plates it produces differs per purchase, so it is entered here
      if (!ctx.store.find('units', unit_id)) throw new AppError('VALIDATION', `Choose the unit ${p.name} was bought in.`);
      if (!l.yield_qty) throw new AppError('VALIDATION', `${p.name}: say how many ${ctx.store.find('units', p.unit_id)?.name ?? 'plates'} this purchase will produce.`);
      return { product_id: p.id, unit_id, qty_milli: qty, factor: 1, yield_milli: milli(l.yield_qty, `Plates from ${p.name}`), unit_cost_kobo: l.unit_cost_kobo, line_kobo: valueKobo(qty, l.unit_cost_kobo) };
    }
    const factor = unit_id === p.unit_id ? 1 : (ctx.store.db.get('SELECT factor FROM unit_conversions WHERE product_id=? AND unit_id=?', p.id, unit_id)?.factor ?? 0);
    if (factor < 1 || (unit_id !== p.unit_id && factor < 2)) throw new AppError('VALIDATION', `No conversion is set up for that unit on ${p.name}.`);
    return { product_id: p.id, unit_id, qty_milli: qty, factor, yield_milli: null, unit_cost_kobo: l.unit_cost_kobo, line_kobo: valueKobo(qty, l.unit_cost_kobo) };
  });
  const subtotal = lines.reduce((s, l) => s + l.line_kobo, 0);
  if (subtotal + d.charges_kobo > MAX_AMOUNT_KOBO) throw new AppError('VALIDATION', 'This order is larger than the system limit. Split it into two orders.');
  return ctx.store.db.tx(() => {
    let o: any;
    const body = { market_purchase: d.market_purchase ? 1 : 0, supplier_id: d.supplier_id, warehouse_id: d.warehouse_id, expected_date: d.expected_date ?? null, notes: d.notes || null, subtotal_kobo: subtotal, charges_kobo: d.charges_kobo, charges_note: d.charges_note || null, total_kobo: subtotal + d.charges_kobo };
    if (d.id) {
      o = ctx.store.find('purchase_orders', d.id);
      if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
      if (!['draft', 'rejected'].includes(o.status)) throw new AppError('CONFLICT', 'Only a draft (or rejected) order can be edited.');
      o = ctx.store.update('purchase_orders', o.id, { ...body, status: 'draft', decision_note: null });
      // a draft never reached the supplier: its old lines are re-used / hidden (nothing is deleted)
      const old = ctx.store.db.all('SELECT * FROM purchase_order_items WHERE po_id=? ORDER BY created_at, rowid', o.id);
      lines.forEach((l, i) => { if (old[i]) ctx.store.update('purchase_order_items', old[i].id, { ...l, is_removed: 0 }); else ctx.store.insert('purchase_order_items', { po_id: o.id, ...l, received_milli: 0, damaged_milli: 0, missing_milli: 0, is_removed: 0 }); });
      for (let i = lines.length; i < old.length; i++) if (!old[i].is_removed) ctx.store.update('purchase_order_items', old[i].id, { is_removed: 1 });
    } else {
      o = ctx.store.insert('purchase_orders', { number: docNumber(ctx.store, 'PO'), status: 'draft', created_by: ctx.user.id, ...body });
      for (const l of lines) ctx.store.insert('purchase_order_items', { po_id: o.id, ...l, received_milli: 0, damaged_milli: 0, missing_milli: 0, is_removed: 0 });
    }
    audit(ctx, d.id ? 'po.update' : 'po.create', 'purchase_orders', o.id, { number: o.number, supplier: sup.name, warehouse: wh.name, total: subtotal + d.charges_kobo, lines: lines.length });
    if (d.submit) return submitPO(ctx, o.id);
    return getPO(ctx, o.id);
  });
}
export function submitPO(ctx: Ctx, id: string) {
  requirePerm(ctx, 'purchasing.create');
  const o = ctx.store.find('purchase_orders', id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  if (o.status !== 'draft') throw new AppError('CONFLICT', 'This order was already submitted.');
  return ctx.store.db.tx(() => {
    ctx.store.update('purchase_orders', id, { status: 'pending_approval' });
    audit(ctx, 'po.submit', 'purchase_orders', id, { number: o.number, total: o.total_kobo });
    return getPO(ctx, id);
  });
}
export function decidePO(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'purchasing.approve');
  const d = parse(z.object({ id: z.string(), approve: z.boolean(), note: z.string().max(300).optional().nullable() }), input);
  const o = ctx.store.find('purchase_orders', d.id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  if (o.status !== 'pending_approval') throw new AppError('CONFLICT', 'This order is not waiting for approval.');
  if (o.created_by === ctx.user.id && ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Someone else must approve an order you created.');
  if (!d.approve && !(d.note ?? '').trim()) throw new AppError('VALIDATION', 'Give a reason for rejecting the order.');
  return ctx.store.db.tx(() => {
    ctx.store.update('purchase_orders', o.id, d.approve ? { status: 'approved', approved_by: ctx.user.id, approved_at: new Date().toISOString(), decision_note: d.note ?? null } : { status: 'rejected', approved_by: ctx.user.id, approved_at: new Date().toISOString(), decision_note: d.note ?? null });
    audit(ctx, d.approve ? 'po.approve' : 'po.reject', 'purchase_orders', o.id, { number: o.number, total: o.total_kobo, note: d.note });
    if (d.approve && o.market_purchase) {
      // goods already bought at the market: approving the purchase books the full quantities into the warehouse stock
      const lines = ctx.store.db.all<any>('SELECT id, qty_milli FROM purchase_order_items WHERE po_id=? AND is_removed=0', o.id).map((i) => ({ po_item_id: i.id, received_qty: i.qty_milli / 1000, damaged_qty: 0, missing_qty: 0 }));
      receiveCore(ctx, { po_id: o.id, idempotency_key: `market:${o.id}`, note: 'Market purchase: received into stock on approval', lines });
      // paid in cash at the market: record the supplier bill as already settled, so nothing is owed and no "pay supplier" step follows
      const date = new Date().toISOString().slice(0, 10);
      for (const inv of ctx.store.db.all<any>("SELECT * FROM supplier_invoices WHERE po_id=? AND status='open'", o.id)) {
        ctx.store.insert('supplier_payments', { number: docNumber(ctx.store, 'SPAY'), supplier_id: inv.supplier_id, invoice_id: inv.id, po_id: o.id, amount_kobo: inv.amount_kobo, method: 'cash', paid_date: date, reference: null, note: 'Paid in cash at the market', status: 'completed', recorded_by: ctx.user.id, idempotency_key: `market-pay:${inv.id}` });
      }
      audit(ctx, 'po.market_received', 'purchase_orders', o.id, { number: o.number, lines: lines.length });
    }
    return getPO(ctx, o.id);
  });
}
export function markPOSent(ctx: Ctx, id: string) {
  requireAny(ctx, ['purchasing.create', 'purchasing.approve']);
  const o = ctx.store.find('purchase_orders', id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  if (o.status !== 'approved') throw new AppError('CONFLICT', 'Only an approved order can be sent to the supplier.');
  ctx.store.update('purchase_orders', id, { status: 'sent', sent_at: new Date().toISOString() });
  audit(ctx, 'po.sent', 'purchase_orders', id, { number: o.number });
  return getPO(ctx, id);
}
export function cancelPO(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(200) }), input);
  const o = ctx.store.find('purchase_orders', d.id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  if (!['draft', 'pending_approval', 'approved', 'sent', 'rejected'].includes(o.status)) throw new AppError('CONFLICT', o.status === 'partially_received' ? 'Goods were already received. Use "Close short" to cancel what has not arrived.' : 'This order is already closed.');
  if (o.status === 'draft' && o.created_by === ctx.user.id) requirePerm(ctx, 'purchasing.create'); else requirePerm(ctx, 'purchasing.approve');
  ctx.store.update('purchase_orders', o.id, { status: 'cancelled', cancel_reason: d.reason, closed_at: new Date().toISOString() });
  audit(ctx, 'po.cancel', 'purchase_orders', o.id, { number: o.number, reason: d.reason, was: o.status });
  return getPO(ctx, o.id);
}
/** Supplier will not deliver the rest: close the order at what was received. Stock and invoices stay exactly as they are. */
export function closeShort(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'purchasing.approve');
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(200) }), input);
  const o = ctx.store.find('purchase_orders', d.id);
  if (!o || o.status !== 'partially_received') throw new AppError('CONFLICT', 'Only a partly delivered order can be closed short.');
  ctx.store.update('purchase_orders', o.id, { status: 'fully_received', closed_at: new Date().toISOString(), cancel_reason: `Closed short: ${d.reason}` });
  audit(ctx, 'po.close_short', 'purchase_orders', o.id, { number: o.number, reason: d.reason });
  return getPO(ctx, o.id);
}

// ---------------------------------------------------------------- goods receiving
/** ONLY confirmed received quantities add warehouse stock. Creating or approving a purchase order never does. */
export function receiveGoods(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'purchasing.receive');
  return receiveCore(ctx, input);
}
function receiveCore(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ po_id: z.string(), received_date: DateStr.optional(), delivery_note_ref: z.string().max(60).optional().nullable(), invoice_ref: z.string().max(60).optional().nullable(), note: z.string().max(300).optional().nullable(), idempotency_key: z.string().min(8),
    lines: z.array(z.object({ po_item_id: z.string(), received_qty: z.number().min(0).default(0), damaged_qty: z.number().min(0).default(0), missing_qty: z.number().min(0).default(0), expiry_date: DateStr.optional().nullable(), note: z.string().max(160).optional().nullable() })).min(1) }), input);
  const dup = ctx.store.db.get('SELECT 1 x FROM goods_receipts WHERE idempotency_key=?', d.idempotency_key);
  if (dup) return getPO(ctx, d.po_id);
  const o = ctx.store.find('purchase_orders', d.po_id);
  if (!o) throw new AppError('NOT_FOUND', 'Purchase order not found.');
  if (!['approved', 'sent', 'partially_received'].includes(o.status)) throw new AppError('CONFLICT', o.status === 'draft' || o.status === 'pending_approval' ? 'This order has not been approved yet.' : 'This order is closed.');
  requireLocation(ctx, o.warehouse_id);
  const receivedDate = d.received_date ?? localDate();
  if (receivedDate > localDate()) throw new AppError('VALIDATION', 'The delivery date is in the future.');
  return ctx.store.db.tx(() => {
    const grn = ctx.store.insert('goods_receipts', { number: docNumber(ctx.store, 'GRN'), po_id: o.id, received_by: ctx.user.id, receipt_at: new Date().toISOString(), received_date: receivedDate, delivery_note_ref: d.delivery_note_ref || null, invoice_ref: d.invoice_ref || null, note: d.note || null, idempotency_key: d.idempotency_key });
    let goodsKobo = 0, touched = 0;
    for (const l of d.lines) {
      const it = ctx.store.find('purchase_order_items', l.po_item_id);
      if (!it || it.po_id !== o.id || it.is_removed) throw new AppError('NOT_FOUND', 'A line does not belong to this purchase order.');
      const p = ctx.store.find('products', it.product_id)!;
      const rec = l.received_qty ? milli(l.received_qty, 'Received quantity') : 0, dmg = l.damaged_qty ? milli(l.damaged_qty, 'Damaged quantity') : 0, mis = l.missing_qty ? milli(l.missing_qty, 'Missing quantity') : 0;
      if (!rec && !dmg && !mis) continue;
      const remaining = it.qty_milli - it.received_milli - it.damaged_milli;
      if (rec + dmg > remaining) throw new AppError('VALIDATION', `${p.name}: only ${fromMilli(remaining)} is still expected.`);
      if (rec > 0 && p.track_expiry && !l.expiry_date) throw new AppError('VALIDATION', `${p.name} needs an expiry date.`);
      // fixed packs: qty × pack size. Bought by weight/bunch/basket: the plates declared on the purchase, pro rata to what arrived
      const baseQty = it.yield_milli ? Math.round((rec * it.yield_milli) / it.qty_milli) : rec * it.factor;
      if (rec > 0) {
        const baseCost = it.yield_milli ? Math.round((it.unit_cost_kobo * it.qty_milli) / it.yield_milli) : Math.round(it.unit_cost_kobo / it.factor);
        postMovement(ctx, { product_id: p.id, location_id: o.warehouse_id, qty_milli: baseQty, type: 'purchase', unit_cost_kobo: baseCost, ref_type: 'purchase_order', ref_id: o.id, reference_no: `${o.number} / ${grn.number}`, reason: `Delivery ${d.delivery_note_ref ?? ''}`.trim(),
          expiry_date: l.expiry_date ?? null, idempotency_key: `grn:${grn.id}:${it.id}` });
        if (baseCost !== p.purchase_price_kobo) ctx.store.update('products', p.id, { purchase_price_kobo: baseCost }); // latest purchase cost drives stock valuation
        const sp = ctx.store.db.get('SELECT * FROM supplier_products WHERE supplier_id=? AND product_id=?', o.supplier_id, p.id);
        if (sp) { if (sp.last_price_kobo !== it.unit_cost_kobo) ctx.store.update('supplier_products', sp.id, { last_price_kobo: it.unit_cost_kobo }); } else ctx.store.insert('supplier_products', { supplier_id: o.supplier_id, product_id: p.id, last_price_kobo: it.unit_cost_kobo, is_preferred: 0 });
        goodsKobo += valueKobo(rec, it.unit_cost_kobo);
      }
      ctx.store.insert('goods_receipt_items', { receipt_id: grn.id, po_item_id: it.id, product_id: p.id, received_milli: rec, damaged_milli: dmg, missing_milli: mis, expiry_date: l.expiry_date ?? null, note: l.note ?? null });
      ctx.store.update('purchase_order_items', it.id, { received_milli: it.received_milli + rec, damaged_milli: it.damaged_milli + dmg, missing_milli: it.missing_milli + mis });
      touched++;
    }
    if (!touched) throw new AppError('VALIDATION', 'Enter the quantities that arrived.');
    // the supplier is owed for what was actually received (plus the order's extra charges, billed with the first delivery)
    const firstDelivery = !ctx.store.db.get('SELECT 1 x FROM supplier_invoices WHERE po_id=?', o.id);
    const amount = goodsKobo + (firstDelivery ? o.charges_kobo : 0);
    if (amount > 0) ctx.store.insert('supplier_invoices', { number: docNumber(ctx.store, 'SINV'), supplier_id: o.supplier_id, po_id: o.id, receipt_id: grn.id, invoice_ref: d.invoice_ref || null, invoice_date: receivedDate, amount_kobo: amount, status: 'open', notes: firstDelivery && o.charges_kobo ? `Includes ${formatNaira(o.charges_kobo)} additional charges${o.charges_note ? ` (${o.charges_note})` : ''}` : null });
    const open = ctx.store.db.all('SELECT * FROM purchase_order_items WHERE po_id=? AND is_removed=0', o.id).some((i: any) => i.qty_milli - i.received_milli - i.damaged_milli > 0);
    ctx.store.update('purchase_orders', o.id, open ? { status: 'partially_received' } : { status: 'fully_received', closed_at: new Date().toISOString() });
    audit(ctx, 'po.goods_received', 'purchase_orders', o.id, { number: o.number, receipt: grn.number, location: ctx.store.find('locations', o.warehouse_id)?.name, value: goodsKobo, complete: !open, delivery_note: d.delivery_note_ref, invoice_ref: d.invoice_ref });
    return getPO(ctx, o.id);
  });
}

// ---------------------------------------------------------------- supplier payments
export function paySupplier(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'purchasing.pay');
  const d = parse(z.object({ supplier_id: z.string(), invoice_id: z.string().optional().nullable(), po_id: z.string().optional().nullable(), amount_kobo: Kobo.refine((v) => v > 0, 'Enter an amount'), method: z.enum(['cash', 'transfer', 'pos', 'other']),
    paid_date: DateStr.optional(), reference: z.string().max(80).optional().nullable(), note: z.string().max(200).optional().nullable(), idempotency_key: z.string().min(8) }), input);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM supplier_payments WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return dup;
    const sup = ctx.store.find('suppliers', d.supplier_id);
    if (!sup) throw new AppError('NOT_FOUND', 'Supplier not found.');
    const date = d.paid_date ?? localDate();
    if (date > localDate()) throw new AppError('VALIDATION', 'The payment date is in the future.');
    let po_id = d.po_id ?? null;
    if (d.invoice_id) {
      const inv = ctx.store.find('supplier_invoices', d.invoice_id);
      if (!inv || inv.supplier_id !== d.supplier_id || inv.status !== 'open') throw new AppError('NOT_FOUND', 'Invoice not found.');
      const paid = ctx.store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM supplier_payments WHERE invoice_id=? AND status='completed'", inv.id)!.s;
      if (d.amount_kobo > inv.amount_kobo - paid) throw new AppError('VALIDATION', `That is more than this invoice still owes (${formatNaira(inv.amount_kobo - paid)}).`);
      po_id = inv.po_id;
    }
    const fig = supplierFigures(ctx.store, d.supplier_id);
    if (d.amount_kobo > fig.balance_kobo) throw new AppError('VALIDATION', `That is more than the hotel owes ${sup.name} (${formatNaira(Math.max(0, fig.balance_kobo))}).`);
    const row = ctx.store.insert('supplier_payments', { number: docNumber(ctx.store, 'SPAY'), supplier_id: d.supplier_id, invoice_id: d.invoice_id ?? null, po_id, amount_kobo: d.amount_kobo, method: d.method, paid_date: date, reference: d.reference || null, note: d.note || null, status: 'completed', recorded_by: ctx.user.id, idempotency_key: d.idempotency_key });
    audit(ctx, 'supplier.payment', 'supplier_payments', row.id, { number: row.number, supplier: sup.name, amount: d.amount_kobo, method: d.method, reference: d.reference, balance_after: fig.balance_kobo - d.amount_kobo });
    return row;
  });
}
export function reverseSupplierPayment(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(200), override: OverrideSchema }), input);
  const by = authorize(ctx, 'purchasing.approve', d.override);
  const p = ctx.store.find('supplier_payments', d.id);
  if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
  if (p.status === 'reversed') throw new AppError('CONFLICT', 'This payment was already reversed.');
  const row = ctx.store.update('supplier_payments', p.id, { status: 'reversed', reversal_reason: d.reason, reversed_by: by.id });
  audit(ctx, 'supplier.payment_reverse', 'supplier_payments', p.id, { number: p.number, amount: p.amount_kobo, reason: d.reason, authorised_by: by.username });
  return row;
}
export function listSupplierPayments(ctx: Ctx, f: { supplier_id?: string; from?: string; to?: string } = {}) {
  requireAny(ctx, ['suppliers.view', 'purchasing.view', 'purchasing.pay']);
  return ctx.store.db.all(`SELECT p.*, s.name AS supplier_name, u.full_name AS recorded_by_name, po.number AS po_number, i.invoice_ref FROM supplier_payments p JOIN suppliers s ON s.id=p.supplier_id JOIN users u ON u.id=p.recorded_by
    LEFT JOIN purchase_orders po ON po.id=p.po_id LEFT JOIN supplier_invoices i ON i.id=p.invoice_id ORDER BY p.paid_date DESC, p.created_at DESC LIMIT 1000`)
    .filter((p: any) => (!f.supplier_id || p.supplier_id === f.supplier_id) && (!f.from || p.paid_date >= f.from) && (!f.to || p.paid_date <= f.to));
}
export function listSupplierInvoices(ctx: Ctx, f: { supplier_id?: string; unpaid_only?: boolean } = {}) {
  requireAny(ctx, ['suppliers.view', 'purchasing.view', 'purchasing.pay']);
  return ctx.store.db.all(`SELECT i.*, s.name AS supplier_name, po.number AS po_number, (SELECT COALESCE(SUM(amount_kobo),0) FROM supplier_payments p WHERE p.invoice_id=i.id AND p.status='completed') AS paid_kobo
    FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN purchase_orders po ON po.id=i.po_id WHERE i.status='open' ORDER BY i.invoice_date DESC LIMIT 1000`)
    .map((i: any) => ({ ...i, outstanding_kobo: i.amount_kobo - i.paid_kobo }))
    .filter((i: any) => (!f.supplier_id || i.supplier_id === f.supplier_id) && (!f.unpaid_only || i.outstanding_kobo > 0));
}
export function pendingPOs(ctx: Ctx) { return listPOs(ctx, { status: 'pending_approval' }); }
