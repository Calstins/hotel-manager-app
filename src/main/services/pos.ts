import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { shortCode } from '../core/ids';
import { ImageSchema } from '../core/image';
import { localDate } from '@shared/dates';
import { MAX_AMOUNT_KOBO, formatNaira } from '@shared/money';
import { ensureInvoice } from './billing';
import { deductForOrder } from './recipes';
import { priceFor } from './pricing';

const Kobo = z.number().int().min(0).max(MAX_AMOUNT_KOBO);

// ---------- menu & tables ----------
export function listMenu(ctx: Ctx, includeInactive = false) {
  requirePerm(ctx, 'pos.view');
  const cats = ctx.store.db.all(`SELECT * FROM menu_categories ${includeInactive ? '' : 'WHERE is_active=1'} ORDER BY sort_order, name`);
  const items = ctx.store.db.all(`SELECT * FROM menu_items ${includeInactive ? '' : 'WHERE is_active=1'} ORDER BY name COLLATE NOCASE`);
  const pr = ctx.store.db.all<any>('SELECT menu_item_id, price_category_id, price_kobo FROM menu_item_prices WHERE is_active=1');
  const by = new Map<string, Record<string, number>>(); for (const p of pr) { const m = by.get(p.menu_item_id) ?? {}; m[p.price_category_id] = p.price_kobo; by.set(p.menu_item_id, m); }
  return { categories: cats, items: items.map((i: any) => ({ ...i, prices: by.get(i.id) ?? {} })) }; // `prices`: price category id → price, so the order screen can show the right price
}
export function saveMenuCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.menu_manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(60), kind: z.enum(['food', 'drink']), sort_order: z.number().int().default(0), is_active: z.boolean().default(true) }), input);
  const dup = ctx.store.db.get('SELECT id FROM menu_categories WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '');
  if (dup) throw new AppError('CONFLICT', 'A menu category with that name exists.');
  const body = { name: d.name, kind: d.kind, sort_order: d.sort_order, is_active: d.is_active ? 1 : 0 };
  const row = d.id ? ctx.store.update('menu_categories', d.id, body) : ctx.store.insert('menu_categories', body);
  audit(ctx, d.id ? 'menu.category_update' : 'menu.category_create', 'menu_categories', row.id, body);
  return row;
}
export function saveMenuItem(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.menu_manage');
  const d = parse(z.object({ id: z.string().optional(), category_id: z.string(), name: z.string().trim().min(1).max(80), description: z.string().max(200).optional().nullable(), price_kobo: Kobo, station: z.enum(['kitchen', 'bar']), is_available: z.boolean().default(true), is_active: z.boolean().default(true), image: ImageSchema.nullable().optional() }), input);
  if (!ctx.store.find('menu_categories', d.category_id)) throw new AppError('NOT_FOUND', 'Category not found.');
  const body = { category_id: d.category_id, name: d.name, ...(d.description !== undefined ? { description: d.description || null } : {}), price_kobo: d.price_kobo, station: d.station, is_available: d.is_available ? 1 : 0, is_active: d.is_active ? 1 : 0, ...(d.image !== undefined ? { image: d.image } : {}) };
  const row = d.id ? ctx.store.update('menu_items', d.id, body) : ctx.store.insert('menu_items', body);
  audit(ctx, d.id ? 'menu.item_update' : 'menu.item_create', 'menu_items', row.id, { ...body, image: d.image ? '[picture]' : d.image });
  return row;
}
export function listTables(ctx: Ctx) {
  requirePerm(ctx, 'pos.view');
  return ctx.store.db.all(`SELECT t.*, (SELECT COUNT(*) FROM orders o WHERE o.table_id=t.id AND o.status='open') AS open_orders FROM pos_tables t WHERE t.is_active=1 ORDER BY t.name`);
}
export function saveTable(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.menu_manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(30), seats: z.number().int().min(1).max(50).default(4), is_active: z.boolean().default(true) }), input);
  const dup = ctx.store.db.get('SELECT id FROM pos_tables WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '');
  if (dup) throw new AppError('CONFLICT', 'A table with that name exists.');
  const body = { name: d.name, seats: d.seats, is_active: d.is_active ? 1 : 0 };
  const row = d.id ? ctx.store.update('pos_tables', d.id, body) : ctx.store.insert('pos_tables', body);
  audit(ctx, d.id ? 'pos.table_update' : 'pos.table_create', 'pos_tables', row.id, body);
  return row;
}

