import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { MAX_AMOUNT_KOBO } from '@shared/money';
import { audit } from './audit';
import template from '../data/catalog-template.json';

/**
 * Starter product catalogue for the bar and restaurant POS (same data as the AyoHotel starter catalogue).
 * Importing creates menu categories and items as unpriced DRAFTS (inactive, ₦0) so nothing can be sold
 * until the owner has set real prices. Re-importing never duplicates: items are matched by category + name.
 */
const DRINK_SLUGS = new Set(['beer', 'rum', 'wine', 'champaign', 'mocktail', 'water-and-soft-drinks', 'energy-drink', 'whisky', 'liquor-and-gin', 'sparklin-wine', 'vodka', 'tots-and-shot', 'shisha']);
const kindOf = (slug: string) => (DRINK_SLUGS.has(slug) ? 'drink' : 'food') as 'drink' | 'food';
const key = (s: string) => s.trim().toLowerCase();

import { applyItemPrice } from './pricing';
export function templateOverview(ctx: Ctx) {
  requirePerm(ctx, 'pos.menu_manage');
  const db = ctx.store.db;
  return template.categories.map((c) => {
    const products = template.products.filter((p) => p.categorySlug === c.slug);
    const cat = db.get<{ id: string }>('SELECT id FROM menu_categories WHERE lower(name)=lower(?)', c.name);
    const have = cat ? new Set(db.all<{ name: string }>('SELECT name FROM menu_items WHERE category_id=?', cat.id).map((r) => key(r.name))) : new Set<string>();
    return { slug: c.slug, name: c.name, kind: kindOf(c.slug), station: kindOf(c.slug) === 'drink' ? 'bar' : 'kitchen', product_count: products.length, imported_count: products.filter((p) => have.has(key(p.name))).length };
  });
}

export function importTemplate(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.menu_manage');
  const d = parse(z.object({ slugs: z.array(z.string()).min(1).max(60) }), input);
  const slugs = [...new Set(d.slugs)];
  const unknown = slugs.filter((s) => !template.categories.some((c) => c.slug === s));
  if (unknown.length) throw new AppError('VALIDATION', `Unknown starter categories: ${unknown.join(', ')}`);
  const db = ctx.store.db;
  return db.tx(() => {
    let categories = 0, items = 0, skipped = 0;
    for (const slug of slugs) {
      const c = template.categories.find((x) => x.slug === slug)!;
      let cat: { id: string } | undefined = db.get<{ id: string }>('SELECT id FROM menu_categories WHERE lower(name)=lower(?)', c.name);
      if (!cat) { cat = ctx.store.insert('menu_categories', { name: c.name, kind: kindOf(slug), sort_order: c.sortOrder, is_active: 1 }) as { id: string }; categories++; }
      const catId = cat.id;
      const have = new Set(db.all<{ name: string }>('SELECT name FROM menu_items WHERE category_id=?', catId).map((r) => key(r.name)));
      for (const p of template.products.filter((x) => x.categorySlug === slug)) {
        if (have.has(key(p.name))) { skipped++; continue; }
        have.add(key(p.name));
        ctx.store.insert('menu_items', { category_id: catId, name: p.name, price_kobo: 0, station: kindOf(slug) === 'drink' ? 'bar' : 'kitchen', is_available: 1, is_active: 0 });
        items++;
      }
    }
    audit(ctx, 'menu.template_import', 'menu_items', undefined, { slugs, categories, items, skipped });
    return { categories, items, skipped };
  });
}

/** Unpriced, inactive items (what an import leaves behind). */
export function listDrafts(ctx: Ctx) {
  requirePerm(ctx, 'pos.menu_manage');
  return ctx.store.db.all(`SELECT i.id, i.name, i.station, c.name AS category FROM menu_items i JOIN menu_categories c ON c.id=i.category_id
    WHERE i.is_active=0 AND i.price_kobo=0 ORDER BY c.sort_order, c.name, i.name COLLATE NOCASE`);
}

/** Sets prices; every item given a price above zero becomes active and sellable. Items left at 0 stay drafts. */
export function priceDrafts(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'pos.menu_manage');
  const d = parse(z.object({ items: z.array(z.object({ id: z.string(), price_kobo: z.number().int().min(0).max(MAX_AMOUNT_KOBO), category_prices: z.array(z.object({ price_category_id: z.string(), price_kobo: z.number().int().min(1).max(MAX_AMOUNT_KOBO) })).max(50).optional() })).min(1).max(1000) }), input);
  const db = ctx.store.db;
  if (d.items.some((i) => i.category_prices?.length)) requirePerm(ctx, 'pricing.manage');
  return db.tx(() => {
    let activated = 0, categoryPrices = 0;
    for (const it of d.items) {
      const cur = ctx.store.find('menu_items', it.id);
      if (!cur) throw new AppError('NOT_FOUND', 'Menu item not found.');
      if (it.price_kobo > 0 && (cur.price_kobo !== it.price_kobo || !cur.is_active)) { ctx.store.update('menu_items', it.id, { price_kobo: it.price_kobo, is_active: 1 }); activated++; }
      // Category prices (VIP / Club / Open bar…) only make sense on top of a normal price, which is the fallback.
      if (it.category_prices?.length) {
        if (it.price_kobo <= 0 && !(cur.price_kobo > 0)) throw new AppError('VALIDATION', `Give "${cur.name}" a normal price before its category prices.`);
        for (const cp of it.category_prices) { applyItemPrice(ctx, { menu_item_id: it.id, price_category_id: cp.price_category_id, price_kobo: cp.price_kobo }); categoryPrices++; }
      }
    }
    audit(ctx, 'menu.template_price', 'menu_items', undefined, { activated, categoryPrices, submitted: d.items.length });
    return { activated, categoryPrices };
  });
}
