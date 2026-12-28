import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { localDate, startOfMonth, diffDays } from '@shared/dates';
import { supplierFigures } from './purchasing';

/** Stock that LEFT the business as cost: sold, consumed, damaged, expired, missing, wasted, used internally. Valued at the cost on the movement. */
export const COST_TYPES = ['sale', 'sale_reversal', 'consumption', 'damaged', 'expired', 'missing', 'wastage', 'internal_use', 'correction_out', 'correction_in'] as const;
const LABEL: Record<string, string> = { sale: 'Food & drink sold (ingredients)', consumption: 'Consumed', damaged: 'Damaged', expired: 'Expired', missing: 'Missing', wastage: 'Wastage', internal_use: 'Internal use', correction: 'Stock corrections' };

export function stockValue(ctx: Ctx) {
  return ctx.store.db.all<any>('SELECT SUM(m.qty_milli) q, p.purchase_price_kobo c FROM stock_movements m JOIN products p ON p.id=m.product_id GROUP BY m.product_id, m.location_id').reduce((s, r) => s + Math.round((Math.max(0, r.q) * r.c) / 1000), 0);
}
/**
 * Profit & loss. Purchases are NOT an expense (they turn cash into stock); the cost is recognised once, when stock is used or lost.
 * So: revenue − cost of stock used − operating expenses (expenses module) = net profit. Supplier payments are cash movements only.
 */
export function profitAndLoss(ctx: Ctx, input: unknown = {}) {
  requirePerm(ctx, 'finance.view');
  const d = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), location_id: z.string().optional() }).default({}), input);
  const today = localDate(); const from = d.from ?? startOfMonth(today), to = d.to ?? today;
  if (to < from) throw new AppError('VALIDATION', 'The end date is before the start date.');
  if (diffDays(from, to) > 800) throw new AppError('VALIDATION', 'Please choose a range of under 800 days.');
  const db = ctx.store.db;
  const roomRev = db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM payments WHERE status='completed' AND order_id IS NULL AND paid_date BETWEEN ? AND ?", from, to)!.s - ctx.store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM refunds WHERE status='completed' AND order_id IS NULL AND refunded_date BETWEEN ? AND ?", from, to)!.s;
  const posRev = db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM payments WHERE status='completed' AND order_id IS NOT NULL AND paid_date BETWEEN ? AND ?", from, to)!.s;
  const cost = new Map<string, number>();
  for (const m of db.all<any>(`SELECT movement_type t, qty_milli q, unit_cost_kobo c FROM stock_movements WHERE moved_date BETWEEN ? AND ? AND movement_type IN (${COST_TYPES.map(() => '?').join(',')}) ${d.location_id ? 'AND location_id=?' : ''}`, from, to, ...COST_TYPES, ...(d.location_id ? [d.location_id] : []))) {
    const key = m.t === 'sale_reversal' ? 'sale' : m.t === 'correction_in' || m.t === 'correction_out' ? 'correction' : m.t;
    const v = Math.round((-m.q * m.c) / 1000); // outgoing stock (negative qty) is a positive cost; returns/reversals are negative cost
    cost.set(key, (cost.get(key) ?? 0) + v);
  }
  const stockLines = [...cost.entries()].filter(([, v]) => v !== 0).map(([k, v]) => ({ key: k, label: LABEL[k] ?? k, amount_kobo: v }));
  const stockCost = stockLines.reduce((s, l) => s + l.amount_kobo, 0);
  const opex = db.all<any>("SELECT c.name AS category, SUM(e.amount_kobo) AS amount_kobo FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE e.status='active' AND e.expense_date BETWEEN ? AND ? GROUP BY c.name ORDER BY 2 DESC", from, to);
  const opexTotal = opex.reduce((s, r) => s + r.amount_kobo, 0);
  const revenue = roomRev + posRev;
  const memo = {
    purchases_received_kobo: db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM supplier_invoices WHERE status='open' AND invoice_date BETWEEN ? AND ?", from, to)!.s,
    supplier_payments_kobo: db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM supplier_payments WHERE status='completed' AND paid_date BETWEEN ? AND ?", from, to)!.s,
    supplier_owed_kobo: db.all<any>('SELECT id FROM suppliers').reduce((s, r) => s + Math.max(0, supplierFigures(ctx.store, r.id).balance_kobo), 0),
    stock_value_kobo: stockValue(ctx),
    // already inside room revenue (service sales are paid on a guest bill or at the counter); shown so the owner sees what other services brought in
    other_services_kobo: db.get<{ s: number }>("SELECT COALESCE(SUM(total_kobo),0) s FROM service_sales WHERE status='active' AND sold_date BETWEEN ? AND ?", from, to)!.s,
  };
  return { from, to, revenue: { rooms_kobo: roomRev, restaurant_bar_kobo: posRev, total_kobo: revenue }, stock_cost: { lines: stockLines, total_kobo: stockCost }, gross_profit_kobo: revenue - stockCost,
    operating_expenses: { lines: opex, total_kobo: opexTotal }, net_profit_kobo: revenue - stockCost - opexTotal, margin_pct: revenue ? Math.round(((revenue - stockCost - opexTotal) / revenue) * 1000) / 10 : 0, memo,
    note: 'Purchases are not counted as an expense: the cost of stock is recognised when it is sold, used, or lost, so nothing is counted twice.' };
}
