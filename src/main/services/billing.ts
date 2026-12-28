import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Store } from '../db/store';
import { requirePerm, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { getSetting } from './settings';
import { shortCode } from '../core/ids';
import { lenText, clock } from '@shared/duration';
import { localDate } from '@shared/dates';
import { bookingDiscountText } from './reservations';
import { MAX_AMOUNT_KOBO, percentOf, formatNaira } from '@shared/money';

const METHODS = ['cash', 'transfer', 'pos', 'other'] as const;

export function totals(store: Store, invoiceId: string) {
  const items = store.db.all("SELECT * FROM invoice_items WHERE invoice_id=? AND status='active'", invoiceId);
  const gross = items.filter((i) => i.kind !== 'discount').reduce((s, i) => s + i.amount_kobo, 0);
  const discount = 0 - items.filter((i) => i.kind === 'discount').reduce((s, i) => s + i.amount_kobo, 0);
  const net = gross - discount;
  const bps = Math.round(parseFloat(getSetting(store, 'tax_rate_percent') || '0') * 100);
  const tax = percentOf(net, bps);
  const total = net + tax;
  const received = store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM payments WHERE invoice_id=? AND status='completed'", invoiceId)!.s;
  const refunded = store.db.get<{ s: number }>("SELECT COALESCE(SUM(amount_kobo),0) s FROM refunds WHERE invoice_id=? AND status='completed'", invoiceId)!.s;
  const paid = received - refunded;
  return { gross_kobo: gross, discount_kobo: discount, tax_kobo: tax, total_kobo: total, paid_kobo: paid, received_kobo: received, refunded_kobo: refunded, balance_kobo: total - paid };
}

export function ensureInvoice(ctx: Ctx, reservationId: string) {
  const existing = ctx.store.db.get('SELECT * FROM invoices WHERE reservation_id=? AND status<>?', reservationId, 'void');
  if (existing) return existing;
  const r = ctx.store.find('reservations', reservationId);
  if (!r) throw new AppError('NOT_FOUND', 'Reservation not found.');
  return ctx.store.db.tx(() => {
    // Never reuse a number already on this device (e.g. invoices that arrived from another PC or browser).
    let number = ''; do { number = `${getSetting(ctx.store, 'invoice_prefix')}-${String(ctx.store.nextCounter('invoice')).padStart(6, '0')}`; } while (ctx.store.db.get('SELECT 1 AS x FROM invoices WHERE number=?', number));
    const inv = ctx.store.insert('invoices', { number, guest_id: r.guest_id, reservation_id: r.id, status: 'open', created_by: ctx.user.id });
    const short = r.stay_type === 'short_time';
    ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'room', description: short ? `Short time: ${r.short_label} (${lenText(r.short_minutes)}, ${clock(r.starts_at)}–${clock(r.ends_at)})` : `Room accommodation (${r.nights} night${r.nights > 1 ? 's' : ''})`, quantity: r.nights, unit_kobo: r.rate_kobo, amount_kobo: r.expected_total_kobo, status: 'active', created_by: ctx.user.id });
    if (r.discount_kobo > 0) ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'discount', description: bookingDiscountText(r.discount_kind, r.discount_value, r.discount_reason), quantity: 1, unit_kobo: -r.discount_kobo, amount_kobo: -r.discount_kobo, status: 'active', created_by: r.discount_by ?? ctx.user.id });
    audit(ctx, 'invoice.create', 'invoices', inv.id, { number: inv.number });
    return inv;
  });
}

