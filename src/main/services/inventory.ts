import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Store } from '../db/store';
import { requirePerm, requireAny, parse, OverrideSchema, authorize } from '../core/guard';
import { AppError } from '../core/errors';
import { ImageSchema } from '../core/image';
import { audit } from './audit';
import { shortCode } from '../core/ids';
import { localDate, addDays } from '@shared/dates';
import { MAX_AMOUNT_KOBO, formatNaira } from '@shared/money';
import { getSetting } from './settings';

/**
 * Inventory core. STOCK IS A LEDGER: every change is an append-only row in `stock_movements`; a balance is the SUM of signed
 * quantities for one product at one location. Nothing ever overwrites a quantity, so two computers working offline can never
 * silently merge or lose a stock change – and the full history is always available.
 * Quantities are integers in thousandths of the product's base unit (milli). Money is integer kobo.
 */
export const MILLI = 1000;
const MAX_QTY = 1_000_000; // base units – keeps milli quantities inside the 32-bit cloud integer
const Kobo = z.number().int().min(0).max(MAX_AMOUNT_KOBO);

export const OUT_TYPES = ['transfer_out', 'sale', 'consumption', 'damaged', 'expired', 'missing', 'wastage', 'internal_use', 'correction_out'] as const;
export const LOSS_TYPES = ['damaged', 'expired', 'missing', 'wastage'] as const;
export const ADJUST_KINDS = ['consumption', 'damaged', 'expired', 'missing', 'wastage', 'internal_use', 'correction_in', 'correction_out'] as const;
export type AdjustKind = (typeof ADJUST_KINDS)[number];
export const KIND_LABEL: Record<string, string> = {
  consumption: 'Consumption', damaged: 'Damaged', expired: 'Expired', missing: 'Missing', wastage: 'Wastage', internal_use: 'Internal use', correction_in: 'Correction (add)', correction_out: 'Correction (remove)',
  opening: 'Opening stock', purchase: 'Purchase received', transfer_out: 'Transfer out', transfer_in: 'Transfer in', transfer_return: 'Transfer returned', sale: 'Restaurant sale', sale_reversal: 'Sale reversed', reversal: 'Reversal',
};

/** Decimal quantity → integer milli. Rejects more than 3 decimals, zero, negatives and absurd values. */
export function milli(qty: unknown, what = 'Quantity'): number {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) throw new AppError('VALIDATION', `${what} must be greater than zero.`);
  if (n > MAX_QTY) throw new AppError('VALIDATION', `${what} is too large.`);
  const m = Math.round(n * MILLI);
  if (Math.abs(n * MILLI - m) > 1e-6) throw new AppError('VALIDATION', `${what} can have at most 3 decimal places.`);
  return m;
}
export const fromMilli = (m: number) => m / MILLI;
export const valueKobo = (qtyMilli: number, unitCostKobo: number) => Math.round((qtyMilli * unitCostKobo) / MILLI);

/** Short, collision-resistant document number. The device tag keeps two offline PCs from ever issuing the same number. */
export function docNumber(store: Store, prefix: string): string {
  const tag = store.deviceId.replace(/-/g, '').slice(0, 3).toUpperCase();
  const ym = localDate().slice(2, 4) + localDate().slice(5, 7);
  return `${prefix}-${ym}-${tag}${String(store.nextCounter(prefix)).padStart(4, '0')}`;
}

// ---------------------------------------------------------------- locations & access
/** null = every location. Otherwise the ids of the locations assigned to this staff member. */
export function allowedLocationIds(ctx: Ctx): string[] | null {
  if (ctx.perms.has('inventory.all_locations') || ctx.user.role === 'owner' || ctx.user.role === 'manager') return null;
  return ctx.store.db.all<{ location_id: string }>('SELECT location_id FROM user_locations WHERE user_id=? AND is_active=1', ctx.user.id).map((r) => r.location_id);
}
export function canAccessLocation(ctx: Ctx, locationId: string) { const a = allowedLocationIds(ctx); return a === null || a.includes(locationId); }
export function requireLocation(ctx: Ctx, locationId: string) {
  const l = ctx.store.find('locations', locationId);
  if (!l || !l.is_active) throw new AppError('NOT_FOUND', 'Location not found.');
  if (!canAccessLocation(ctx, locationId)) throw new AppError('FORBIDDEN', `You are not assigned to ${l.name}.`);
  return l;
}
const inList = (ids: string[]) => ids.length ? ids.map(() => '?').join(',') : "''";

