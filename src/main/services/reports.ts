import { actionLabel, SENSITIVE_ACTIONS } from '@shared/actions';
import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Permission } from '@shared/permissions';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { addDays, diffDays, localDate, startOfMonth, startOfWeek } from '@shared/dates';
import { totals } from './billing';
import { formatNaira } from '@shared/money';
import { isProReport, proTypes, runProReport } from './reports-pro';

export type Col = { key: string; label: string; type?: 'text' | 'money' | 'int' | 'date' };
export interface Report { type: string; title: string; from: string; to: string; columns: Col[]; rows: Record<string, any>[]; summary: { label: string; value: string }[] }

export const REPORT_TYPES = [
  { type: 'daily_revenue', label: 'Daily revenue' }, { type: 'weekly_revenue', label: 'Weekly revenue' }, { type: 'monthly_revenue', label: 'Monthly revenue' },
  { type: 'occupancy', label: 'Room occupancy' }, { type: 'guest_history', label: 'Guest history' }, { type: 'checkin_checkout', label: 'Check-in & check-out' },
  { type: 'payments', label: 'Payments' }, { type: 'outstanding', label: 'Outstanding balances' }, { type: 'expenses', label: 'Expenses' },
  { type: 'pos_sales', label: 'Restaurant & bar sales' }, { type: 'staff_activity', label: 'Staff activity' }, { type: 'profit_summary', label: 'Income vs expenses' },
] as const;

/** Having "reports.view" is not enough: each report also needs the permission for the data it shows (any one of the listed). An outlet role such as the Restaurant Manager therefore only sees its own sales, not hotel-wide money or guest records. */
const BASE_REPORT_PERMS: Record<string, Permission[]> = {
  daily_revenue: ['billing.view'], weekly_revenue: ['billing.view'], monthly_revenue: ['billing.view'], payments: ['billing.view'], outstanding: ['billing.view'],
  occupancy: ['reservations.view'], checkin_checkout: ['reservations.view'], guest_history: ['guests.view'], expenses: ['expenses.view'],
  pos_sales: ['pos.view', 'finance.view'], staff_activity: ['audit.view'], profit_summary: ['finance.view'],
};
const canSeeBase = (ctx: Ctx, type: string) => ctx.perms.has('reports.view') && (BASE_REPORT_PERMS[type] ?? []).some((p) => ctx.perms.has(p));

export function listTypes(ctx: Ctx) { const base = REPORT_TYPES.filter((t) => canSeeBase(ctx, t.type)); return [...base, ...proTypes(ctx)]; }

function revenueRows(ctx: Ctx, from: string, to: string, key: (d: string) => string) {
  const pays = ctx.store.db.all("SELECT * FROM payments WHERE status='completed' AND paid_date BETWEEN ? AND ?", from, to);
  const map = new Map<string, any>();
  for (const p of pays) {
    const k = key(p.paid_date);
    const r = map.get(k) ?? { period: k, cash: 0, transfer: 0, pos: 0, other: 0, rooms: 0, restaurant: 0, total: 0, count: 0 };
    r[p.method] += p.amount_kobo; r.total += p.amount_kobo; r.count++;
    if (p.order_id) r.restaurant += p.amount_kobo; else r.rooms += p.amount_kobo;
    map.set(k, r);
  }
  for (const f of ctx.store.db.all<any>("SELECT * FROM refunds WHERE status='completed' AND refunded_date BETWEEN ? AND ?", from, to)) {
    const k = key(f.refunded_date); const r = map.get(k) ?? { period: k, cash: 0, transfer: 0, pos: 0, other: 0, rooms: 0, restaurant: 0, total: 0, count: 0 };
    r[f.method] -= f.amount_kobo; r.total -= f.amount_kobo; if (f.order_id) r.restaurant -= f.amount_kobo; else r.rooms -= f.amount_kobo; map.set(k, r);
  }
  return [...map.values()].sort((a, b) => a.period.localeCompare(b.period));
}
const REV_COLS: Col[] = [{ key: 'period', label: 'Period', type: 'date' }, { key: 'cash', label: 'Cash', type: 'money' }, { key: 'transfer', label: 'Transfer', type: 'money' }, { key: 'pos', label: 'POS', type: 'money' }, { key: 'other', label: 'Other', type: 'money' }, { key: 'rooms', label: 'Rooms', type: 'money' }, { key: 'restaurant', label: 'Restaurant/Bar', type: 'money' }, { key: 'total', label: 'Total', type: 'money' }, { key: 'count', label: 'Payments', type: 'int' }];
const sum = (rows: any[], k: string) => rows.reduce((s, r) => s + (r[k] || 0), 0);

