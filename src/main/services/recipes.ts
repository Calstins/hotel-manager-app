import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { balance, fromMilli, postMovement, requireLocation, toBaseMilli, valueKobo } from './inventory';

/**
 * Restaurant ↔ stock link. A menu item can have a recipe (its ingredients per portion) and the outlet store they come from.
 * A bottled drink is simply a recipe with one ingredient. When an order is PAID or CHARGED TO A ROOM the ingredients are deducted from that outlet;
 * cancelled/open orders never touch stock; refunding a paid order reverses (or writes off) what was deducted. Items without a recipe are not stock-controlled.
 */
export function getRecipe(ctx: Ctx, menuItemId: string) {
  requireAny(ctx, ['recipes.manage', 'pos.menu_manage', 'pos.view', 'products.view']);
  const r = ctx.store.db.get('SELECT r.*, l.name AS location_name FROM recipes r JOIN locations l ON l.id=r.location_id WHERE r.menu_item_id=?', menuItemId);
  if (!r) return null;
  const ingredients = ctx.store.db.all(`SELECT ri.*, p.name AS product_name, p.sku, u.abbr AS unit_abbr, p.purchase_price_kobo AS cost_kobo FROM recipe_ingredients ri JOIN products p ON p.id=ri.product_id JOIN units u ON u.id=p.unit_id WHERE ri.recipe_id=? AND ri.is_active=1 ORDER BY p.name COLLATE NOCASE`, r.id)
    .map((i: any) => ({ ...i, cost_per_portion_kobo: valueKobo(i.qty_milli, i.cost_kobo) }));
  return { ...r, ingredients, cost_per_portion_kobo: ingredients.reduce((s: number, i: any) => s + i.cost_per_portion_kobo, 0) };
}
export function saveRecipe(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'recipes.manage');
  const d = parse(z.object({ menu_item_id: z.string(), location_id: z.string(), note: z.string().max(200).optional().nullable(), ingredients: z.array(z.object({ product_id: z.string(), qty: z.number(), unit_id: z.string().optional().nullable() })).max(40) }), input);
  const item = ctx.store.find('menu_items', d.menu_item_id);
  if (!item) throw new AppError('NOT_FOUND', 'Menu item not found.');
  const loc = ctx.store.find('locations', d.location_id);
  if (!loc || !loc.is_active) throw new AppError('NOT_FOUND', 'Location not found.');
  const seen = new Set<string>();
  const lines = d.ingredients.map((l) => {
    if (seen.has(l.product_id)) throw new AppError('VALIDATION', 'An ingredient appears twice. Combine the quantities.');
    seen.add(l.product_id);
    const p = ctx.store.find('products', l.product_id);
    if (!p || !p.is_active) throw new AppError('NOT_FOUND', 'An ingredient was not found.');
    return { product_id: l.product_id, qty_milli: toBaseMilli(ctx.store, l.product_id, l.unit_id, l.qty, `Quantity of ${p.name}`) };
  });
  return ctx.store.db.tx(() => {
    const before = getRecipe(ctx, item.id);
    const cur = ctx.store.db.get('SELECT * FROM recipes WHERE menu_item_id=?', item.id);
    const rec = cur ? ctx.store.update('recipes', cur.id, { location_id: d.location_id, note: d.note ?? null }) : ctx.store.insert('recipes', { menu_item_id: item.id, location_id: d.location_id, note: d.note ?? null });
    const existing = new Map(ctx.store.db.all('SELECT * FROM recipe_ingredients WHERE recipe_id=?', rec.id).map((i: any) => [i.product_id, i]));
    for (const l of lines) {
      const e = existing.get(l.product_id);
      if (e) { if (e.qty_milli !== l.qty_milli || !e.is_active) ctx.store.update('recipe_ingredients', e.id, { qty_milli: l.qty_milli, is_active: 1 }); existing.delete(l.product_id); }
      else ctx.store.insert('recipe_ingredients', { recipe_id: rec.id, product_id: l.product_id, qty_milli: l.qty_milli, is_active: 1 });
    }
    for (const e of existing.values()) if (e.is_active) ctx.store.update('recipe_ingredients', e.id, { is_active: 0 });
    audit(ctx, 'recipe.save', 'menu_items', item.id, { item: item.name, location: loc.name, before: before && before.ingredients.map((i: any) => ({ p: i.product_name, q: fromMilli(i.qty_milli) })), after: lines.map((l) => ({ product_id: l.product_id, q: fromMilli(l.qty_milli) })) });
    return getRecipe(ctx, item.id);
  });
}
/** menu_item_id → { portions available, cost per portion } for every item that has a recipe. */
export function menuStock(ctx: Ctx) {
  requirePerm(ctx, 'pos.view');
  const out: Record<string, { portions: number | null; cost_kobo: number; location: string }> = {};
  for (const r of ctx.store.db.all<any>('SELECT r.id, r.menu_item_id, r.location_id, l.name AS location_name FROM recipes r JOIN locations l ON l.id=r.location_id')) {
    const ings = ctx.store.db.all<any>('SELECT ri.product_id, ri.qty_milli, p.purchase_price_kobo FROM recipe_ingredients ri JOIN products p ON p.id=ri.product_id WHERE ri.recipe_id=? AND ri.is_active=1', r.id);
    if (!ings.length) continue;
    const portions = Math.max(0, Math.min(...ings.map((i) => Math.floor(balance(ctx.store, i.product_id, r.location_id) / i.qty_milli))));
    out[r.menu_item_id] = { portions, cost_kobo: ings.reduce((s, i) => s + valueKobo(i.qty_milli, i.purchase_price_kobo), 0), location: r.location_name };
  }
  return out;
}

