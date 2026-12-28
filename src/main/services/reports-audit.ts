import type { Ctx } from '../core/context';
import type { Report, Col } from './reports';
import { formatNaira } from '@shared/money';
import { actionLabel, SENSITIVE_ACTIONS } from '@shared/actions';
import { fromMilli } from './inventory';

const T = (key: string, label: string, type?: Col['type']): Col => ({ key, label, type });
const hm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const ld = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const RECEIVED = ['opening', 'purchase', 'transfer_in', 'transfer_return', 'correction_in', 'sale_reversal'];
/** details JSON → one readable line (reason, amount, who approved) */
function detailText(json: string | null) {
  if (!json) return '';
  try { const d = JSON.parse(json); const parts: string[] = [];
    for (const [k, v] of Object.entries<any>(d)) { if (v === null || v === undefined || typeof v === 'object') continue; const lbl = k.replace(/_/g, ' '); parts.push(/kobo$/.test(k) || k === 'amount' || k === 'total' ? `${lbl.replace(' kobo', '')}: ${formatNaira(Number(v))}` : `${lbl}: ${v}`); }
    return parts.join(' · ').slice(0, 220); } catch { return json.slice(0, 220); }
}

export function runAuditReport(ctx: Ctx, type: string, from: string, to: string, location_id?: string): Report {
  const db = ctx.store.db;
  switch (type) {
    case 'audit_exceptions': {
      const acts = [...SENSITIVE_ACTIONS];
      const rows = db.all<any>(`SELECT at, username, action, entity_id, details FROM audit_logs WHERE substr(at,1,10) BETWEEN ? AND ? AND action IN (${acts.map(() => '?').join(',')}) ORDER BY at`, from, to, ...acts)
        .map((a) => ({ date: ld(a.at), time: hm(a.at), staff: a.username ?? 'system', action: actionLabel(a.action), detail: detailText(a.details) }));
      const by = new Map<string, number>(); for (const r of rows) by.set(r.action, (by.get(r.action) ?? 0) + 1);
      return { type, from, to, title: 'Audit: discounts, voids, reversals, approvals & corrections', columns: [T('date', 'Date', 'date'), T('time', 'Time'), T('staff', 'Staff'), T('action', 'What happened'), T('detail', 'Details (reason, amount, approver)')], rows,
        summary: [{ label: 'Items to review', value: String(rows.length) }, ...[...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => ({ label: k, value: String(v) }))] };
    }
    case 'audit_outlet_listing': {
      const locs = db.all<any>(`SELECT id, name FROM locations WHERE is_active=1 ${location_id ? 'AND id=?' : "AND kind='outlet'"} ORDER BY name`, ...(location_id ? [location_id] : []));
      const rows: any[] = [];
      for (const l of locs) {
        const prods = db.all<any>(`SELECT p.id, p.name, u.abbr,
            COALESCE(SUM(CASE WHEN m.moved_date < ? THEN m.qty_milli END),0) AS opening,
            COALESCE(SUM(CASE WHEN m.moved_date BETWEEN ? AND ? AND m.movement_type IN (${RECEIVED.map(() => '?').join(',')}) THEN m.qty_milli END),0) AS received,
            COALESCE(SUM(CASE WHEN m.moved_date BETWEEN ? AND ? AND m.movement_type IN ('sale') THEN -m.qty_milli END),0) AS sold,
            COALESCE(SUM(CASE WHEN m.moved_date BETWEEN ? AND ? AND m.movement_type NOT IN ('sale',${RECEIVED.map(() => '?').join(',')}) THEN -m.qty_milli END),0) AS other_out,
            COALESCE(SUM(CASE WHEN m.moved_date <= ? THEN m.qty_milli END),0) AS closing
          FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN units u ON u.id=p.unit_id WHERE m.location_id=? GROUP BY p.id ORDER BY p.name COLLATE NOCASE`,
          from, from, to, ...RECEIVED, from, to, from, to, ...RECEIVED, to, l.id);
        for (const p of prods) if (p.opening || p.received || p.sold || p.other_out || p.closing) rows.push({ outlet: l.name, product: p.name, unit: p.abbr, opening: fromMilli(p.opening), received: fromMilli(p.received), sold: fromMilli(p.sold), other: fromMilli(p.other_out), closing: fromMilli(p.closing) });
      }
      return { type, from, to, title: 'Audit: outlet stock listing (opening, received, sold, other out, closing)', columns: [T('outlet', 'Outlet'), T('product', 'Item'), T('unit', 'Unit'), T('opening', 'Opening'), T('received', 'Received'), T('sold', 'Sold'), T('other', 'Wasted / other out'), T('closing', 'Closing')], rows,
        summary: [{ label: 'Outlets', value: String(locs.length) }, { label: 'Items listed', value: String(rows.length) }] };
    }
    case 'audit_sales_by_outlet': {
      const rows = db.all<any>(`SELECT COALESCE(o.price_category_name,'Normal prices') AS outlet, u.full_name AS staff, COUNT(*) AS orders,
          SUM((SELECT COALESCE(SUM(quantity*unit_kobo),0) FROM order_items WHERE order_id=o.id AND status<>'void')) AS gross, SUM(o.discount_kobo) AS discount
        FROM orders o JOIN users u ON u.id=o.created_by WHERE o.status IN ('paid','room_charged') AND date(o.closed_at,'localtime') BETWEEN ? AND ? GROUP BY 1, 2 ORDER BY 1, gross DESC`, from, to)
        .map((r) => ({ outlet: r.outlet, staff: r.staff, orders: r.orders, gross: r.gross, discount: r.discount, net: r.gross - r.discount }));
      const sum = (k: string) => rows.reduce((s, r: any) => s + r[k], 0);
      return { type, from, to, title: 'Audit: sales by outlet (price list) and staff', columns: [T('outlet', 'Outlet / price list'), T('staff', 'Staff'), T('orders', 'Orders', 'int'), T('gross', 'Sales', 'money'), T('discount', 'Discounts', 'money'), T('net', 'Net', 'money')], rows,
        summary: [{ label: 'Net sales', value: formatNaira(sum('net')) }, { label: 'Discounts given', value: formatNaira(sum('discount')) }] };
    }
    case 'audit_counts': {
      const rows = db.all<any>(`SELECT c.*, l.name AS location_name, u.full_name AS by_name FROM audit_counts c JOIN locations l ON l.id=c.location_id JOIN users u ON u.id=c.counted_by WHERE c.count_date BETWEEN ? AND ? ${location_id ? 'AND c.location_id=?' : ''} ORDER BY c.count_date DESC, c.created_at DESC`, from, to, ...(location_id ? [location_id] : []))
        .map((c) => ({ date: c.count_date, number: c.number, outlet: c.location_name, by: c.by_name, lines: c.lines, variances: c.variance_lines, note: c.note ?? '' }));
      return { type, from, to, title: 'Audit: stock counts and variances', columns: [T('date', 'Date', 'date'), T('number', 'No.'), T('outlet', 'Location'), T('by', 'Counted by'), T('lines', 'Items counted', 'int'), T('variances', 'With a difference', 'int'), T('note', 'Note')], rows, summary: [{ label: 'Counts', value: String(rows.length) }] };
    }
    case 'service_sales': {
      const rows = db.all<any>(`SELECT s.*, u.full_name AS by_name, g.full_name AS guest_name FROM service_sales s JOIN users u ON u.id=s.sold_by LEFT JOIN guests g ON g.id=s.guest_id WHERE s.sold_date BETWEEN ? AND ? ORDER BY s.sold_at`, from, to)
        .map((s) => ({ date: s.sold_date, time: hm(s.sold_at), service: s.service_name, customer: s.guest_name ?? s.customer_name ?? 'Walk-in', qty: s.quantity, total: s.status === 'void' ? 0 : s.total_kobo, how: s.invoice_id ? 'Charged to bill' : `Paid (${s.method})`, staff: s.by_name, status: s.status === 'void' ? `Cancelled: ${s.void_reason}` : 'OK' }));
      const total = rows.reduce((s, r) => s + r.total, 0);
      return { type, from, to, title: 'Other services sales (gym etc.)', columns: [T('date', 'Date', 'date'), T('time', 'Time'), T('service', 'Service'), T('customer', 'Customer'), T('qty', 'Qty', 'int'), T('total', 'Amount', 'money'), T('how', 'Charged / paid'), T('staff', 'Sold by'), T('status', 'Status')], rows, summary: [{ label: 'Services revenue', value: formatNaira(total) }] };
    }
  }
  throw new Error('Unknown audit report');
}
