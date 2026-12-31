import { AppError } from '../core/errors';
import type { Ctx } from '../core/context';
import { requirePerm } from '../core/guard';
import { addDays, endOfMonth, localDate, startOfMonth, startOfWeek } from '@shared/dates';
import { totals } from './billing';
import { occupancyFor } from './reports';
import { listRooms } from './rooms';
import { profitAndLoss, stockValue } from './finance';
import { stockAlerts } from './inventory';
import { supplierFigures } from './purchasing';
import { todayBoard } from './attendance';

export type DashRange = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'custom';
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));

/** `input` is a preset name, or { range, from, to } for a custom date range (owner / manager dashboards). */
export function overview(ctx: Ctx, input: DashRange | { range?: DashRange; from?: string; to?: string } = 'week') {
  const arg = typeof input === 'string' ? { range: input } : (input ?? {});
  const range: DashRange = (['day', 'week', 'month', 'quarter', 'year', 'custom'] as const).includes(arg.range as DashRange) ? (arg.range as DashRange) : 'week';
  requirePerm(ctx, 'dashboard.view');
  const db = ctx.store.db, today = localDate();
  // Room counts are headline figures for anyone who may see the dashboard, even without the Rooms screen.
  const rooms = listRooms({ ...ctx, perms: new Set([...ctx.perms, 'rooms.view']) } as Ctx);
  const count = (s: string) => rooms.filter((r) => r.display_status === s).length;
  const rev = (from: string, to: string) => db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM payments WHERE status='completed' AND paid_date BETWEEN ? AND ?", from, to)!.s - db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM refunds WHERE status='completed' AND refunded_date BETWEEN ? AND ?", from, to)!.s;
  const outstanding = db.all("SELECT i.id FROM invoices i JOIN reservations r ON r.id=i.reservation_id WHERE i.status<>'void' AND r.status IN ('checked_in','checked_out')")
    .reduce((s, i) => s + Math.max(0, totals(ctx.store, i.id).balance_kobo), 0);
  let from: string, to: string;
  if (range === 'custom') {
    if (!isDate(arg.from) || !isDate(arg.to)) throw new AppError('VALIDATION', 'Choose both a start date and an end date.');
    if (arg.from > arg.to) throw new AppError('VALIDATION', 'The start date must not be after the end date.');
    if (Date.parse(arg.to) - Date.parse(arg.from) > 3660 * 86400000) throw new AppError('VALIDATION', 'Please choose a range of 10 years or less.');
    from = arg.from; to = arg.to;
  } else if (range === 'quarter' || range === 'year') {
    const [y, m] = today.split('-').map(Number); const qm = range === 'year' ? 1 : Math.floor((m - 1) / 3) * 3 + 1;
    from = `${y}-${String(qm).padStart(2, '0')}-01`; const endM = range === 'year' ? 12 : qm + 2; to = endOfMonth(`${y}-${String(endM).padStart(2, '0')}-01`);
  } else {
    from = range === 'day' ? today : range === 'week' ? startOfWeek(today) : startOfMonth(today);
    to = range === 'month' ? endOfMonth(today) : range === 'week' ? addDays(from, 6) : today;
  }

  const dailyRevenue = []; for (let i = 13; i >= 0; i--) { const d = addDays(today, -i); dailyRevenue.push({ label: d.slice(5), revenue: rev(d, d) }); }
  const monthlyRevenue = []; for (let i = 11; i >= 0; i--) { const [y, m] = today.split('-').map(Number); const dt = new Date(Date.UTC(y, m - 1 - i, 1)); const a = dt.toISOString().slice(0, 10); monthlyRevenue.push({ label: a.slice(0, 7), revenue: rev(a, endOfMonth(a)) }); }
  const occupancyTrend = []; for (let i = 13; i >= 0; i--) { const d = addDays(today, -i); occupancyTrend.push({ label: d.slice(5), occupancy: occupancyFor(ctx, d).pct }); }
  const methods = db.all("SELECT method, SUM(amount_kobo) AS amount, COUNT(*) AS n FROM payments WHERE status='completed' AND paid_date BETWEEN ? AND ? GROUP BY method", from, to);
  for (const r of db.all<any>("SELECT method, SUM(amount_kobo) AS amount FROM refunds WHERE status='completed' AND refunded_date BETWEEN ? AND ? GROUP BY method", from, to)) { const m = methods.find((x: any) => x.method === r.method); if (m) m.amount -= r.amount; else methods.push({ method: r.method, amount: -r.amount, n: 0 }); }

  return {
    range, from, to,
    cards: {
      total_rooms: rooms.length, available: count('available'), occupied: count('occupied'), reserved: count('reserved'), maintenance: count('maintenance'), dirty: count('dirty'),
      occupancy_pct: occupancyFor(ctx, today).pct,
      checkins_today: db.get<{ n: number }>('SELECT COUNT(*) n FROM check_ins WHERE checkin_date=?', today)!.n,
      checkouts_today: db.get<{ n: number }>('SELECT COUNT(*) n FROM check_outs WHERE checkout_date=?', today)!.n,
      current_guests: db.get<{ n: number }>("SELECT COALESCE(SUM(adults),0) n FROM reservations WHERE status='checked_in'")!.n,
      revenue_today: rev(today, today), revenue_month: rev(startOfMonth(today), endOfMonth(today)), revenue_range: rev(from, to), outstanding_kobo: outstanding,
    },
    dailyRevenue, monthlyRevenue, occupancyTrend, methods,
    recentTransactions: db.all(`SELECT p.reference, p.amount_kobo, p.method, p.status, p.paid_at, u.full_name AS staff, COALESCE(g.full_name,'Walk-in') AS guest FROM payments p JOIN users u ON u.id=p.received_by LEFT JOIN guests g ON g.id=p.guest_id ORDER BY p.paid_at DESC LIMIT 8`),
    recentReservations: db.all(`SELECT r.code, r.status, r.check_in_date, r.check_out_date, g.full_name AS guest, rm.number AS room FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id ORDER BY r.created_at DESC LIMIT 8`),
    professional: professional(ctx, from, to),
    staffActivity: ctx.perms.has('audit.view') ? db.all('SELECT username, action, entity, at FROM audit_logs ORDER BY at DESC, rowid DESC LIMIT 10') : [],
  };
}