// ---------- orders ----------
export function orderTotals(ctx: Ctx, orderId: string) {
  const o = ctx.store.find('orders', orderId)!;
  const sub = ctx.store.db.get<{ s: number }>("SELECT COALESCE(SUM(quantity*unit_kobo),0) s FROM order_items WHERE order_id=? AND status<>'void'", orderId)!.s;
  const paid = ctx.store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM payments WHERE order_id=? AND status='completed'", orderId)!.s;
  const total = Math.max(0, sub - o.discount_kobo);
  return { subtotal_kobo: sub, discount_kobo: o.discount_kobo, total_kobo: total, paid_kobo: paid, balance_kobo: total - paid };
}
/** Pending → Preparing → Ready → Served → Completed (paid / charged to room) or Cancelled. */
export function displayStatus(o: { status: string }, items: { status: string }[]): 'pending' | 'preparing' | 'ready' | 'served' | 'completed' | 'cancelled' {
  if (o.status === 'void') return 'cancelled';
  if (o.status === 'paid' || o.status === 'room_charged') return 'completed';
  const live = items.filter((i) => i.status !== 'void');
  if (!live.length || live.every((i) => i.status === 'new' || i.status === 'sent')) return 'pending';
  if (live.every((i) => i.status === 'served')) return 'served';
  if (live.some((i) => i.status === 'preparing' || i.status === 'sent' || i.status === 'new')) return 'preparing';
  return 'ready';
}
export function getOrder(ctx: Ctx, id: string) {
  requirePerm(ctx, 'pos.view');
  const o = ctx.store.db.get(
    `SELECT o.*, t.name AS table_name, g.full_name AS guest_name, u.full_name AS staff_name FROM orders o LEFT JOIN pos_tables t ON t.id=o.table_id LEFT JOIN guests g ON g.id=o.guest_id LEFT JOIN users u ON u.id=o.created_by WHERE o.id=?`, id);
  if (!o) throw new AppError('NOT_FOUND', 'Order not found.');
  const items = ctx.store.db.all('SELECT * FROM order_items WHERE order_id=? ORDER BY created_at, rowid', id);
  const payments = ctx.store.db.all('SELECT * FROM payments WHERE order_id=? ORDER BY paid_at', id);
  const inv = o.invoice_id ? ctx.store.find('invoices', o.invoice_id) : null;
  const refunds = ctx.store.db.all("SELECT f.*, u.full_name AS refunded_by_name FROM refunds f JOIN users u ON u.id=f.refunded_by WHERE f.order_id=? AND f.status='completed' ORDER BY f.refunded_at", id);
  return { ...o, items, payments, refunds, refunded_kobo: refunds.reduce((s: number, r: any) => s + r.amount_kobo, 0), invoice_number: inv?.number ?? null, display_status: displayStatus(o, items), ...orderTotals(ctx, id) };
}
/** Orders closed while empty carry one of these reasons; they are hidden from every list so they leave no trace in sales history. */
const EMPTY_REASONS = ['Empty order closed', 'Empty order deleted'];
export function listOrders(ctx: Ctx, f: { status?: string; date?: string } = {}) {
  requirePerm(ctx, 'pos.view');
  const mine = !ctx.perms.has('pos.pay') && !ctx.perms.has('reports.view') && ctx.perms.has('pos.order');
  return ctx.store.db.all(
    `SELECT o.*, t.name AS table_name, u.full_name AS staff_name FROM orders o LEFT JOIN pos_tables t ON t.id=o.table_id LEFT JOIN users u ON u.id=o.created_by ORDER BY o.created_at DESC`)
    .filter((o) => !(o.status === 'void' && EMPTY_REASONS.includes(o.void_reason)) && (!mine || o.created_by === ctx.user.id) && (!f.status || o.status === f.status) && (!f.date || o.created_at.slice(0, 10) === f.date || (o.closed_at ?? '').slice(0, 10) === f.date))
    .slice(0, 300).map((o) => ({ ...o, display_status: displayStatus(o, ctx.store.db.all('SELECT status FROM order_items WHERE order_id=?', o.id)), ...orderTotals(ctx, o.id) }));
}