export function occupancyFor(ctx: Ctx, date: string) {
  const total = ctx.store.db.get<{ n: number }>('SELECT COUNT(*) n FROM rooms WHERE is_active=1')!.n;
  const occ = ctx.store.db.get<{ n: number }>("SELECT COUNT(*) n FROM reservations WHERE status IN ('checked_in','checked_out') AND check_in_date<=? AND check_out_date>?", date, date)!.n;
  return { total, occupied: occ, pct: total ? Math.round((occ / total) * 1000) / 10 : 0 };
}

export function runReport(ctx: Ctx, input: unknown): Report {
  const d = parse(z.object({ type: z.string(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), location_id: z.string().optional() }), input);
  if (!isProReport(d.type)) { requirePerm(ctx, 'reports.view'); if (BASE_REPORT_PERMS[d.type] && !canSeeBase(ctx, d.type)) throw new AppError('FORBIDDEN', 'Your role cannot open this report.'); }
  const today = localDate();
  const from = d.from ?? startOfMonth(today), to = d.to ?? today;
  if (to < from) throw new AppError('VALIDATION', 'The end date is before the start date.');
  if (diffDays(from, to) > 800) throw new AppError('VALIDATION', 'Please choose a range of under 800 days.');
  if (isProReport(d.type)) return runProReport(ctx, d.type, from, to, d.location_id);
  const base = { type: d.type, from, to };
  const title = REPORT_TYPES.find((t) => t.type === d.type)?.label;
  if (!title) throw new AppError('VALIDATION', 'Unknown report type.');
  const db = ctx.store.db;

  switch (d.type) {
    case 'daily_revenue': case 'weekly_revenue': case 'monthly_revenue': {
      const key = d.type === 'daily_revenue' ? (x: string) => x : d.type === 'weekly_revenue' ? (x: string) => startOfWeek(x) : (x: string) => x.slice(0, 7);
      const rows = revenueRows(ctx, from, to, key);
      const label = d.type === 'weekly_revenue' ? 'Week starting' : d.type === 'monthly_revenue' ? 'Month' : 'Date';
      return { ...base, title: `${title} report`, columns: [{ ...REV_COLS[0], label }, ...REV_COLS.slice(1)], rows, summary: [{ label: 'Total revenue', value: formatNaira(sum(rows, 'total')) }, { label: 'Rooms', value: formatNaira(sum(rows, 'rooms')) }, { label: 'Restaurant & bar', value: formatNaira(sum(rows, 'restaurant')) }, { label: 'Payments', value: String(sum(rows, 'count')) }] };
    }
    case 'occupancy': {
      const rows = []; for (let day = from; day <= to && rows.length < 400; day = addDays(day, 1)) { const o = occupancyFor(ctx, day); rows.push({ date: day, total: o.total, occupied: o.occupied, available: o.total - o.occupied, pct: o.pct }); }
      const avg = rows.length ? Math.round((rows.reduce((s, r) => s + r.pct, 0) / rows.length) * 10) / 10 : 0;
      return { ...base, title: 'Room occupancy report', columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'total', label: 'Rooms', type: 'int' }, { key: 'occupied', label: 'Occupied', type: 'int' }, { key: 'available', label: 'Free', type: 'int' }, { key: 'pct', label: 'Occupancy %' }], rows, summary: [{ label: 'Average occupancy', value: `${avg}%` }, { label: 'Days', value: String(rows.length) }] };
    }
    case 'guest_history': {
      const rows = db.all(`SELECT g.full_name, g.phone, rm.number AS room, r.check_in_date, r.check_out_date, r.nights, r.status, r.expected_total_kobo AS total
        FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id WHERE r.check_in_date<=? AND r.check_out_date>=? AND r.status IN ('checked_in','checked_out') ORDER BY r.check_in_date DESC`, to, from);
      return { ...base, title: 'Guest history report', columns: [{ key: 'full_name', label: 'Guest' }, ...(ctx.user.role === 'owner' ? [{ key: 'phone', label: 'Phone' }] : []), { key: 'room', label: 'Room' }, { key: 'check_in_date', label: 'Arrived', type: 'date' }, { key: 'check_out_date', label: 'Departure', type: 'date' }, { key: 'nights', label: 'Nights', type: 'int' }, { key: 'status', label: 'Status' }, { key: 'total', label: 'Room total', type: 'money' }], rows, summary: [{ label: 'Stays', value: String(rows.length) }, { label: 'Distinct guests', value: String(new Set(rows.map((r) => r.full_name + r.phone)).size) }] };
    }
    case 'checkin_checkout': {
      const ins = db.all(`SELECT c.checkin_date AS date, 'Check-in' AS event, g.full_name AS guest, rm.number AS room, u.full_name AS staff, NULL AS balance FROM check_ins c JOIN guests g ON g.id=c.guest_id JOIN rooms rm ON rm.id=c.room_id JOIN users u ON u.id=c.checked_in_by WHERE c.checkin_date BETWEEN ? AND ?`, from, to);
      const outs = db.all(`SELECT c.checkout_date AS date, 'Check-out' AS event, g.full_name AS guest, rm.number AS room, u.full_name AS staff, c.balance_kobo AS balance FROM check_outs c JOIN reservations r ON r.id=c.reservation_id JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id JOIN users u ON u.id=c.checked_out_by WHERE c.checkout_date BETWEEN ? AND ?`, from, to);
      const rows = [...ins, ...outs].sort((a, b) => a.date.localeCompare(b.date));
      return { ...base, title: 'Check-in & check-out report', columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'event', label: 'Event' }, { key: 'guest', label: 'Guest' }, { key: 'room', label: 'Room' }, { key: 'staff', label: 'Staff' }, { key: 'balance', label: 'Balance left', type: 'money' }], rows, summary: [{ label: 'Check-ins', value: String(ins.length) }, { label: 'Check-outs', value: String(outs.length) }] };
    }
    case 'payments': {
      const rows = db.all(`SELECT p.paid_date AS date, p.reference, COALESCE(g.full_name,'Walk-in') AS guest, COALESCE(i.number,o.number) AS ref_doc, p.method, p.amount_kobo AS amount, p.status, u.full_name AS staff
        FROM payments p JOIN users u ON u.id=p.received_by LEFT JOIN guests g ON g.id=p.guest_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN orders o ON o.id=p.order_id WHERE p.paid_date BETWEEN ? AND ? ORDER BY p.paid_at`, from, to);
      for (const f of db.all<any>(`SELECT f.refunded_date AS date, f.reference, COALESCE(g.full_name,'Walk-in') AS guest, i.number AS ref_doc, f.method, -f.amount_kobo AS amount, 'refund' AS status, u.full_name AS staff FROM refunds f JOIN users u ON u.id=f.refunded_by LEFT JOIN guests g ON g.id=f.guest_id LEFT JOIN invoices i ON i.id=f.invoice_id WHERE f.status='completed' AND f.refunded_date BETWEEN ? AND ?`, from, to)) rows.push(f);
      rows.sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));
      const ok = rows.filter((r) => r.status === 'completed' || r.status === 'refund');
      return { ...base, title: 'Payment report', columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'reference', label: 'Reference' }, { key: 'guest', label: 'Guest' }, { key: 'ref_doc', label: 'Invoice / Order' }, { key: 'method', label: 'Method' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'status', label: 'Status' }, { key: 'staff', label: 'Received by' }], rows, summary: [{ label: 'Completed', value: formatNaira(sum(ok, 'amount')) }, { label: 'Reversed', value: formatNaira(sum(rows.filter((r) => r.status === 'reversed'), 'amount')) }, { label: 'Transactions', value: String(rows.length) }] };
    }
    case 'outstanding': {
      const rows = db.all(`SELECT i.id, i.number, g.full_name AS guest, rm.number AS room, r.status AS stay_status, r.check_out_date FROM invoices i JOIN guests g ON g.id=i.guest_id JOIN reservations r ON r.id=i.reservation_id JOIN rooms rm ON rm.id=r.room_id WHERE i.status<>'void' AND r.status IN ('checked_in','checked_out')`)
        .map((i) => ({ ...i, ...totals(ctx.store, i.id) })).filter((i) => i.balance_kobo > 0).map((i) => ({ number: i.number, guest: i.guest, room: i.room, stay_status: i.stay_status, departure: i.check_out_date, total: i.total_kobo, paid: i.paid_kobo, balance: i.balance_kobo }));
      return { ...base, title: 'Outstanding balance report', columns: [{ key: 'number', label: 'Invoice' }, { key: 'guest', label: 'Guest' }, { key: 'room', label: 'Room' }, { key: 'stay_status', label: 'Stay' }, { key: 'departure', label: 'Departure', type: 'date' }, { key: 'total', label: 'Billed', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }], rows, summary: [{ label: 'Total outstanding', value: formatNaira(sum(rows, 'balance')) }, { label: 'Invoices', value: String(rows.length) }] };
    }
    case 'expenses': {
      const rows = db.all(`SELECT e.expense_date AS date, c.name AS category, e.description, e.method, e.amount_kobo AS amount, u.full_name AS staff, e.status FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.recorded_by WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date`, from, to);
      const act = rows.filter((r) => r.status === 'active');
      const byCat = new Map<string, number>(); for (const r of act) byCat.set(r.category, (byCat.get(r.category) ?? 0) + r.amount);
      return { ...base, title: 'Expense report', columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category' }, { key: 'description', label: 'Description' }, { key: 'method', label: 'Method' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'staff', label: 'Recorded by' }, { key: 'status', label: 'Status' }], rows, summary: [{ label: 'Total expenses', value: formatNaira(sum(act, 'amount')) }, ...[...byCat].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => ({ label: k, value: formatNaira(v) }))] };
    }
    case 'pos_sales': {
      const rows = db.all(`SELECT date(o.closed_at,'localtime') AS date, o.number, COALESCE(t.name, o.kind) AS place, COALESCE(o.price_category_name, 'Normal') AS price_category, o.status, u.full_name AS staff,
          (SELECT COALESCE(SUM(quantity*unit_kobo),0) FROM order_items WHERE order_id=o.id AND status<>'void') - o.discount_kobo AS total
        FROM orders o LEFT JOIN pos_tables t ON t.id=o.table_id JOIN users u ON u.id=o.created_by WHERE o.status IN ('paid','room_charged') AND date(o.closed_at,'localtime') BETWEEN ? AND ? ORDER BY o.closed_at`, from, to);
      return { ...base, title: 'Restaurant & bar sales', columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'number', label: 'Order' }, { key: 'place', label: 'Table / Type' }, { key: 'price_category', label: 'Price category' }, { key: 'status', label: 'Settled' }, { key: 'staff', label: 'Staff' }, { key: 'total', label: 'Total', type: 'money' }], rows, summary: [{ label: 'Sales', value: formatNaira(sum(rows, 'total')) }, { label: 'Orders', value: String(rows.length) }, { label: 'Charged to rooms', value: formatNaira(sum(rows.filter((r) => r.status === 'room_charged'), 'total')) }] };
    }
    case 'staff_activity': {
      const rows = db.all(`SELECT COALESCE(username,'(unknown)') AS staff, action, COUNT(*) AS n, MAX(at) AS last FROM audit_logs WHERE substr(at,1,10) BETWEEN ? AND ? GROUP BY username, action ORDER BY username, n DESC`, from, to);
      return { ...base, title: 'Staff activity report', columns: [{ key: 'staff', label: 'Staff' }, { key: 'label', label: 'Action' }, { key: 'n', label: 'Count', type: 'int' }, { key: 'last', label: 'Last at' }], rows: rows.map((r: any) => ({ ...r, label: actionLabel(r.action) + (SENSITIVE_ACTIONS.has(r.action) ? ' (review)' : '') })), summary: [{ label: 'Events', value: String(sum(rows, 'n')) }, { label: 'Staff', value: String(new Set(rows.map((r) => r.staff)).size) }] };
    }
    default: { // profit_summary
      const inc = revenueRows(ctx, from, to, (x) => x.slice(0, 7)); const exp = db.all("SELECT substr(expense_date,1,7) AS m, SUM(amount_kobo) AS s FROM expenses WHERE status='active' AND expense_date BETWEEN ? AND ? GROUP BY m", from, to);
      const months = [...new Set([...inc.map((r) => r.period), ...exp.map((r) => r.m)])].sort();
      const rows = months.map((m) => { const i = inc.find((r) => r.period === m)?.total ?? 0, e = exp.find((r) => r.m === m)?.s ?? 0; return { month: m, income: i, expenses: e, net: i - e }; });
      return { ...base, title: 'Income vs expenses', columns: [{ key: 'month', label: 'Month' }, { key: 'income', label: 'Income', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' }, { key: 'net', label: 'Net', type: 'money' }], rows, summary: [{ label: 'Income', value: formatNaira(sum(rows, 'income')) }, { label: 'Expenses', value: formatNaira(sum(rows, 'expenses')) }, { label: 'Net', value: formatNaira(sum(rows, 'net')) }] };
    }
  }
}

const esc = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s) && !/^-?\d[\d,]*(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function cell(c: Col, v: any): string { return c.type === 'money' ? (v == null ? '' : formatNaira(v, { symbol: false })) : v == null ? '' : String(v); }
export function toCsv(r: Report): string {
  const lines = [r.columns.map((c) => esc(c.label)).join(','), ...r.rows.map((row) => r.columns.map((c) => esc(cell(c, row[c.key]))).join(','))];
  return '﻿' + lines.join('\r\n') + '\r\n';
}