export function getInvoice(ctx: Ctx, id: string) {
  requirePerm(ctx, 'billing.view');
  const inv = ctx.store.db.get(
    `SELECT i.*, g.full_name AS guest_name, g.phone AS guest_phone, g.email AS guest_email, g.address AS guest_address,
            r.code AS reservation_code, r.check_in_date, r.check_out_date, r.status AS reservation_status, rm.number AS room_number, rc.name AS room_category,
            r.stay_type, r.short_label, r.short_minutes, r.starts_at, r.ends_at,
            (SELECT full_name FROM users WHERE id=r.created_by) AS reserved_by_name,
            (SELECT u.full_name FROM check_ins ci JOIN users u ON u.id=ci.checked_in_by WHERE ci.reservation_id=r.id ORDER BY ci.created_at DESC LIMIT 1) AS checked_in_by_name,
            (SELECT ci.checked_in_at FROM check_ins ci WHERE ci.reservation_id=r.id ORDER BY ci.created_at DESC LIMIT 1) AS checked_in_at,
            (SELECT u.full_name FROM check_outs co JOIN users u ON u.id=co.checked_out_by WHERE co.reservation_id=r.id ORDER BY co.created_at DESC LIMIT 1) AS checked_out_by_name,
            (SELECT co.checked_out_at FROM check_outs co WHERE co.reservation_id=r.id ORDER BY co.created_at DESC LIMIT 1) AS checked_out_at
     FROM invoices i JOIN guests g ON g.id=i.guest_id LEFT JOIN reservations r ON r.id=i.reservation_id LEFT JOIN rooms rm ON rm.id=r.room_id LEFT JOIN room_categories rc ON rc.id=rm.category_id WHERE i.id=?`, id);
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found.');
  const items = ctx.store.db.all('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY created_at, rowid', id);
  const payments = ctx.store.db.all(
    `SELECT p.*, u.full_name AS received_by_name FROM payments p JOIN users u ON u.id=p.received_by WHERE p.invoice_id=? ORDER BY p.paid_at, p.rowid`, id);
  const refunds = ctx.store.db.all(`SELECT f.*, u.full_name AS refunded_by_name, a.full_name AS approved_by_name FROM refunds f JOIN users u ON u.id=f.refunded_by LEFT JOIN users a ON a.id=f.approved_by WHERE f.invoice_id=? AND f.status='completed' ORDER BY f.refunded_at`, id);
  return { ...inv, items, payments, refunds, ...totals(ctx.store, id) };
}
export function invoiceForReservation(ctx: Ctx, reservationId: string) {
  requirePerm(ctx, 'billing.view');
  return getInvoice(ctx, ensureInvoice(ctx, reservationId).id);
}

export function listInvoices(ctx: Ctx, f: { status?: string; q?: string; outstanding?: boolean } = {}) {
  requirePerm(ctx, 'billing.view');
  const rows = ctx.store.db.all(
    `SELECT i.*, g.full_name AS guest_name, rm.number AS room_number, r.status AS reservation_status
     FROM invoices i JOIN guests g ON g.id=i.guest_id LEFT JOIN reservations r ON r.id=i.reservation_id LEFT JOIN rooms rm ON rm.id=r.room_id
     WHERE i.status<>'void' ORDER BY i.created_at DESC`).map((i) => ({ ...i, ...totals(ctx.store, i.id) }));
  const q = f.q?.toLowerCase();
  return rows.filter((i) => (!f.status || i.status === f.status) && (!f.outstanding || i.balance_kobo > 0)
    && (!q || i.number.toLowerCase().includes(q) || i.guest_name.toLowerCase().includes(q) || (i.room_number ?? '').toLowerCase().includes(q)));
}

export function openInvoice(ctx: Ctx, id: string) {
  const inv = ctx.store.find('invoices', id);
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found.');
  if (inv.status !== 'open') throw new AppError('CONFLICT', 'This invoice is closed.');
  return inv;
}

const Kobo = z.number().int().positive().max(MAX_AMOUNT_KOBO);
export function addCharge(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'billing.invoice');
  const d = parse(z.object({ invoice_id: z.string(), description: z.string().trim().min(2).max(160), quantity: z.number().int().min(1).max(1000).default(1), unit_kobo: Kobo }), input);
  return ctx.store.db.tx(() => {
    openInvoice(ctx, d.invoice_id);
    const amount = d.quantity * d.unit_kobo;
    if (amount > MAX_AMOUNT_KOBO) throw new AppError('VALIDATION', 'Amount too large.');
    const it = ctx.store.insert('invoice_items', { invoice_id: d.invoice_id, kind: 'charge', description: d.description, quantity: d.quantity, unit_kobo: d.unit_kobo, amount_kobo: amount, status: 'active', created_by: ctx.user.id });
    audit(ctx, 'invoice.charge', 'invoices', d.invoice_id, { description: d.description, amount });
    return it;
  });
}