/** Professional-edition panels. Each block appears only if the viewer holds the matching permission. */
function professional(ctx: Ctx, from: string, to: string) {
  const db = ctx.store.db, out: Record<string, any> = {};
  if (ctx.perms.has('finance.view')) { const p = profitAndLoss(ctx, { from, to }); out.finance = { revenue_kobo: p.revenue.total_kobo, stock_cost_kobo: p.stock_cost.total_kobo, expenses_kobo: p.operating_expenses.total_kobo, gross_profit_kobo: p.gross_profit_kobo, net_profit_kobo: p.net_profit_kobo, margin_pct: p.margin_pct, supplier_owed_kobo: p.memo.supplier_owed_kobo, supplier_paid_kobo: p.memo.supplier_payments_kobo }; }
  if (ctx.perms.has('inventory.view')) {
    const a = stockAlerts(ctx, {});
    out.inventory = { stock_value_kobo: stockValue(ctx), low: a.low?.length ?? 0, out: a.out?.length ?? 0, expiring: a.expiring?.length ?? 0, overstock: a.over?.length ?? 0, conflicts: a.conflicts?.length ?? 0,
      pending_requests: db.get<{ n: number }>("SELECT COUNT(*) n FROM stock_transfers WHERE status='pending_approval'")!.n, in_transit: db.get<{ n: number }>("SELECT COUNT(*) n FROM stock_transfers WHERE status IN ('issued','partially_received')")!.n,
      pending_adjustments: db.get<{ n: number }>("SELECT COUNT(*) n FROM stock_adjustments WHERE status='pending_approval'")!.n,
      top_movers: db.all(`SELECT p.name, SUM(-m.qty_milli) AS qty_milli FROM stock_movements m JOIN products p ON p.id=m.product_id WHERE m.movement_type='sale' AND m.moved_date BETWEEN ? AND ? GROUP BY p.id ORDER BY 2 DESC LIMIT 5`, from, to) };
  }
  if (ctx.perms.has('purchasing.view')) {
    out.purchasing = { pending_approval: db.get<{ n: number }>("SELECT COUNT(*) n FROM purchase_orders WHERE status='pending_approval'")!.n, awaiting_delivery: db.get<{ n: number }>("SELECT COUNT(*) n FROM purchase_orders WHERE status IN ('approved','sent','partially_received')")!.n,
      owed_kobo: db.all<any>('SELECT id FROM suppliers').reduce((s, r) => s + Math.max(0, supplierFigures(ctx.store, r.id).balance_kobo), 0) };
  }
  if (ctx.perms.has('attendance.view') || ctx.perms.has('attendance.manage')) { const b = todayBoard(ctx); out.staff = { on_duty: b.on_duty, late: b.late, absent: b.absent, completed: b.completed, upcoming: b.upcoming }; }
  return out;
}