export function listLocations(ctx: Ctx, opts: { forRequest?: boolean; all?: boolean } = {}) {
  requireAny(ctx, ['inventory.view', 'products.view', 'stock.request', 'stock.approve', 'stock.receive', 'purchasing.view', 'purchasing.create', 'recipes.manage', 'pos.menu_manage']);
  const rows = ctx.store.db.all(`SELECT * FROM locations ${opts.all ? '' : 'WHERE is_active=1'} ORDER BY kind DESC, name COLLATE NOCASE`);
  const a = allowedLocationIds(ctx);
  if (a === null) return rows;
  // outlet staff may still need to see the warehouses to send a request to
  return rows.filter((l: any) => a.includes(l.id) || (opts.forRequest && l.kind === 'warehouse'));
}
export function saveLocation(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'products.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(60), kind: z.enum(['warehouse', 'outlet']), notes: z.string().max(200).optional().nullable(), is_active: z.boolean().default(true) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM locations WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A location with that name exists.');
  const body = { name: d.name, kind: d.kind, notes: d.notes ?? null, is_active: d.is_active ? 1 : 0 };
  if (d.id && !d.is_active) {
    const used = ctx.store.db.get<{ q: number }>('SELECT COALESCE(SUM(qty_milli),0) q FROM stock_movements WHERE location_id=?', d.id)!.q;
    if (used !== 0) throw new AppError('CONFLICT', 'This location still holds stock. Move or adjust it to zero first.');
  }
  const before = d.id ? ctx.store.find('locations', d.id) : null;
  const row = d.id ? ctx.store.update('locations', d.id, body) : ctx.store.insert('locations', body);
  audit(ctx, d.id ? 'location.update' : 'location.create', 'locations', row.id, { before, after: body });
  return row;
}
export function userLocations(ctx: Ctx, userId: string) {
  if (userId !== ctx.user.id) requireAny(ctx, ['staff.view', 'staff.manage']);
  return ctx.store.db.all<{ location_id: string }>('SELECT location_id FROM user_locations WHERE user_id=? AND is_active=1', userId).map((r) => r.location_id);
}
export function setUserLocations(ctx: Ctx, userId: string, locationIds: string[]) {
  requirePerm(ctx, 'staff.manage');
  const u = ctx.store.find('users', userId);
  if (!u) throw new AppError('NOT_FOUND', 'Staff member not found.');
  if (ctx.user.role !== 'owner' && (u.role === 'owner' || u.role === 'manager')) throw new AppError('FORBIDDEN', 'Only the owner can change owner and manager accounts.');
  const want = new Set(parse(z.array(z.string()).max(50), locationIds));
  for (const id of want) if (!ctx.store.find('locations', id)) throw new AppError('NOT_FOUND', 'Location not found.');
  ctx.store.db.tx(() => {
    const rows = ctx.store.db.all('SELECT * FROM user_locations WHERE user_id=?', userId);
    for (const r of rows) { const on = want.has(r.location_id); if (!!r.is_active !== on) ctx.store.update('user_locations', r.id, { is_active: on ? 1 : 0 }); want.delete(r.location_id); }
    for (const id of want) ctx.store.insert('user_locations', { user_id: userId, location_id: id, is_active: 1 });
  });
  audit(ctx, 'staff.locations', 'users', userId, { locations: locationIds });
  return userLocations(ctx, userId);
}

// ---------------------------------------------------------------- units, categories, products
export function listUnits(ctx: Ctx) { requireAny(ctx, ['products.view', 'inventory.view', 'purchasing.view', 'recipes.manage', 'pos.menu_manage']); return ctx.store.db.all('SELECT * FROM units WHERE is_active=1 ORDER BY name'); }
export function saveUnit(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'products.manage');
  const d = parse(z.object({ name: z.string().trim().min(2).max(30), abbr: z.string().trim().min(1).max(8) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM units WHERE lower(name)=lower(?)', d.name)) throw new AppError('CONFLICT', 'That unit already exists.');
  const u = ctx.store.insert('units', { ...d, is_active: 1 });
  audit(ctx, 'unit.create', 'units', u.id, d);
  return u;
}
export function listProductCategories(ctx: Ctx) {
  requireAny(ctx, ['products.view', 'inventory.view', 'purchasing.view']);
  return ctx.store.db.all('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id AND p.is_active=1) AS products FROM product_categories c ORDER BY c.is_active DESC, c.name COLLATE NOCASE');
}
export function saveProductCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'products.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(60), division: z.enum(['kitchen', 'operations', 'bar']).optional().nullable(), is_active: z.boolean().default(true) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM product_categories WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A category with that name exists.');
  const before = d.id ? ctx.store.find('product_categories', d.id) : null;
  const row = d.id ? ctx.store.update('product_categories', d.id, { name: d.name, division: d.division ?? before?.division ?? null, is_active: d.is_active ? 1 : 0 }) : ctx.store.insert('product_categories', { name: d.name, division: d.division ?? null, is_active: 1 });
  audit(ctx, d.id ? 'product.category_update' : 'product.category_create', 'product_categories', row.id, { before, after: { name: d.name, is_active: d.is_active } });
  return row;
}