export function openOrder(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.order');
  const d = parse(z.object({ table_id: z.string().optional().nullable(), kind: z.enum(['dine_in', 'takeaway', 'room']).default('dine_in'), guest_id: z.string().optional().nullable(), note: z.string().max(200).optional().nullable(), price_category_id: z.string().optional().nullable() }), input);
  if (d.kind === 'dine_in' && !d.table_id) throw new AppError('VALIDATION', 'Select a table for a dine-in order.');
  const pc = d.price_category_id ? ctx.store.find('price_categories', d.price_category_id) : null;
  if (d.price_category_id && (!pc || !pc.is_active)) throw new AppError('NOT_FOUND', 'Price category not found.');
  // A waiter only sees their own orders, so the order screen cannot open a colleague's order for them. Without this check a second bill would silently be started on a table that is already in use.
  if (d.kind === 'dine_in' && d.table_id && !ctx.perms.has('pos.pay') && !ctx.perms.has('reports.view')) {
    const busy = ctx.store.db.get<any>("SELECT o.created_by, u.full_name AS who, t.name AS tname FROM orders o LEFT JOIN users u ON u.id=o.created_by LEFT JOIN pos_tables t ON t.id=o.table_id WHERE o.table_id=? AND o.status='open' AND o.created_by<>? LIMIT 1", d.table_id, ctx.user.id);
    if (busy) throw new AppError('CONFLICT', `Table ${busy.tname} already has an open order started by ${busy.who ?? 'a colleague'}. Ask them, or a manager, to add to it.`);
  }
  let num = ''; do { num = `ORD-${String(ctx.store.nextCounter('order')).padStart(5, '0')}`; } while (ctx.store.db.get('SELECT 1 AS x FROM orders WHERE number=?', num)); // never reuse a number already on this PC (e.g. orders that arrived from another PC)
  const o = ctx.store.insert('orders', { number: num, price_category_id: pc?.id ?? null, price_category_name: pc?.name ?? null, table_id: d.table_id ?? null, kind: d.kind, guest_id: d.guest_id ?? null, status: 'open', discount_kobo: 0, note: d.note ?? null, created_by: ctx.user.id });
  audit(ctx, 'pos.order_open', 'orders', o.id, { number: o.number });
  return getOrder(ctx, o.id);
}
function mutableOrder(ctx: Ctx, id: string) {
  const o = ctx.store.find('orders', id);
  if (!o) throw new AppError('NOT_FOUND', 'Order not found.');
  if (o.status !== 'open') throw new AppError('CONFLICT', 'This order is already closed.');
  return o;
}
export function addItem(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.order');
  const d = parse(z.object({ order_id: z.string(), menu_item_id: z.string(), quantity: z.number().int().min(1).max(100).default(1), note: z.string().max(120).optional().nullable() }), input);
  return ctx.store.db.tx(() => {
    const ord = mutableOrder(ctx, d.order_id);
    const m = ctx.store.find('menu_items', d.menu_item_id);
    if (!m || !m.is_active) throw new AppError('NOT_FOUND', 'Menu item not found.');
    if (!m.is_available) throw new AppError('UNAVAILABLE', `${m.name} is currently unavailable.`);
    // Tapping the same item again adds to the line that has not been sent yet, instead of starting a second line. Lines already sent stay as they are, so the kitchen sees new additions as new.
    const same = ctx.store.db.get<any>("SELECT id, quantity FROM order_items WHERE order_id=? AND menu_item_id=? AND status='new' AND COALESCE(note,'')=?", d.order_id, m.id, d.note ?? '');
    if (same && same.quantity + d.quantity <= 100) ctx.store.update('order_items', same.id, { quantity: same.quantity + d.quantity });
    else ctx.store.insert('order_items', { order_id: d.order_id, menu_item_id: m.id, name: m.name, quantity: d.quantity, unit_kobo: priceFor(ctx, m as any, ord.price_category_id as any), station: m.station, status: 'new', note: d.note ?? null });
    return getOrder(ctx, d.order_id);
  });
}
/** Switch an open order to another price category. Free while the order is empty; once items are on it, an owner or manager must authorise (it re-prices every line). */
export function setOrderPriceCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.order');
  const d = parse(z.object({ order_id: z.string(), price_category_id: z.string().nullable(), override: OverrideSchema }), input);
  const pc = d.price_category_id ? ctx.store.find('price_categories', d.price_category_id) : null;
  if (d.price_category_id && (!pc || !pc.is_active)) throw new AppError('NOT_FOUND', 'Price category not found.');
  const live = ctx.store.db.all("SELECT * FROM order_items WHERE order_id=? AND status<>'void'", d.order_id);
  const by = live.length ? authorize(ctx, 'pos.discount', d.override) : null;
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    const before = orderTotals(ctx, o.id).subtotal_kobo;
    ctx.store.update('orders', o.id, { price_category_id: pc?.id ?? null, price_category_name: pc?.name ?? null });
    for (const it of live) { const m = ctx.store.find('menu_items', it.menu_item_id); if (m) { const price = priceFor(ctx, m as any, pc?.id ?? null); if (price !== it.unit_kobo) ctx.store.update('order_items', it.id, { unit_kobo: price }); } }
    audit(ctx, 'pos.price_category', 'orders', o.id, { from: o.price_category_name ?? 'Normal prices', to: pc?.name ?? 'Normal prices', subtotal_before: before, subtotal_after: orderTotals(ctx, o.id).subtotal_kobo, authorised_by: by?.username ?? null });
    return getOrder(ctx, o.id);
  });
}
export function setItemQty(ctx: Ctx, itemId: string, quantity: number) {
  requirePerm(ctx, 'pos.order');
  const it = ctx.store.find('order_items', itemId);
  if (!it) throw new AppError('NOT_FOUND', 'Item not found.');
  mutableOrder(ctx, it.order_id);
  if (it.status !== 'new') throw new AppError('CONFLICT', 'This item was already sent. Void it with authorisation instead.');
  if (!Number.isInteger(quantity) || quantity < 1) throw new AppError('VALIDATION', 'Quantity must be at least 1.');
  ctx.store.update('order_items', itemId, { quantity });
  return getOrder(ctx, it.order_id);
}
export function removeNewItem(ctx: Ctx, itemId: string) {
  requirePerm(ctx, 'pos.order');
  const it = ctx.store.find('order_items', itemId);
  if (!it) throw new AppError('NOT_FOUND', 'Item not found.');
  mutableOrder(ctx, it.order_id);
  if (it.status !== 'new') throw new AppError('CONFLICT', 'This item was already sent. Void it with authorisation instead.');
  ctx.store.update('order_items', itemId, { status: 'void', void_reason: 'Removed before sending' });
  return getOrder(ctx, it.order_id);
}
export function sendOrder(ctx: Ctx, orderId: string) {
  requirePerm(ctx, 'pos.order');
  return ctx.store.db.tx(() => {
    mutableOrder(ctx, orderId);
    const items = ctx.store.db.all("SELECT * FROM order_items WHERE order_id=? AND status='new'", orderId);
    if (!items.length) throw new AppError('VALIDATION', 'There is nothing new to send.');
    for (const it of items) ctx.store.update('order_items', it.id, { status: 'sent' });
    audit(ctx, 'pos.order_send', 'orders', orderId, { items: items.length });
    return { order: getOrder(ctx, orderId), sent: items };
  });
}
export function kitchenQueue(ctx: Ctx, station?: 'kitchen' | 'bar') {
  requireKitchen(ctx);
  return ctx.store.db.all(
    `SELECT oi.*, o.number AS order_number, o.kind, t.name AS table_name FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN pos_tables t ON t.id=o.table_id
     WHERE oi.status IN ('sent','preparing','ready') AND o.status IN ('open','paid','room_charged') ${station ? 'AND oi.station=?' : ''} ORDER BY oi.created_at`, ...(station ? [station] : []));
}
function requireKitchen(ctx: Ctx) { if (!ctx.perms.has('pos.kitchen') && !ctx.perms.has('pos.order')) requirePerm(ctx, 'pos.kitchen'); }
export function setItemStatus(ctx: Ctx, itemId: string, status: 'preparing' | 'ready' | 'served') {
  requireKitchen(ctx);
  const it = ctx.store.find('order_items', itemId);
  if (!it || it.status === 'void' || it.status === 'new') throw new AppError('NOT_FOUND', 'Item not available.');
  const order = ['sent', 'preparing', 'ready', 'served'];
  if (order.indexOf(status) <= order.indexOf(it.status)) throw new AppError('CONFLICT', `Item is already ${it.status}.`);
  return ctx.store.update('order_items', itemId, { status });
}
export function voidOrderItem(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ item_id: z.string(), reason: z.string().trim().min(3).max(160), override: OverrideSchema }), input);
  const by = authorize(ctx, 'pos.void', d.override);
  return ctx.store.db.tx(() => {
    const it = ctx.store.find('order_items', d.item_id);
    if (!it || it.status === 'void') throw new AppError('NOT_FOUND', 'Item not found.');
    mutableOrder(ctx, it.order_id);
    ctx.store.update('order_items', it.id, { status: 'void', void_reason: d.reason });
    audit(ctx, 'pos.item_void', 'orders', it.order_id, { item: it.name, qty: it.quantity, reason: d.reason, authorised_by: by.username });
    return getOrder(ctx, it.order_id);
  });
}
/** Delete (cancel) an order nothing has been sent or paid on, e.g. one opened by mistake. OWNER ONLY. Nothing reached the kitchen/bar or the till, so no further approval is needed. */
export function cancelUnsentOrder(ctx: Ctx, input: unknown) {
  if (ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Only the owner can delete an order. Ask the owner, or use Void order with a manager approval.');
  const d = parse(z.object({ order_id: z.string(), reason: z.string().trim().max(160).optional().nullable() }), input);
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    if (orderTotals(ctx, o.id).paid_kobo > 0) throw new AppError('CONFLICT', 'Payments were taken on this order. Reverse them first.');
    const sent = ctx.store.db.get("SELECT COUNT(*) AS n FROM order_items WHERE order_id=? AND status NOT IN ('new','void')", o.id) as { n: number };
    if (sent.n > 0) throw new AppError('CONFLICT', 'Items were already sent to the kitchen or bar. Use Void order (needs approval).');
    const reason = d.reason?.trim() || 'Cancelled before sending';
    for (const it of ctx.store.db.all("SELECT id FROM order_items WHERE order_id=? AND status<>'void'", o.id)) ctx.store.update('order_items', it.id, { status: 'void', void_reason: reason });
    ctx.store.update('orders', o.id, { status: 'void', void_reason: reason, closed_at: new Date().toISOString() });
    audit(ctx, 'pos.order_cancel', 'orders', o.id, { number: o.number, reason, items: 'unsent' });
    return getOrder(ctx, o.id);
  });
}
/** ANY user with order access can close an order that has nothing on it (no items, no payments), e.g. one opened by mistake. It is dropped quietly: hidden from the lists, no audit entry. */
export function discardEmptyOrder(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.order');
  const d = parse(z.object({ order_id: z.string() }), input);
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    const live = ctx.store.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM order_items WHERE order_id=? AND status<>'void'", o.id)!.n;
    const pays = ctx.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM payments WHERE order_id=?', o.id)!.n;
    if (live > 0 || pays > 0) throw new AppError('CONFLICT', 'This order has items on it, so it cannot be closed as empty.');
    ctx.store.update('orders', o.id, { status: 'void', void_reason: EMPTY_REASONS[0], closed_at: new Date().toISOString() });
    return { closed: true };
  });
}
/** Owner: delete every open order that has nothing on it (no items, no payments). */
export function cancelEmptyOrders(ctx: Ctx) {
  if (ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Only the owner can delete orders.');
  return ctx.store.db.tx(() => {
    const rows = ctx.store.db.all<any>("SELECT o.id, o.number FROM orders o WHERE o.status='open' AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.status<>'void') AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id)");
    for (const o of rows) ctx.store.update('orders', o.id, { status: 'void', void_reason: 'Empty order deleted', closed_at: new Date().toISOString() });
    audit(ctx, 'pos.empty_orders_deleted', 'orders', undefined, { count: rows.length, numbers: rows.map((r: any) => r.number) });
    return { deleted: rows.length };
  });
}
export function voidOrder(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ order_id: z.string(), reason: z.string().trim().min(3).max(160), override: OverrideSchema }), input);
  const by = authorize(ctx, 'pos.void', d.override);
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    if (orderTotals(ctx, o.id).paid_kobo > 0) throw new AppError('CONFLICT', 'Reverse the payments on this order first.');
    for (const it of ctx.store.db.all("SELECT id FROM order_items WHERE order_id=? AND status<>'void'", o.id)) ctx.store.update('order_items', it.id, { status: 'void', void_reason: d.reason });
    ctx.store.update('orders', o.id, { status: 'void', void_reason: d.reason, closed_at: new Date().toISOString() });
    audit(ctx, 'pos.order_void', 'orders', o.id, { number: o.number, reason: d.reason, authorised_by: by.username });
    return getOrder(ctx, o.id);
  });
}
export function discountOrder(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ order_id: z.string(), amount_kobo: Kobo, reason: z.string().trim().min(3).max(160), override: OverrideSchema }), input);
  const by = authorize(ctx, 'pos.discount', d.override);
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    const t = orderTotals(ctx, o.id);
    if (d.amount_kobo > t.subtotal_kobo) throw new AppError('VALIDATION', 'Discount exceeds the order amount.');
    ctx.store.update('orders', o.id, { discount_kobo: d.amount_kobo });
    audit(ctx, 'pos.discount', 'orders', o.id, { amount: d.amount_kobo, reason: d.reason, authorised_by: by.username });
    return getOrder(ctx, o.id);
  });
}

