import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { SENSITIVE_ACTIONS, actionLabel } from '@shared/actions';
import { localDate, addDays } from '@shared/dates';
import { docNumber, balance } from './inventory';
import { fromMilli, milli } from './inventory';

/** Auditor stock count: records what was physically found against what the system says. It NEVER changes stock; the owner or a manager decides on adjustments. */
export function countSheet(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'audit.count');
  const d = parse(z.object({ location_id: z.string() }), input);
  const loc = ctx.store.find('locations', d.location_id);
  if (!loc) throw new AppError('NOT_FOUND', 'Location not found.');
  const rows = ctx.store.db.all<any>(`SELECT DISTINCT p.id, p.name, p.sku, u.abbr AS unit_abbr, c.name AS category, c.division FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN units u ON u.id=p.unit_id JOIN product_categories c ON c.id=p.category_id WHERE m.location_id=? AND p.is_active=1 ORDER BY c.name COLLATE NOCASE, p.name COLLATE NOCASE`, loc.id);
  // the system quantity is NOT sent: the counter must count blind
  return { location: loc, rows };
}
export function saveCount(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'audit.count');
  const d = parse(z.object({ location_id: z.string(), count_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().trim().max(300).optional().nullable(), lines: z.array(z.object({ product_id: z.string(), counted: z.number().min(0) })).min(1).max(1500) }), input);
  const loc = ctx.store.find('locations', d.location_id);
  if (!loc) throw new AppError('NOT_FOUND', 'Location not found.');
  const day = d.count_date ?? localDate(); if (day > localDate()) throw new AppError('VALIDATION', 'The count date is in the future.');
  return ctx.store.db.tx(() => {
    const c = ctx.store.insert('audit_counts', { number: docNumber(ctx.store, 'AUD'), location_id: loc.id, count_date: day, note: d.note || null, counted_by: ctx.user.id, lines: d.lines.length, variance_lines: 0 });
    let variances = 0;
    for (const l of d.lines) {
      if (!ctx.store.find('products', l.product_id)) continue;
      const sys = balance(ctx.store, l.product_id, loc.id); const counted = milli(l.counted, 'Counted quantity');
      if (sys !== counted) variances++;
      ctx.store.insert('audit_count_items', { count_id: c.id, product_id: l.product_id, system_milli: sys, counted_milli: counted });
    }
    ctx.store.update('audit_counts', c.id, { variance_lines: variances });
    audit(ctx, 'audit.count', 'audit_counts', c.id, { number: c.number, location: loc.name, lines: d.lines.length, differences: variances });
    return getCount(ctx, c.id);
  });
}
export function getCount(ctx: Ctx, id: string) {
  requireAny(ctx, ['audit.count', 'audit.review']);
  const c = ctx.store.db.get<any>('SELECT c.*, l.name AS location_name, u.full_name AS counted_by_name FROM audit_counts c JOIN locations l ON l.id=c.location_id JOIN users u ON u.id=c.counted_by WHERE c.id=?', id);
  if (!c) throw new AppError('NOT_FOUND', 'Count not found.');
  const items = ctx.store.db.all<any>('SELECT i.*, p.name AS product_name, u.abbr AS unit_abbr, p.purchase_price_kobo FROM audit_count_items i JOIN products p ON p.id=i.product_id JOIN units u ON u.id=p.unit_id WHERE i.count_id=? ORDER BY p.name COLLATE NOCASE', id)
    .map((i) => ({ ...i, diff_milli: i.counted_milli - i.system_milli, diff_value_kobo: Math.round(((i.counted_milli - i.system_milli) * i.purchase_price_kobo) / 1000) }));
  return { ...c, items, variance_value_kobo: items.reduce((s, i) => s + i.diff_value_kobo, 0) };
}
export function listCounts(ctx: Ctx, f: { from?: string; to?: string; location_id?: string } = {}) {
  requireAny(ctx, ['audit.count', 'audit.review']);
  return ctx.store.db.all(`SELECT c.*, l.name AS location_name, u.full_name AS counted_by_name FROM audit_counts c JOIN locations l ON l.id=c.location_id JOIN users u ON u.id=c.counted_by WHERE c.count_date BETWEEN ? AND ? ${f.location_id ? 'AND c.location_id=?' : ''} ORDER BY c.count_date DESC, c.created_at DESC`, f.from ?? addDays(localDate(), -60), f.to ?? localDate(), ...(f.location_id ? [f.location_id] : []));
}

/** Audit desk landing figures for a date range: what to look at first. */
export function auditOverview(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'audit.review');
  const d = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), input ?? {});
  const to = d.to ?? localDate(), from = d.from ?? addDays(to, -6); const db = ctx.store.db;
  const acts = [...SENSITIVE_ACTIONS];
  const events = db.all<any>(`SELECT action, username, COUNT(*) n FROM audit_logs WHERE substr(at,1,10) BETWEEN ? AND ? AND action IN (${acts.map(() => '?').join(',')}) GROUP BY action, username`, from, to, ...acts);
  const byAction = new Map<string, number>(), byStaff = new Map<string, number>();
  for (const e of events) { byAction.set(e.action, (byAction.get(e.action) ?? 0) + e.n); byStaff.set(e.username ?? 'system', (byStaff.get(e.username ?? 'system') ?? 0) + e.n); }
  const sales = db.all<any>(`SELECT COALESCE(o.price_category_name,'Normal prices') AS outlet, COUNT(*) AS orders, SUM((SELECT COALESCE(SUM(quantity*unit_kobo),0) FROM order_items WHERE order_id=o.id AND status<>'void') - o.discount_kobo) AS net, SUM(o.discount_kobo) AS discount FROM orders o WHERE o.status IN ('paid','room_charged') AND date(o.closed_at,'localtime') BETWEEN ? AND ? GROUP BY 1 ORDER BY net DESC`, from, to);
  const counts = db.all<any>('SELECT c.number, c.count_date, c.variance_lines, l.name AS location_name FROM audit_counts c JOIN locations l ON l.id=c.location_id WHERE c.count_date BETWEEN ? AND ? ORDER BY c.count_date DESC LIMIT 8', from, to);
  const stockLoss = db.get<{ s: number }>("SELECT COALESCE(SUM(-qty_milli * unit_cost_kobo / 1000),0) s FROM stock_movements WHERE moved_date BETWEEN ? AND ? AND movement_type IN ('damaged','expired','missing','wastage','correction_out')", from, to)!.s;
  const svc = db.all<any>("SELECT service_name AS name, COUNT(*) AS sales, SUM(total_kobo) AS total_kobo FROM service_sales WHERE status='active' AND sold_date BETWEEN ? AND ? GROUP BY service_id ORDER BY total_kobo DESC", from, to);
  return { from, to, flagged_total: events.reduce((s, e) => s + e.n, 0), by_action: [...byAction.entries()].map(([action, n]) => ({ action, label: actionLabel(action), n })).sort((a, b) => b.n - a.n),
    by_staff: [...byStaff.entries()].map(([username, n]) => ({ username, n })).sort((a, b) => b.n - a.n).slice(0, 8), sales, counts, stock_loss_kobo: stockLoss, services: svc };
}
void fromMilli;