const productSelect = `SELECT p.*, c.name AS category_name, c.division AS division, u.name AS unit_name, u.abbr AS unit_abbr, s.name AS supplier_name FROM products p
  JOIN product_categories c ON c.id=p.category_id JOIN units u ON u.id=p.unit_id LEFT JOIN suppliers s ON s.id=p.preferred_supplier_id`;

export function getProduct(ctx: Ctx, id: string) {
  requireAny(ctx, ['products.view', 'inventory.view', 'purchasing.view', 'recipes.manage', 'pos.menu_manage']);
  const p = ctx.store.db.get(`${productSelect} WHERE p.id=?`, id);
  if (!p) throw new AppError('NOT_FOUND', 'Item not found.');
  const conversions = ctx.store.db.all('SELECT uc.*, u.name AS unit_name, u.abbr AS unit_abbr FROM unit_conversions uc JOIN units u ON u.id=uc.unit_id WHERE uc.product_id=? ORDER BY uc.factor', id);
  return { ...p, conversions };
}
export function listProducts(ctx: Ctx, f: { q?: string; category_id?: string; include_inactive?: boolean; for_recipe?: boolean } = {}) {
  requireAny(ctx, ['products.view', 'inventory.view', 'purchasing.view', 'purchasing.create', 'stock.request', 'recipes.manage', 'pos.menu_manage']);
  const q = f.q?.trim().toLowerCase();
  const rows = ctx.store.db.all(`${productSelect} ${f.include_inactive ? '' : 'WHERE p.is_active=1'} ORDER BY p.name COLLATE NOCASE`);
  const a = allowedLocationIds(ctx);
  const sums = ctx.store.db.all<{ product_id: string; location_id: string; q: number }>('SELECT product_id, location_id, SUM(qty_milli) q FROM stock_movements GROUP BY product_id, location_id');
  const locKind = new Map(ctx.store.db.all<{ id: string; kind: string }>('SELECT id, kind FROM locations').map((l) => [l.id, l.kind]));
  return rows.filter((p: any) => (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase().includes(q)) && (!f.category_id || p.category_id === f.category_id))
    .map((p: any) => {
      const mine = sums.filter((s) => s.product_id === p.id);
      const warehouse = mine.filter((s) => locKind.get(s.location_id) === 'warehouse').reduce((t, s) => t + s.q, 0);
      const visible = mine.filter((s) => a === null || a.includes(s.location_id)).reduce((t, s) => t + s.q, 0);
      const total = mine.reduce((t, s) => t + s.q, 0);
      return { ...p, warehouse_milli: a === null ? warehouse : undefined, on_hand_milli: a === null ? total : visible };
    });
}
const ProductInput = z.object({
  id: z.string().optional(), sku: z.string().trim().max(40).optional().nullable(), barcode: z.string().trim().max(60).optional().nullable(), name: z.string().trim().min(2).max(100),
  category_id: z.string(), description: z.string().max(300).optional().nullable(), unit_id: z.string(),
  purchase_price_kobo: Kobo.default(0), selling_price_kobo: Kobo.optional().nullable(),
  min_stock: z.number().min(0).max(MAX_QTY).default(0), reorder_level: z.number().min(0).max(MAX_QTY).default(0), max_stock: z.number().min(0).max(MAX_QTY).default(0),
  track_expiry: z.boolean().default(false), variable_yield: z.boolean().default(false), image: ImageSchema.nullable().optional(), preferred_supplier_id: z.string().optional().nullable(), is_active: z.boolean().default(true),
  conversions: z.array(z.object({ unit_id: z.string(), factor: z.number().int().min(2).max(100000) })).max(10).optional(),
});
export function saveProduct(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'products.manage');
  const d = parse(ProductInput, input);
  const q = (n: number) => (n === 0 ? 0 : milli(n));
  const sku = (d.sku?.trim() || `P${shortCode(6)}`).toUpperCase();
  if (ctx.store.db.get('SELECT 1 x FROM products WHERE sku=? AND id<>?', sku, d.id ?? '')) throw new AppError('CONFLICT', `SKU ${sku} is already used by another product.`);
  if (ctx.store.db.get('SELECT 1 x FROM products WHERE lower(name)=lower(?) AND id<>? AND is_active=1', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'An item with that name exists.');
  if (!ctx.store.find('product_categories', d.category_id)) throw new AppError('NOT_FOUND', 'Category not found.');
  if (!ctx.store.find('units', d.unit_id)) throw new AppError('NOT_FOUND', 'Unit not found.');
  if (d.preferred_supplier_id && !ctx.store.find('suppliers', d.preferred_supplier_id)) throw new AppError('NOT_FOUND', 'Supplier not found.');
  const min = q(d.min_stock), reorder = q(d.reorder_level), max = q(d.max_stock);
  if (max && max < min) throw new AppError('VALIDATION', 'Maximum stock cannot be below the minimum.');
  return ctx.store.db.tx(() => {
    const before = d.id ? ctx.store.find('products', d.id) : null;
    if (before && before.unit_id !== d.unit_id && ctx.store.db.get('SELECT 1 x FROM stock_movements WHERE product_id=? LIMIT 1', d.id)) throw new AppError('CONFLICT', 'The base unit cannot change once the item has stock history.');
    const body = { sku, barcode: d.barcode || null, name: d.name, category_id: d.category_id, description: d.description || null, unit_id: d.unit_id, purchase_price_kobo: d.purchase_price_kobo, selling_price_kobo: d.selling_price_kobo ?? null,
      min_stock_milli: min, reorder_milli: reorder, max_stock_milli: max, track_expiry: d.track_expiry ? 1 : 0, variable_yield: d.variable_yield ? 1 : 0, preferred_supplier_id: d.preferred_supplier_id || null, is_active: d.is_active ? 1 : 0, ...(d.image !== undefined ? { image: d.image } : {}) };
    const row = d.id ? ctx.store.update('products', d.id, body) : ctx.store.insert('products', body);
    if (d.conversions) {
      const want = new Map(d.conversions.filter((c) => c.unit_id !== d.unit_id).map((c) => [c.unit_id, c.factor]));
      for (const c of ctx.store.db.all('SELECT * FROM unit_conversions WHERE product_id=?', row.id)) {
        const f = want.get(c.unit_id);
        if (f === undefined) { if (c.factor) ctx.store.update('unit_conversions', c.id, { factor: 1 }); } // removed: factor 1 marks it unused (history is kept, nothing deleted)
        else { if (c.factor !== f) ctx.store.update('unit_conversions', c.id, { factor: f }); want.delete(c.unit_id); }
      }
      for (const [unit_id, factor] of want) ctx.store.insert('unit_conversions', { product_id: row.id, unit_id, factor });
    }
    audit(ctx, d.id ? 'product.update' : 'product.create', 'products', row.id, { before: before && { name: before.name, sku: before.sku, price: before.purchase_price_kobo, active: before.is_active, min: before.min_stock_milli, reorder: before.reorder_milli }, after: body });
    return getProduct(ctx, row.id);
  });
}

