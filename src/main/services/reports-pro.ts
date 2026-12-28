import type { Ctx } from '../core/context';
import type { Report, Col } from './reports';
import { requireAny } from '../core/guard';
import { formatNaira } from '@shared/money';
import { fromMilli, stockLevels, listMovements, stockAlerts, listAdjustments, KIND_LABEL } from './inventory';
import { listTransfers, TRANSFER_STATUS_LABEL } from './transfers';
import { listPOs, listSupplierPayments, supplierBalances, PO_STATUS_LABEL } from './purchasing';
import { profitAndLoss } from './finance';
import { runAuditReport } from './reports-audit';
import { listAttendance, summary } from './attendance';
import { localDate } from '@shared/dates';

/** Clock times are stored in UTC; reports show them in this computer's local time. */
const hm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const T = (key: string, label: string, type?: Col['type']): Col => ({ key, label, type });
/** type → [label, permissions (any of)] */
export const PRO_REPORTS: Record<string, [string, string[]]> = {
  stock_levels: ['Stock levels', ['inventory.view']], stock_valuation: ['Stock valuation', ['inventory.view', 'finance.view']], stock_movements: ['Stock movements', ['inventory.view']], low_stock: ['Low & out-of-stock', ['inventory.view']],
  expiring_stock: ['Expiring stock', ['inventory.view']], stock_adjustments: ['Stock adjustments, damage & wastage', ['inventory.view']], transfers: ['Stock requests & transfers', ['inventory.view', 'stock.request']],
  purchase_orders: ['Purchase orders', ['purchasing.view']], supplier_balances: ['Supplier balances', ['suppliers.view', 'finance.view']], supplier_payments: ['Supplier payments', ['purchasing.view', 'finance.view']],
  profit_loss: ['Profit & loss', ['finance.view']], attendance: ['Staff attendance', ['attendance.view', 'attendance.manage']], attendance_summary: ['Hours worked per staff', ['attendance.view', 'attendance.manage']], shift_roster: ['Shift roster', ['attendance.view', 'attendance.manage']],
};
Object.assign(PRO_REPORTS, {
  service_sales: ['Other services sales (gym etc.)', ['services.manage', 'reports.view', 'audit.review', 'finance.view']],
  audit_exceptions: ['Audit: discounts, voids, reversals & approvals', ['audit.review']],
  audit_outlet_listing: ['Audit: outlet stock listing', ['audit.review', 'inventory.view']],
  audit_sales_by_outlet: ['Audit: sales by outlet & staff', ['audit.review']],
  audit_counts: ['Audit: stock counts & variances', ['audit.review']],
});
export const isProReport = (t: string) => t in PRO_REPORTS;
export function proTypes(ctx: Ctx) { return Object.entries(PRO_REPORTS).filter(([, [, p]]) => p.some((x) => ctx.perms.has(x as any))).map(([type, [label]]) => ({ type, label })); }