/** Called inside the payment / charge-to-room transaction. Idempotent per order line + ingredient. Throws INSUFFICIENT_STOCK (unless negative stock is allowed) so the sale is refused, not half-done. */
export function deductForOrder(ctx: Ctx, orderId: string) {
  const o = ctx.store.find('orders', orderId);
  if (!o) return 0;
  let n = 0;
  // a price list can sell DRINKS from its own outlet store (VIP list -> VIP bar, Club list -> Club); food always comes from the recipe's outlet (the kitchen), at the normal price
  const pcLoc = o.price_category_id ? (ctx.store.find('price_categories', o.price_category_id)?.location_id ?? null) : null;
  for (const it of ctx.store.db.all<any>("SELECT * FROM order_items WHERE order_id=? AND status<>'void'", orderId)) {
    if (!it.menu_item_id) continue;
    const rec = ctx.store.db.get<any>('SELECT * FROM recipes WHERE menu_item_id=?', it.menu_item_id);
    if (!rec) continue;
    for (const ing of ctx.store.db.all<any>('SELECT * FROM recipe_ingredients WHERE recipe_id=? AND is_active=1', rec.id)) {
      const qty = ing.qty_milli * it.quantity;
      if (qty > 2_000_000_000) throw new AppError('VALIDATION', 'Quantity too large.');
      const r = postMovement(ctx, { product_id: ing.product_id, location_id: (it.station === 'bar' ? pcLoc : null) ?? rec.location_id, qty_milli: -qty, type: 'sale', ref_type: 'order', ref_id: orderId, reference_no: o.number, reason: `Sold: ${it.name} × ${it.quantity}`, idempotency_key: `sale:${it.id}:${ing.id}` });
      if (!r.duplicate) n++;
    }
  }
  return n;
}
/** Undo the stock effect of a settled order that is being refunded. restock=false means the food/drink was already prepared and is written off (the sale deduction stands). */
export function reverseOrderStock(ctx: Ctx, orderId: string, restock: boolean, reason: string) {
  if (!restock) return { restored: 0 };
  let n = 0;
  for (const m of ctx.store.db.all<any>("SELECT * FROM stock_movements WHERE ref_type='order' AND ref_id=? AND movement_type='sale'", orderId)) {
    const r = postMovement(ctx, { product_id: m.product_id, location_id: m.location_id, qty_milli: -m.qty_milli, type: 'sale_reversal', unit_cost_kobo: m.unit_cost_kobo, ref_type: 'order', ref_id: orderId, reference_no: m.reference_no, reason: `Refund: ${reason}`, reverses_id: m.id, idempotency_key: `salerev:${m.id}` });
    if (!r.duplicate) n++;
  }
  return { restored: n };
}

/** Refund a settled restaurant order: payments are reversed (never deleted), a room charge is voided, stock is restored or written off, everything is audited. */
export function refundOrder(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ order_id: z.string(), reason: z.string().trim().min(3).max(200), restock: z.boolean().default(true), override: OverrideSchema }), input);
  const by = authorize(ctx, 'pos.void', d.override);
  return ctx.store.db.tx(() => {
    const o = ctx.store.find('orders', d.order_id);
    if (!o) throw new AppError('NOT_FOUND', 'Order not found.');
    if (!['paid', 'room_charged'].includes(o.status)) throw new AppError('CONFLICT', o.status === 'void' ? 'This order is already cancelled.' : 'Only a settled order can be refunded. Void an open order instead.');
    if (ctx.store.db.get("SELECT 1 x FROM refunds WHERE order_id=? AND status='completed'", o.id)) throw new AppError('CONFLICT', 'Part of this order has already been refunded in cash. The whole order cannot be cancelled now.');
    const now = new Date().toISOString();
    if (o.status === 'room_charged') {
      const inv = o.invoice_id ? ctx.store.find('invoices', o.invoice_id) : null;
      if (!inv || inv.status !== 'open') throw new AppError('CONFLICT', 'The guest invoice is already closed. Use Billing to adjust it with authorisation.');
      for (const li of ctx.store.db.all("SELECT id FROM invoice_items WHERE order_id=? AND status='active'", o.id)) ctx.store.update('invoice_items', li.id, { status: 'void', void_reason: `Refund: ${d.reason}` });
    }
    let refunded = 0;
    for (const p of ctx.store.db.all("SELECT * FROM payments WHERE order_id=? AND status='completed'", o.id)) { ctx.store.update('payments', p.id, { status: 'reversed', reversal_reason: `Order refund: ${d.reason}`, reversed_by: by.id, reversed_at: now }); refunded += p.amount_kobo; }
    ctx.store.update('orders', o.id, { status: 'void', void_reason: `Refunded: ${d.reason}` });
    const stock = reverseOrderStock(ctx, o.id, d.restock, d.reason);
    audit(ctx, 'pos.order_refund', 'orders', o.id, { number: o.number, reason: d.reason, refunded, restock: d.restock, stock_lines_restored: stock.restored, authorised_by: by.username, previous_status: o.status });
    return { order_id: o.id, refunded_kobo: refunded, stock_restored: stock.restored };
  });
}
export { requireLocation };