/** quantity entered in `unitId` → base-unit milli (1 carton = 12 bottles etc.). */
export function toBaseMilli(store: Store, productId: string, unitId: string | null | undefined, qty: number, what = 'Quantity'): number {
  const p = store.find('products', productId);
  if (!p) throw new AppError('NOT_FOUND', 'Item not found.');
  const m = milli(qty, what);
  if (!unitId || unitId === p.unit_id) return m;
  const c = store.db.get('SELECT factor FROM unit_conversions WHERE product_id=? AND unit_id=?', productId, unitId);
  if (!c || c.factor < 2) throw new AppError('VALIDATION', `No conversion is set up for that unit on ${p.name}.`);
  const out = m * c.factor;
  if (out > MAX_QTY * MILLI) throw new AppError('VALIDATION', 'Quantity is too large.');
  return out;
}

// ---------------------------------------------------------------- ledger
export function balance(store: Store, productId: string, locationId: string): number {
  return store.db.get<{ q: number }>('SELECT COALESCE(SUM(qty_milli),0) q FROM stock_movements WHERE product_id=? AND location_id=?', productId, locationId)!.q;
}
export const negativeStockAllowed = (store: Store) => getSetting(store, 'allow_negative_stock') === '1';

export interface MovementIn {
  product_id: string; location_id: string; qty_milli: number; type: string; unit_cost_kobo?: number; other_location_id?: string | null;
  ref_type?: string | null; ref_id?: string | null; reference_no?: string | null; reason?: string | null; expiry_date?: string | null; reverses_id?: string | null;
  idempotency_key: string; allowNegative?: boolean;
}
/** The ONLY way stock changes. Idempotent (same key twice = one movement) and refuses to go below zero unless an authorised override allows it. */
export function postMovement(ctx: Pick<Ctx, 'store' | 'user'>, m: MovementIn) {
  const store = ctx.store;
  const existing = store.db.get('SELECT * FROM stock_movements WHERE idempotency_key=?', m.idempotency_key);
  if (existing) return { movement: existing, duplicate: true };
  if (!Number.isInteger(m.qty_milli) || m.qty_milli === 0) throw new AppError('VALIDATION', 'Quantity must not be zero.');
  const p = store.find('products', m.product_id);
  if (!p) throw new AppError('NOT_FOUND', 'Item not found.');
  if (m.qty_milli < 0 && !(m.allowNegative || negativeStockAllowed(store))) {
    const have = balance(store, m.product_id, m.location_id);
    if (have + m.qty_milli < 0) {
      const loc = store.find('locations', m.location_id);
      throw new AppError('INSUFFICIENT_STOCK', `Not enough ${p.name} at ${loc?.name ?? 'this location'}: ${fromMilli(have)} available, ${fromMilli(-m.qty_milli)} needed.`, { product_id: m.product_id, location_id: m.location_id, available_milli: have, needed_milli: -m.qty_milli });
    }
  }
  const row = store.insert('stock_movements', {
    product_id: m.product_id, location_id: m.location_id, qty_milli: m.qty_milli, movement_type: m.type, unit_cost_kobo: m.unit_cost_kobo ?? p.purchase_price_kobo,
    other_location_id: m.other_location_id ?? null, ref_type: m.ref_type ?? null, ref_id: m.ref_id ?? null, reference_no: m.reference_no ?? null, reason: m.reason ?? null,
    expiry_date: m.expiry_date ?? null, reverses_id: m.reverses_id ?? null, idempotency_key: m.idempotency_key, moved_by: ctx.user.id, moved_at: new Date().toISOString(), moved_date: localDate(),
  });
  return { movement: row, duplicate: false };
}