export function applyDiscount(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ invoice_id: z.string(), amount_kobo: Kobo, reason: z.string().trim().min(3).max(200), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.discount', d.override);
  return ctx.store.db.tx(() => {
    openInvoice(ctx, d.invoice_id);
    const t = totals(ctx.store, d.invoice_id);
    if (d.amount_kobo > t.gross_kobo - t.discount_kobo) throw new AppError('VALIDATION', 'Discount exceeds the invoice amount.');
    const it = ctx.store.insert('invoice_items', { invoice_id: d.invoice_id, kind: 'discount', description: `Discount: ${d.reason}`, quantity: 1, unit_kobo: -d.amount_kobo, amount_kobo: -d.amount_kobo, status: 'active', created_by: by.id });
    audit(ctx, 'invoice.discount', 'invoices', d.invoice_id, { amount: d.amount_kobo, reason: d.reason, authorised_by: by.username });
    return it;
  });
}

export function voidItem(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ item_id: z.string(), reason: z.string().trim().min(3).max(200), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.reverse', d.override);
  return ctx.store.db.tx(() => {
    const it = ctx.store.find('invoice_items', d.item_id);
    if (!it || it.status !== 'active') throw new AppError('NOT_FOUND', 'Item not found.');
    if (it.kind === 'room') throw new AppError('CONFLICT', 'Room charges change by editing or cancelling the reservation.');
    openInvoice(ctx, it.invoice_id);
    ctx.store.update('invoice_items', it.id, { status: 'void', void_reason: d.reason });
    audit(ctx, 'invoice.item_void', 'invoices', it.invoice_id, { item: it.description, amount: it.amount_kobo, reason: d.reason, authorised_by: by.username });
    return { ok: true };
  });
}

const PaySchema = z.object({
  invoice_id: z.string(), method: z.enum(METHODS), amount_kobo: Kobo, idempotency_key: z.string().min(8).max(80), note: z.string().max(200).optional().nullable(),
});
export function recordPayment(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'billing.record_payment');
  const d = parse(PaySchema, input);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM payments WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return { ...dup, duplicate: true };
    const inv = ctx.store.find('invoices', d.invoice_id);
    if (!inv || inv.status === 'void') throw new AppError('NOT_FOUND', 'Invoice not found.');
    const t = totals(ctx.store, inv.id);
    if (d.amount_kobo > t.balance_kobo) throw new AppError('OVERPAYMENT', `Amount exceeds the outstanding balance of ${formatNaira(t.balance_kobo)}.`);
    const now = new Date();
    const p = ctx.store.insert('payments', {
      reference: `PAY-${localDate(now).replace(/-/g, '')}-${shortCode(5)}`, idempotency_key: d.idempotency_key, invoice_id: inv.id, order_id: null, guest_id: inv.guest_id,
      method: d.method, amount_kobo: d.amount_kobo, status: 'completed', paid_at: now.toISOString(), paid_date: localDate(now), received_by: ctx.user.id, note: d.note ?? null,
    });
    closeIfSettled(ctx, inv.id);
    audit(ctx, 'payment.record', 'payments', p.id, { reference: p.reference, amount: d.amount_kobo, method: d.method, invoice: inv.number });
    return { ...p, duplicate: false };
  });
}

/** An invoice closes once the guest has checked out and nothing is owed. */
export function closeIfSettled(ctx: Ctx, invoiceId: string) {
  const inv = ctx.store.find('invoices', invoiceId);
  if (!inv || inv.status !== 'open' || !inv.reservation_id) return;
  const res = ctx.store.find('reservations', inv.reservation_id);
  if (res?.status === 'checked_out' && totals(ctx.store, invoiceId).balance_kobo <= 0)
    ctx.store.update('invoices', invoiceId, { status: 'closed', closed_at: new Date().toISOString() });
}