export function runProReport(ctx: Ctx, type: string, from: string, to: string, location_id?: string): Report {
  const [title, perms] = PRO_REPORTS[type]; requireAny(ctx, perms as any);
  const base = { type, from, to, title };
  const qty = (m: number) => fromMilli(m);
  if (type === 'service_sales' || type.startsWith('audit_')) return runAuditReport(ctx, type, from, to, location_id);
  switch (type) {
    case 'stock_levels': case 'stock_valuation': {
      const rows = stockLevels(ctx, { location_id }).map((r: any) => ({ location: r.location_name, product: r.product_name, sku: r.sku, unit: r.unit_abbr, qty: qty(r.qty_milli), cost: r.cost_kobo, value: r.value_kobo, status: r.status }));
      return { ...base, columns: [T('location', 'Location'), T('product', 'Item'), T('sku', 'SKU'), T('unit', 'Unit'), T('qty', 'Quantity'), T('cost', 'Unit cost', 'money'), T('value', 'Value', 'money'), T('status', 'Status')], rows, summary: [{ label: 'Total value', value: formatNaira(rows.reduce((s: number, r: any) => s + r.value, 0)) }, { label: 'Lines', value: String(rows.length) }] };
    }
    case 'stock_movements': {
      const rows = listMovements(ctx, { from, to, location_id, limit: 2000 }).map((m: any) => ({ date: m.moved_date, location: m.location_name, product: m.product_name, type: KIND_LABEL[m.movement_type] ?? m.movement_type, qty: qty(m.qty_milli), unit: m.unit_abbr, ref: m.reference_no ?? '', reason: m.reason ?? '', staff: m.staff_name }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('location', 'Location'), T('product', 'Item'), T('type', 'Type'), T('qty', 'Qty'), T('unit', 'Unit'), T('ref', 'Reference'), T('reason', 'Reason'), T('staff', 'Staff')], rows, summary: [{ label: 'Movements', value: String(rows.length) }] };
    }
    case 'low_stock': case 'expiring_stock': {
      const a: any = stockAlerts(ctx, { location_id });
      const src = type === 'low_stock' ? [...a.out.map((r: any) => ({ ...r, kind: 'Out of stock' })), ...a.low.map((r: any) => ({ ...r, kind: 'Low' }))] : a.expiring.map((r: any) => ({ ...r, kind: 'Expiring' }));
      const rows = src.map((r: any) => ({ location: r.location_name, product: r.product_name, kind: r.kind, qty: qty(r.qty_milli ?? 0), min: qty(r.min_stock_milli ?? 0), expiry: r.expiry_date ?? '' }));
      return { ...base, columns: [T('location', 'Location'), T('product', 'Item'), T('kind', 'Alert'), T('qty', 'Quantity'), T('min', 'Minimum'), T('expiry', 'Expiry')], rows, summary: [{ label: 'Items', value: String(rows.length) }] };
    }
    case 'stock_adjustments': {
      const rows = listAdjustments(ctx, { from, to, location_id }).map((a: any) => ({ date: a.created_at.slice(0, 10), number: a.number, location: a.location_name, product: a.product_name, kind: KIND_LABEL[a.kind] ?? a.kind, qty: qty(a.qty_milli), value: a.value_kobo, status: a.status, by: a.requested_by_name, reason: a.reason }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('number', 'No.'), T('location', 'Location'), T('product', 'Item'), T('kind', 'Kind'), T('qty', 'Qty'), T('value', 'Value', 'money'), T('status', 'Status'), T('by', 'By'), T('reason', 'Reason')], rows,
        summary: [{ label: 'Value (posted)', value: formatNaira(rows.filter((r: any) => r.status === 'posted').reduce((s: number, r: any) => s + r.value, 0)) }] };
    }
    case 'transfers': {
      const rows = listTransfers(ctx, {}).filter((t: any) => t.created_at.slice(0, 10) >= from && t.created_at.slice(0, 10) <= to).map((t: any) => ({ date: t.created_at.slice(0, 10), number: t.number, from: t.source_name, to: t.dest_name, status: TRANSFER_STATUS_LABEL[t.status] ?? t.status, items: t.item_count, by: t.requested_by_name }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('number', 'No.'), T('from', 'From'), T('to', 'To'), T('status', 'Status'), T('items', 'Lines', 'int'), T('by', 'Requested by')], rows, summary: [{ label: 'Transfers', value: String(rows.length) }] };
    }
    case 'purchase_orders': {
      const rows = listPOs(ctx, { from, to }).map((o: any) => ({ date: o.created_at.slice(0, 10), number: o.number, supplier: o.supplier_name, warehouse: o.warehouse_name, status: PO_STATUS_LABEL[o.status], total: o.total_kobo, invoiced: o.invoiced_kobo, paid: o.paid_kobo, outstanding: o.outstanding_kobo }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('number', 'PO'), T('supplier', 'Supplier'), T('warehouse', 'Warehouse'), T('status', 'Status'), T('total', 'Ordered', 'money'), T('invoiced', 'Received value', 'money'), T('paid', 'Paid', 'money'), T('outstanding', 'Outstanding', 'money')], rows, summary: [{ label: 'Ordered', value: formatNaira(rows.reduce((s: number, r: any) => s + r.total, 0)) }] };
    }
    case 'supplier_balances': {
      const rows = supplierBalances(ctx).map((s: any) => ({ supplier: s.name, phone: s.phone ?? '', invoiced: s.invoiced_kobo, paid: s.paid_kobo, balance: s.balance_kobo }));
      return { ...base, columns: [T('supplier', 'Supplier'), ...(ctx.user.role === 'owner' ? [T('phone', 'Phone')] : []), T('invoiced', 'Goods received', 'money'), T('paid', 'Paid', 'money'), T('balance', 'Owed', 'money')], rows, summary: [{ label: 'Total owed', value: formatNaira(rows.reduce((s: number, r: any) => s + Math.max(0, r.balance), 0)) }] };
    }
    case 'supplier_payments': {
      const rows = listSupplierPayments(ctx, { from, to }).map((p: any) => ({ date: p.paid_date, number: p.number, supplier: p.supplier_name, po: p.po_number ?? '', method: p.method, amount: p.amount_kobo, status: p.status, by: p.recorded_by_name }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('number', 'No.'), T('supplier', 'Supplier'), T('po', 'PO'), T('method', 'Method'), T('amount', 'Amount', 'money'), T('status', 'Status'), T('by', 'Recorded by')], rows, summary: [{ label: 'Paid', value: formatNaira(rows.filter((r: any) => r.status === 'completed').reduce((s: number, r: any) => s + r.amount, 0)) }] };
    }
    case 'profit_loss': {
      const p = profitAndLoss(ctx, { from, to, location_id });
      const rows: any[] = [{ line: 'Room revenue', amount: p.revenue.rooms_kobo }, { line: 'Restaurant & bar revenue', amount: p.revenue.restaurant_bar_kobo }, { line: 'TOTAL REVENUE', amount: p.revenue.total_kobo },
        ...p.stock_cost.lines.map((l: any) => ({ line: `Less: ${l.label}`, amount: -l.amount_kobo })), { line: 'GROSS PROFIT', amount: p.gross_profit_kobo },
        ...p.operating_expenses.lines.map((l: any) => ({ line: `Less: ${l.category}`, amount: -l.amount_kobo })), { line: 'NET PROFIT', amount: p.net_profit_kobo }];
      return { ...base, columns: [T('line', 'Line'), T('amount', 'Amount', 'money')], rows, summary: [{ label: 'Net profit', value: formatNaira(p.net_profit_kobo) }, { label: 'Margin', value: `${p.margin_pct}%` }, { label: 'Note', value: 'Purchases are counted when used, not when bought' }] };
    }
    case 'attendance': {
      const rows = listAttendance(ctx, { from, to }).map((a: any) => ({ date: a.work_date, staff: a.full_name, shift: a.shift_name ?? 'Unscheduled', in: hm(a.clock_in_at), out: a.clock_out_at ? hm(a.clock_out_at) : 'on duty', late: a.late_minutes, hours: Math.round((a.worked_minutes / 60) * 10) / 10, adjusted: a.adjust_reason ?? '' }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('staff', 'Staff'), T('shift', 'Shift'), T('in', 'Clock in'), T('out', 'Clock out'), T('late', 'Late (min)', 'int'), T('hours', 'Hours'), T('adjusted', 'Correction')], rows, summary: [{ label: 'Records', value: String(rows.length) }] };
    }
    case 'shift_roster': {
      const rows = ctx.store.db.all<any>(`SELECT a.work_date, a.ends_at, u.full_name, u.role, s.name AS shift_name, s.start_time, s.end_time, s.duration_unit, a.is_cancelled,
          (SELECT COUNT(*) FROM attendance t WHERE t.assignment_id=a.id) AS clocked FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN shifts s ON s.id=a.shift_id
          WHERE a.work_date BETWEEN ? AND ? ORDER BY a.work_date, s.start_time, u.full_name COLLATE NOCASE`, from, to)
        .map((r) => ({ date: r.work_date, staff: r.full_name, role: r.role, shift: r.shift_name, hours: r.duration_unit ? `${r.start_time} until ${r.ends_at.replace('T', ' ')}` : `${r.start_time} - ${r.end_time}`,
          status: r.is_cancelled ? 'Cancelled' : r.clocked ? 'Attended' : (r.duration_unit ? r.ends_at.slice(0, 10) : r.work_date) < localDate() ? 'Missed' : 'Upcoming' }));
      return { ...base, columns: [T('date', 'Date', 'date'), T('staff', 'Staff'), T('role', 'Role'), T('shift', 'Shift'), T('hours', 'Time'), T('status', 'Status')], rows,
        summary: [{ label: 'Rostered', value: String(rows.filter((r) => r.status !== 'Cancelled').length) }, { label: 'Attended', value: String(rows.filter((r) => r.status === 'Attended').length) }, { label: 'Missed', value: String(rows.filter((r) => r.status === 'Missed').length) }] };
    }
    default: {
      const s = summary(ctx, { from, to });
      return { ...base, columns: [T('full_name', 'Staff'), T('role', 'Role'), T('days', 'Days present', 'int'), T('hours', 'Hours'), T('late_count', 'Times late', 'int'), T('missed_shifts', 'Missed shifts', 'int')], rows: s.rows, summary: [{ label: 'Staff', value: String(s.rows.length) }] };
    }
  }
}