export function recordOpeningStock(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'inventory.opening');
  const d = parse(z.object({ location_id: z.string(), lines: z.array(z.object({ product_id: z.string(), qty: z.number(), unit_id: z.string().optional().nullable(), unit_cost_kobo: Kobo.optional(), expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable() })).min(1).max(300) }), input);
  const loc = requireLocation(ctx, d.location_id);
  return ctx.store.db.tx(() => {
    let posted = 0;
    for (const l of d.lines) {
      const p = ctx.store.find('products', l.product_id);
      if (!p) throw new AppError('NOT_FOUND', 'Item not found.');
      const qty = toBaseMilli(ctx.store, l.product_id, l.unit_id, l.qty);
      // one opening balance per product per location: the key is fixed, so a second opening (even from another PC) is refused / flagged, never doubled
      const key = `opening:${loc.id}:${p.id}`;
      if (ctx.store.db.get('SELECT 1 x FROM stock_movements WHERE idempotency_key=?', key)) throw new AppError('CONFLICT', `Opening stock for ${p.name} at ${loc.name} was already recorded. Use a stock adjustment to correct it.`);
      const cost = l.unit_cost_kobo !== undefined && l.unit_id && l.unit_id !== p.unit_id ? Math.round(l.unit_cost_kobo / (qty / milli(l.qty))) : l.unit_cost_kobo;
      postMovement(ctx, { product_id: p.id, location_id: loc.id, qty_milli: qty, type: 'opening', unit_cost_kobo: cost, expiry_date: l.expiry_date ?? null, reason: 'Opening stock', ref_type: 'opening', idempotency_key: key });
      if (cost !== undefined && cost > 0 && p.purchase_price_kobo === 0) ctx.store.update('products', p.id, { purchase_price_kobo: cost });
      posted++;
    }
    audit(ctx, 'inventory.opening', 'locations', loc.id, { location: loc.name, products: posted });
    return { posted };
  });
}