/** Money handed back to a guest. Needs an owner or manager (their password if you are not one), a reason, and never more than is left to give back. */
export function refundGuest(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'billing.record_payment');
  const d = parse(z.object({ invoice_id: z.string(), amount_kobo: z.number().int().positive().max(MAX_AMOUNT_KOBO), method: z.enum(METHODS), reason: z.string().trim().min(3).max(200), idempotency_key: z.string().min(8), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.refund', d.override);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM refunds WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return { ...dup, duplicate: true };
    const inv = ctx.store.find('invoices', d.invoice_id);
    if (!inv || inv.status === 'void') throw new AppError('NOT_FOUND', 'Invoice not found.');
    const t = totals(ctx.store, inv.id);
    const owed = Math.max(0, t.paid_kobo - t.total_kobo);
    const open = ctx.store.find('reservations', inv.reservation_id ?? '')?.status;
    const limit = open === 'cancelled' || open === 'no_show' ? t.paid_kobo : owed;
    if (d.amount_kobo > limit) throw new AppError('VALIDATION', limit > 0 ? `The most that can be refunded is ${formatNaira(limit)}.` : 'The guest has not paid more than the bill, so there is nothing to refund. To undo a payment that was recorded by mistake, reverse the payment instead.');
    const now = new Date();
    const row = ctx.store.insert('refunds', { reference: `REF-${localDate(now).replace(/-/g, '')}-${shortCode(5)}`, idempotency_key: d.idempotency_key, invoice_id: inv.id, order_id: null, guest_id: inv.guest_id, method: d.method, amount_kobo: d.amount_kobo, reason: d.reason, refunded_at: now.toISOString(), refunded_date: localDate(now), refunded_by: ctx.user.id, approved_by: by.id, status: 'completed' });
    closeIfSettled(ctx, inv.id);
    audit(ctx, 'refund.record', 'refunds', row.id, { reference: row.reference, amount: d.amount_kobo, method: d.method, invoice: inv.number, reason: d.reason, authorised_by: by.username });
    return { ...row, duplicate: false };
  });
}

export function reversePayment(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ payment_id: z.string(), reason: z.string().trim().min(3).max(200), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.reverse', d.override);
  return ctx.store.db.tx(() => {
    const p = ctx.store.find('payments', d.payment_id);
    if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
    if (p.status === 'reversed') throw new AppError('CONFLICT', 'This payment was already reversed.');
    const row = ctx.store.update('payments', p.id, { status: 'reversed', reversal_reason: d.reason, reversed_by: by.id, reversed_at: new Date().toISOString() });
    if (p.invoice_id) {
      const inv = ctx.store.find('invoices', p.invoice_id);
      if (inv?.status === 'closed') ctx.store.update('invoices', inv.id, { status: 'open', closed_at: null });
    }
    audit(ctx, 'payment.reverse', 'payments', p.id, { reference: p.reference, amount: p.amount_kobo, reason: d.reason, authorised_by: by.username });
    return row;
  });
}

export function listPayments(ctx: Ctx, f: { from?: string; to?: string; method?: string; status?: string; q?: string } = {}) {
  requirePerm(ctx, 'billing.view');
  const own = !ctx.perms.has('reports.view') && ctx.user.role === 'cashier';
  const rows = ctx.store.db.all(
    `SELECT p.*, u.full_name AS received_by_name, g.full_name AS guest_name, i.number AS invoice_number, o.number AS order_number
     FROM payments p JOIN users u ON u.id=p.received_by LEFT JOIN guests g ON g.id=p.guest_id LEFT JOIN invoices i ON i.id=p.invoice_id LEFT JOIN orders o ON o.id=p.order_id
     ORDER BY p.paid_at DESC`);
  const q = f.q?.toLowerCase();
  return rows.filter((p) => (!own || p.received_by === ctx.user.id) && (!f.from || p.paid_date >= f.from) && (!f.to || p.paid_date <= f.to)
    && (!f.method || p.method === f.method) && (!f.status || p.status === f.status)
    && (!q || p.reference.toLowerCase().includes(q) || (p.guest_name ?? '').toLowerCase().includes(q) || (p.invoice_number ?? '').toLowerCase().includes(q)));
}