/** Part or all of the money back to the customer after an order was paid (a wrong item, a complaint). The sale stays on record; the refund is a separate entry. */
export function refundOrder(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.pay');
  const d = parse(z.object({ order_id: z.string(), amount_kobo: Kobo.refine((v) => v > 0), method: z.enum(['cash', 'transfer', 'pos', 'other']), reason: z.string().trim().min(3).max(200), idempotency_key: z.string().min(8), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.refund', d.override);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM refunds WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return { ...dup, duplicate: true };
    const o = ctx.store.find('orders', d.order_id);
    if (!o) throw new AppError('NOT_FOUND', 'Order not found.');
    if (o.status !== 'paid') throw new AppError('CONFLICT', 'Only a paid order can be refunded. A room charge is changed on the guest bill instead.');
    const t = orderTotals(ctx, o.id); const done = ctx.store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM refunds WHERE order_id=? AND status='completed'", o.id)!.s;
    const left = t.paid_kobo - done;
    if (d.amount_kobo > left) throw new AppError('VALIDATION', left > 0 ? `The most that can be refunded is ${formatNaira(left)}.` : 'This order has already been refunded in full.');
    const now = new Date();
    const row = ctx.store.insert('refunds', { reference: `REF-${localDate(now).replace(/-/g, '')}-${shortCode(5)}`, idempotency_key: d.idempotency_key, invoice_id: null, order_id: o.id, guest_id: o.guest_id ?? null, method: d.method, amount_kobo: d.amount_kobo, reason: d.reason, refunded_at: now.toISOString(), refunded_date: localDate(now), refunded_by: ctx.user.id, approved_by: by.id, status: 'completed' });
    audit(ctx, 'refund.record', 'refunds', row.id, { reference: row.reference, amount: d.amount_kobo, method: d.method, order: o.number, reason: d.reason, authorised_by: by.username });
    return { ...row, duplicate: false };
  });
}

export function payOrder(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.pay');
  const d = parse(z.object({ order_id: z.string(), payments: z.array(z.object({ method: z.enum(['cash', 'transfer', 'pos', 'other']), amount_kobo: Kobo.refine((v) => v > 0), idempotency_key: z.string().min(8) })).min(1) }), input);
  return ctx.store.db.tx(() => {
    const o = ctx.store.find('orders', d.order_id);
    if (!o) throw new AppError('NOT_FOUND', 'Order not found.');
    // idempotent replay: if every key already exists, return the settled order
    const existing = d.payments.filter((p) => ctx.store.db.get('SELECT 1 x FROM payments WHERE idempotency_key=?', p.idempotency_key));
    if (existing.length === d.payments.length) return getOrder(ctx, o.id);
    mutableOrder(ctx, o.id);
    const t = orderTotals(ctx, o.id);
    if (t.total_kobo <= 0) throw new AppError('VALIDATION', 'The order is empty.');
    const sum = d.payments.reduce((s, p) => s + p.amount_kobo, 0);
    if (sum !== t.balance_kobo) throw new AppError('VALIDATION', `Payments must add up to exactly ${formatNaira(t.balance_kobo)}.`);
    const now = new Date();
    for (const p of d.payments) {
      ctx.store.insert('payments', { reference: `POS-${localDate(now).replace(/-/g, '')}-${shortCode(5)}`, idempotency_key: p.idempotency_key, invoice_id: null, order_id: o.id, guest_id: o.guest_id, method: p.method, amount_kobo: p.amount_kobo, status: 'completed', paid_at: now.toISOString(), paid_date: localDate(now), received_by: ctx.user.id, note: `Order ${o.number}` });
    }
    ctx.store.update('orders', o.id, { status: 'paid', closed_at: now.toISOString() });
    deductForOrder(ctx, o.id); // stock-controlled items leave the outlet store now (refused as a whole if there is not enough)
    for (const it of ctx.store.db.all("SELECT id FROM order_items WHERE order_id=? AND status='new'", o.id)) ctx.store.update('order_items', it.id, { status: 'sent' });
    audit(ctx, 'pos.order_paid', 'orders', o.id, { number: o.number, total: t.total_kobo });
    return getOrder(ctx, o.id);
  });
}

export function chargeToRoom(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.pay');
  const d = parse(z.object({ order_id: z.string(), reservation_id: z.string() }), input);
  return ctx.store.db.tx(() => {
    const o = mutableOrder(ctx, d.order_id);
    const res = ctx.store.find('reservations', d.reservation_id);
    if (!res || res.status !== 'checked_in') throw new AppError('CONFLICT', 'The guest must be checked in to charge to a room.');
    const t = orderTotals(ctx, o.id);
    if (t.total_kobo <= 0) throw new AppError('VALIDATION', 'The order is empty.');
    if (t.paid_kobo > 0) throw new AppError('CONFLICT', 'This order already has payments.');
    const inv = ensureInvoice(ctx, res.id);
    if (inv.status !== 'open') throw new AppError('CONFLICT', 'The guest invoice is closed.');
    ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'pos', description: `Restaurant/Bar ${o.number}`, quantity: 1, unit_kobo: t.total_kobo, amount_kobo: t.total_kobo, order_id: o.id, status: 'active', created_by: ctx.user.id });
    ctx.store.update('orders', o.id, { status: 'room_charged', invoice_id: inv.id, guest_id: res.guest_id, closed_at: new Date().toISOString() });
    deductForOrder(ctx, o.id);
    for (const it of ctx.store.db.all("SELECT id FROM order_items WHERE order_id=? AND status='new'", o.id)) ctx.store.update('order_items', it.id, { status: 'sent' });
    audit(ctx, 'pos.charge_to_room', 'orders', o.id, { number: o.number, reservation: res.code, total: t.total_kobo });
    return getOrder(ctx, o.id);
  });
}