// ---------------------------------------------------------------- levels, movements, alerts
export function stockLevels(ctx: Ctx, f: { location_id?: string; kind?: 'warehouse' | 'outlet'; q?: string; category_id?: string; status?: 'low' | 'out' | 'over' | 'ok' } = {}) {
  requirePerm(ctx, 'inventory.view');
  const a = allowedLocationIds(ctx);
  const rows = ctx.store.db.all(`SELECT m.product_id, m.location_id, SUM(m.qty_milli) AS qty_milli, p.name AS product_name, p.sku, p.category_id, c.name AS category_name, u.abbr AS unit_abbr, p.purchase_price_kobo AS cost_kobo,
      p.min_stock_milli, p.reorder_milli, p.max_stock_milli, l.name AS location_name, l.kind AS location_kind
    FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN product_categories c ON c.id=p.category_id JOIN units u ON u.id=p.unit_id JOIN locations l ON l.id=m.location_id
    WHERE p.is_active=1 GROUP BY m.product_id, m.location_id ORDER BY l.kind DESC, l.name, p.name COLLATE NOCASE`);
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r: any) => (a === null || a.includes(r.location_id)) && (!f.location_id || r.location_id === f.location_id) && (!f.kind || r.location_kind === f.kind)
      && (!f.category_id || r.category_id === f.category_id) && (!q || r.product_name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)))
    .map((r: any) => ({ ...r, value_kobo: valueKobo(r.qty_milli, r.cost_kobo), status: stockStatus(r) }))
    .filter((r: any) => !f.status || r.status === f.status);
}
export function stockStatus(r: { qty_milli: number; min_stock_milli: number; reorder_milli: number; max_stock_milli: number }): 'out' | 'low' | 'over' | 'ok' {
  if (r.qty_milli <= 0) return 'out';
  if (r.qty_milli <= Math.max(r.min_stock_milli, r.reorder_milli) && Math.max(r.min_stock_milli, r.reorder_milli) > 0) return 'low';
  if (r.max_stock_milli > 0 && r.qty_milli > r.max_stock_milli) return 'over';
  return 'ok';
}

export function listMovements(ctx: Ctx, f: { product_id?: string; location_id?: string; type?: string; from?: string; to?: string; q?: string; limit?: number } = {}) {
  requirePerm(ctx, 'inventory.view');
  const a = allowedLocationIds(ctx);
  const where: string[] = []; const args: unknown[] = [];
  if (f.product_id) { where.push('m.product_id=?'); args.push(f.product_id); }
  if (f.location_id) { where.push('m.location_id=?'); args.push(f.location_id); }
  if (f.type) { where.push('m.movement_type=?'); args.push(f.type); }
  if (f.from) { where.push('m.moved_date>=?'); args.push(f.from); }
  if (f.to) { where.push('m.moved_date<=?'); args.push(f.to); }
  if (a !== null) { where.push(`m.location_id IN (${inList(a)})`); args.push(...a); }
  const rows = ctx.store.db.all(`SELECT m.*, p.name AS product_name, p.sku, u.abbr AS unit_abbr, l.name AS location_name, o.name AS other_location_name, us.full_name AS staff_name
    FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN units u ON u.id=p.unit_id JOIN locations l ON l.id=m.location_id LEFT JOIN locations o ON o.id=m.other_location_id JOIN users us ON us.id=m.moved_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.moved_at DESC, m.rowid DESC LIMIT ?`, ...args, Math.min(f.limit ?? 300, 2000));
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r: any) => !q || r.product_name.toLowerCase().includes(q) || (r.reference_no ?? '').toLowerCase().includes(q) || (r.reason ?? '').toLowerCase().includes(q));
}

/** FIFO view of what is on the shelf: the newest receipts make up today's balance. Used for expiry alerts. */
function batchesWithExpiry(store: Store, productId: string, locationId: string, onHand: number) {
  const ins = store.db.all<{ qty_milli: number; expiry_date: string | null }>("SELECT qty_milli, expiry_date FROM stock_movements WHERE product_id=? AND location_id=? AND qty_milli>0 ORDER BY moved_at DESC, rowid DESC", productId, locationId);
  const out: { qty_milli: number; expiry_date: string }[] = []; let left = onHand;
  for (const r of ins) { if (left <= 0) break; const take = Math.min(left, r.qty_milli); left -= take; if (r.expiry_date) out.push({ qty_milli: take, expiry_date: r.expiry_date }); }
  return out;
}

