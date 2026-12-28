import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { MAX_AMOUNT_KOBO } from '@shared/money';

const Kobo = z.number().int().min(0).max(MAX_AMOUNT_KOBO);

/** Price categories (e.g. VIP, Club, Open bar). A menu item has one normal price and, optionally, a different price for each category. */
export function listPriceCategories(ctx: Ctx, includeInactive = false) {
  requirePerm(ctx, 'pos.view');
  return ctx.store.db.all(`SELECT * FROM price_categories ${includeInactive ? '' : 'WHERE is_active=1'} ORDER BY sort_order, name COLLATE NOCASE`);
}

export function savePriceCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pricing.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(40), description: z.string().trim().max(160).optional().nullable(), sort_order: z.number().int().min(0).max(999).default(0), location_id: z.string().optional().nullable(), is_active: z.boolean().default(true) }), input);
  const dup = ctx.store.db.get('SELECT id FROM price_categories WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '');
  if (dup) throw new AppError('CONFLICT', 'A price category with that name already exists.');
  if (d.location_id) { const l = ctx.store.find('locations', d.location_id); if (!l || l.kind !== 'outlet') throw new AppError('VALIDATION', 'Choose an outlet store.'); }
  const body = { location_id: d.location_id || null, name: d.name, description: d.description || null, sort_order: d.sort_order, is_active: d.is_active ? 1 : 0 };
  const row = d.id ? ctx.store.update('price_categories', d.id, body) : ctx.store.insert('price_categories', body);
  audit(ctx, d.id ? 'pricing.category_update' : 'pricing.category_create', 'price_categories', row.id, body);
  return row;
}

/** Every menu item with its normal price and the price in each category (null = same as the normal price). */
export function priceMatrix(ctx: Ctx) {
  requirePerm(ctx, 'pricing.manage');
  const categories = ctx.store.db.all('SELECT * FROM price_categories WHERE is_active=1 ORDER BY sort_order, name COLLATE NOCASE');
  const items = ctx.store.db.all(`SELECT i.id, i.name, i.price_kobo, i.station, i.is_active, c.name AS category FROM menu_items i JOIN menu_categories c ON c.id=i.category_id WHERE i.is_active=1 ORDER BY c.sort_order, c.name, i.name COLLATE NOCASE`);
  const prices = ctx.store.db.all('SELECT menu_item_id, price_category_id, price_kobo FROM menu_item_prices WHERE is_active=1');
  const by = new Map<string, Record<string, number>>();
  for (const p of prices) { const m = by.get(p.menu_item_id) ?? {}; m[p.price_category_id] = p.price_kobo; by.set(p.menu_item_id, m); }
  return { categories, items: items.map((i) => ({ ...i, prices: by.get(i.id) ?? {} })) };
}

/** Prices of one item in every category (used on the menu item form). */
export function itemPrices(ctx: Ctx, menuItemId: string) {
  requirePerm(ctx, 'pos.view');
  return ctx.store.db.all('SELECT price_category_id, price_kobo FROM menu_item_prices WHERE menu_item_id=? AND is_active=1', menuItemId);
}

/** Set (or clear, with null) the price of one item in one category. */
export function setItemPrice(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pricing.manage');
  const d = parse(z.object({ menu_item_id: z.string(), price_category_id: z.string(), price_kobo: Kobo.nullable() }), input);
  return ctx.store.db.tx(() => applyItemPrice(ctx, d));
}

/** Shared by the price screen and the starter-menu pricing step. Caller has checked pricing.manage and runs it inside a transaction. */
export function applyItemPrice(ctx: Ctx, d: { menu_item_id: string; price_category_id: string; price_kobo: number | null }) {
  if (!ctx.store.find('menu_items', d.menu_item_id)) throw new AppError('NOT_FOUND', 'Menu item not found.');
  if (!ctx.store.find('price_categories', d.price_category_id)) throw new AppError('NOT_FOUND', 'Price category not found.');
  const ex = ctx.store.db.get('SELECT * FROM menu_item_prices WHERE menu_item_id=? AND price_category_id=?', d.menu_item_id, d.price_category_id);
  if (d.price_kobo == null) { if (ex && ex.is_active) ctx.store.update('menu_item_prices', ex.id, { is_active: 0 }); }
  else if (ex) { if (ex.price_kobo !== d.price_kobo || !ex.is_active) ctx.store.update('menu_item_prices', ex.id, { price_kobo: d.price_kobo, is_active: 1 }); }
  else ctx.store.insert('menu_item_prices', { menu_item_id: d.menu_item_id, price_category_id: d.price_category_id, price_kobo: d.price_kobo, is_active: 1 });
  audit(ctx, 'pricing.item_price', 'menu_items', d.menu_item_id, { category: d.price_category_id, price_kobo: d.price_kobo, was: ex?.is_active ? ex.price_kobo : null });
  return { ok: true };
}

/** The price a guest in this category pays for an item: the category price when one is set, otherwise the normal price. */
export function priceFor(ctx: Ctx, item: { id: string; price_kobo: number }, categoryId: string | null | undefined): number {
  if (!categoryId) return item.price_kobo;
  const p = ctx.store.db.get<{ price_kobo: number }>('SELECT price_kobo FROM menu_item_prices WHERE menu_item_id=? AND price_category_id=? AND is_active=1', item.id, categoryId);
  return p ? p.price_kobo : item.price_kobo;
}