export function stockAlerts(ctx: Ctx, f: { location_id?: string } = {}) {
  requirePerm(ctx, 'inventory.view');
  const days = Math.max(1, parseInt(getSetting(ctx.store, 'expiry_alert_days') || '30', 10));
  const levels = stockLevels(ctx, f);
  const soon = addDays(localDate(), days);
  const expiring: any[] = [];
  for (const r of levels) {
    if (r.qty_milli <= 0) continue;
    for (const b of batchesWithExpiry(ctx.store, r.product_id, r.location_id, r.qty_milli)) if (b.expiry_date <= soon) expiring.push({ ...r, qty_milli: b.qty_milli, expiry_date: b.expiry_date, expired: b.expiry_date < localDate() });
  }
  const low = levels.filter((r: any) => r.status === 'low'), out = levels.filter((r: any) => r.status === 'out'), over = levels.filter((r: any) => r.status === 'over');
  // reorder suggestions work on the warehouse totals (that is what purchasing replenishes)
  const sugg: any[] = [];
  const allowed = allowedLocationIds(ctx);
  if (allowed === null) {
    const prods = ctx.store.db.all(`${productSelect} WHERE p.is_active=1 AND (p.reorder_milli>0 OR p.min_stock_milli>0)`);
    for (const p of prods as any[]) {
      const have = ctx.store.db.get<{ q: number }>("SELECT COALESCE(SUM(m.qty_milli),0) q FROM stock_movements m JOIN locations l ON l.id=m.location_id WHERE m.product_id=? AND l.kind='warehouse'", p.id)!.q;
      const trigger = Math.max(p.reorder_milli, p.min_stock_milli);
      if (have <= trigger) {
        const target = p.max_stock_milli > 0 ? p.max_stock_milli : trigger * 2;
        sugg.push({ product_id: p.id, product_name: p.name, sku: p.sku, unit_abbr: p.unit_abbr, supplier_id: p.preferred_supplier_id, supplier_name: p.supplier_name, warehouse_milli: have, reorder_milli: trigger, suggest_milli: Math.max(target - have, 0), cost_kobo: p.purchase_price_kobo });
      }
    }
  }
  const dueLoc = ctx.store.db.get<{ n: number }>("SELECT COUNT(*) n FROM stock_transfers WHERE status='pending_approval'")!.n;
  return { low, out, over, expiring, reorder: sugg, conflicts: allowed === null ? negativeBalances(ctx.store) : [], pending_requests: dueLoc, expiry_days: days };
}

/** Negative balances can only appear when two offline PCs spent the same stock. They are never hidden – an authorised person must review and correct them. */
export function negativeBalances(store: Store) {
  return store.db.all(`SELECT m.product_id, m.location_id, SUM(m.qty_milli) AS qty_milli, p.name AS product_name, p.sku, u.abbr AS unit_abbr, l.name AS location_name
    FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN units u ON u.id=p.unit_id JOIN locations l ON l.id=m.location_id GROUP BY m.product_id, m.location_id HAVING SUM(m.qty_milli) < 0`);
}

// ---------------------------------------------------------------- adjustments
const SIGN: Record<AdjustKind, 1 | -1> = { consumption: -1, damaged: -1, expired: -1, missing: -1, wastage: -1, internal_use: -1, correction_out: -1, correction_in: 1 };
export function adjustmentThreshold(store: Store) { return Math.max(0, parseInt(getSetting(store, 'adjustment_approval_kobo') || '1000000', 10)); }

export function recordAdjustment(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'inventory.adjust');
  const d = parse(z.object({ location_id: z.string(), product_id: z.string(), kind: z.enum(ADJUST_KINDS), qty: z.number(), unit_id: z.string().optional().nullable(),
    reason: z.string().trim().min(3, 'A reason is required').max(200), idempotency_key: z.string().min(8), override: OverrideSchema }), input);
  const loc = requireLocation(ctx, d.location_id);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM stock_adjustments WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return dup;
    const p = ctx.store.find('products', d.product_id);
    if (!p) throw new AppError('NOT_FOUND', 'Item not found.');
    const qty = toBaseMilli(ctx.store, p.id, d.unit_id, d.qty);
    const value = valueKobo(qty, p.purchase_price_kobo);
    const isApprover = ctx.perms.has('inventory.approve');
    const needsApproval = value >= adjustmentThreshold(ctx.store) && !isApprover && !d.override;
    const row = ctx.store.insert('stock_adjustments', { number: docNumber(ctx.store, 'ADJ'), location_id: loc.id, product_id: p.id, kind: d.kind, qty_milli: qty, unit_cost_kobo: p.purchase_price_kobo, value_kobo: value,
      reason: d.reason, status: needsApproval ? 'pending_approval' : 'posted', requested_by: ctx.user.id, approved_by: null, decided_at: null, decision_note: null, movement_id: null, idempotency_key: d.idempotency_key });
    if (needsApproval) {
      audit(ctx, 'inventory.adjustment_requested', 'stock_adjustments', row.id, { number: row.number, product: p.name, location: loc.name, kind: d.kind, qty: fromMilli(qty), value, reason: d.reason });
      return row;
    }
    const approver = d.override ? authorize(ctx, 'inventory.approve', d.override) : null;
    return postAdjustment(ctx, row, approver?.id ?? (isApprover ? ctx.user.id : null), !!approver || isApprover);
  });
}
function postAdjustment(ctx: Ctx, adj: any, approvedBy: string | null, mayOverrideNegative: boolean) {
  const sign = SIGN[adj.kind as AdjustKind];
  const { movement } = postMovement(ctx, { product_id: adj.product_id, location_id: adj.location_id, qty_milli: sign * adj.qty_milli, type: adj.kind, unit_cost_kobo: adj.unit_cost_kobo, reference_no: adj.number, ref_type: 'adjustment', ref_id: adj.id, reason: adj.reason,
    idempotency_key: `adj:${adj.id}`, allowNegative: mayOverrideNegative && negativeStockAllowed(ctx.store) });
  const row = ctx.store.update('stock_adjustments', adj.id, { status: 'posted', movement_id: movement.id, approved_by: approvedBy, decided_at: approvedBy ? new Date().toISOString() : null });
  const p = ctx.store.find('products', adj.product_id)!; const l = ctx.store.find('locations', adj.location_id)!;
  audit(ctx, 'inventory.adjustment', 'stock_adjustments', adj.id, { number: adj.number, product: p.name, location: l.name, kind: adj.kind, qty: sign * fromMilli(adj.qty_milli), value: adj.value_kobo, reason: adj.reason, approved_by: approvedBy });
  return row;
}
export function decideAdjustment(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'inventory.approve');
  const d = parse(z.object({ id: z.string(), approve: z.boolean(), note: z.string().max(200).optional().nullable() }), input);
  return ctx.store.db.tx(() => {
    const adj = ctx.store.find('stock_adjustments', d.id);
    if (!adj) throw new AppError('NOT_FOUND', 'Adjustment not found.');
    if (adj.status !== 'pending_approval') throw new AppError('CONFLICT', 'This adjustment was already decided.');
    if (adj.requested_by === ctx.user.id && ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Someone else must approve an adjustment you requested.');
    if (!d.approve) {
      const row = ctx.store.update('stock_adjustments', adj.id, { status: 'rejected', approved_by: ctx.user.id, decided_at: new Date().toISOString(), decision_note: d.note ?? null });
      audit(ctx, 'inventory.adjustment_rejected', 'stock_adjustments', adj.id, { number: adj.number, note: d.note });
      return row;
    }
    return postAdjustment(ctx, adj, ctx.user.id, true);
  });
}
export function listAdjustments(ctx: Ctx, f: { status?: string; location_id?: string; from?: string; to?: string } = {}) {
  requirePerm(ctx, 'inventory.view');
  const a = allowedLocationIds(ctx);
  return ctx.store.db.all(`SELECT a.*, p.name AS product_name, p.sku, u.abbr AS unit_abbr, l.name AS location_name, r.full_name AS requested_by_name, ap.full_name AS approved_by_name
    FROM stock_adjustments a JOIN products p ON p.id=a.product_id JOIN units u ON u.id=p.unit_id JOIN locations l ON l.id=a.location_id JOIN users r ON r.id=a.requested_by LEFT JOIN users ap ON ap.id=a.approved_by ORDER BY a.created_at DESC LIMIT 1000`)
    .filter((r: any) => (a === null || a.includes(r.location_id)) && (!f.status || r.status === f.status) && (!f.location_id || r.location_id === f.location_id) && (!f.from || r.created_at.slice(0, 10) >= f.from) && (!f.to || r.created_at.slice(0, 10) <= f.to));
}

export function valuation(ctx: Ctx) {
  requirePerm(ctx, 'inventory.view');
  const rows = stockLevels(ctx);
  const sum = (kind: string) => rows.filter((r: any) => r.location_kind === kind).reduce((s: number, r: any) => s + r.value_kobo, 0);
  return { warehouse_kobo: sum('warehouse'), outlet_kobo: sum('outlet'), total_kobo: sum('warehouse') + sum('outlet') };
}
export { formatNaira };
