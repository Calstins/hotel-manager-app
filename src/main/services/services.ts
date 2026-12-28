import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { shortCode } from '../core/ids';
import { localDate } from '@shared/dates';
import { MAX_AMOUNT_KOBO } from '@shared/money';
import { openInvoice, ensureInvoice } from './billing';

/**
 * Other services the owner sells besides rooms, food and drink (gym, laundry, spa, hall hire…).
 * The OWNER creates a service and fixes its price; staff can only sell at that price. A sale is either charged to a
 * guest's open bill (so it is paid at check-out like every other charge) or paid at the counter by a walk-in customer.
 * Both count in revenue, the dashboard, the daily report and the audit desk.
 */
export function listServices(ctx: Ctx, f: { include_inactive?: boolean } = {}) {
  requireAny(ctx, ['services.sell', 'services.manage', 'audit.review', 'reports.view']);
  const all = f.include_inactive && ctx.perms.has('services.manage');
  return ctx.store.db.all(`SELECT * FROM hotel_services ${all ? '' : 'WHERE is_active=1'} ORDER BY category COLLATE NOCASE, name COLLATE NOCASE`);
}
export function saveService(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'services.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(80), category: z.string().trim().max(60).optional().nullable(), unit_label: z.string().trim().max(30).optional().nullable(), price_kobo: z.number().int().min(1).max(MAX_AMOUNT_KOBO), description: z.string().trim().max(200).optional().nullable(), is_active: z.boolean().default(true) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM hotel_services WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A service with that name exists.');
  const body = { name: d.name, category: d.category || null, unit_label: d.unit_label || null, price_kobo: d.price_kobo, description: d.description || null, is_active: d.is_active ? 1 : 0 };
  const before = d.id ? ctx.store.find('hotel_services', d.id) : null;
  if (d.id && !before) throw new AppError('NOT_FOUND', 'Service not found.');
  const row = d.id ? ctx.store.update('hotel_services', d.id, body) : ctx.store.insert('hotel_services', body);
  audit(ctx, d.id ? 'service.update' : 'service.create', 'hotel_services', row.id, { before, after: body });
  return row;
}

export function sellService(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'services.sell');
  const d = parse(z.object({ service_id: z.string(), quantity: z.number().int().min(1).max(1000).default(1), guest_id: z.string().optional().nullable(), customer_name: z.string().trim().max(80).optional().nullable(),
    invoice_id: z.string().optional().nullable(), method: z.enum(['cash', 'transfer', 'pos', 'other']).optional().nullable(), idempotency_key: z.string().min(8).max(80) }), input);
  const svc = ctx.store.find('hotel_services', d.service_id);
  if (!svc || !svc.is_active) throw new AppError('NOT_FOUND', 'That service is not available.');
  if (!d.invoice_id && !d.method) throw new AppError('VALIDATION', 'Choose to charge a guest bill, or take payment now.');
  if (d.invoice_id && d.method) throw new AppError('VALIDATION', 'Either charge a guest bill or take payment now, not both.');
  const total = svc.price_kobo * d.quantity;
  if (total > MAX_AMOUNT_KOBO) throw new AppError('VALIDATION', 'Amount too large.');
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get<any>('SELECT * FROM service_sales WHERE number=?', `SV-${d.idempotency_key.slice(0, 40)}`);
    if (dup) return dup;
    const now = new Date(); const day = localDate(now);
    let inv: any = null; let guestId = d.guest_id ?? null;
    if (d.invoice_id) { inv = openInvoice(ctx, d.invoice_id); guestId = inv.guest_id ?? guestId; }
    const sale = ctx.store.insert('service_sales', { number: `SV-${d.idempotency_key.slice(0, 40)}`, service_id: svc.id, service_name: svc.name, guest_id: guestId, customer_name: d.customer_name || null, quantity: d.quantity, unit_kobo: svc.price_kobo, total_kobo: total,
      invoice_id: inv?.id ?? null, invoice_item_id: null, method: d.method ?? null, status: 'active', sold_by: ctx.user.id, sold_at: now.toISOString(), sold_date: day });
    if (inv) {
      const it = ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'charge', description: `${svc.name}${svc.unit_label ? ` (${svc.unit_label})` : ''}`, quantity: d.quantity, unit_kobo: svc.price_kobo, amount_kobo: total, status: 'active', service_id: svc.id, created_by: ctx.user.id });
      ctx.store.update('service_sales', sale.id, { invoice_item_id: it.id });
    } else {
      ctx.store.insert('payments', { reference: `SVC-${day.replace(/-/g, '')}-${shortCode(5)}`, idempotency_key: `svc:${d.idempotency_key}`, invoice_id: null, order_id: null, guest_id: guestId, method: d.method, amount_kobo: total, status: 'completed', paid_at: now.toISOString(), paid_date: day, received_by: ctx.user.id, note: `${svc.name} × ${d.quantity}`, service_sale_id: sale.id });
    }
    audit(ctx, 'service.sale', 'service_sales', sale.id, { service: svc.name, qty: d.quantity, total, to: inv ? `invoice ${inv.number}` : `counter (${d.method})`, customer: d.customer_name ?? null });
    return ctx.store.find('service_sales', sale.id);
  });
}

export function voidServiceSale(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(160), override: OverrideSchema }), input);
  const by = authorize(ctx, 'billing.reverse', d.override);
  return ctx.store.db.tx(() => {
    const s = ctx.store.find('service_sales', d.id);
    if (!s) throw new AppError('NOT_FOUND', 'Sale not found.');
    if (s.status === 'void') throw new AppError('CONFLICT', 'Already cancelled.');
    if (s.invoice_item_id) {
      const inv = ctx.store.find('invoices', s.invoice_id);
      if (inv && inv.status !== 'open') throw new AppError('CONFLICT', 'The guest bill is already closed.');
      ctx.store.update('invoice_items', s.invoice_item_id, { status: 'void', void_reason: d.reason });
    }
    for (const p of ctx.store.db.all<any>("SELECT id FROM payments WHERE service_sale_id=? AND status='completed'", s.id)) ctx.store.update('payments', p.id, { status: 'reversed', reversal_reason: d.reason, reversed_by: by.id, reversed_at: new Date().toISOString() });
    ctx.store.update('service_sales', s.id, { status: 'void', void_reason: d.reason });
    audit(ctx, 'service.sale_void', 'service_sales', s.id, { service: s.service_name, total: s.total_kobo, reason: d.reason, authorised_by: by.username });
    return ctx.store.find('service_sales', s.id);
  });
}

export function listServiceSales(ctx: Ctx, f: { from?: string; to?: string } = {}) {
  requireAny(ctx, ['services.sell', 'services.manage', 'audit.review', 'reports.view']);
  const from = f.from ?? localDate(); const to = f.to ?? from;
  const own = !ctx.perms.has('services.manage') && !ctx.perms.has('audit.review') && !ctx.perms.has('reports.view');
  return ctx.store.db.all(`SELECT s.*, u.full_name AS sold_by_name, g.full_name AS guest_name, i.number AS invoice_number FROM service_sales s JOIN users u ON u.id=s.sold_by LEFT JOIN guests g ON g.id=s.guest_id LEFT JOIN invoices i ON i.id=s.invoice_id
    WHERE s.sold_date BETWEEN ? AND ? ${own ? 'AND s.sold_by=?' : ''} ORDER BY s.sold_at DESC`, from, to, ...(own ? [ctx.user.id] : []));
}
/** Revenue per service for a date range (voided sales excluded). */
export function serviceRevenue(ctx: Ctx, from: string, to: string) {
  return ctx.store.db.all("SELECT service_name AS name, COUNT(*) AS sales, SUM(quantity) AS units, SUM(total_kobo) AS total_kobo FROM service_sales WHERE status='active' AND sold_date BETWEEN ? AND ? GROUP BY service_id ORDER BY total_kobo DESC", from, to);
}
/** In-house guests (with their open bill) that a service can be charged to. */
export function inhouseGuests(ctx: Ctx) {
  requirePerm(ctx, 'services.sell');
  return ctx.store.db.all<any>(`SELECT r.id AS reservation_id, g.full_name AS guest_name, rm.number AS room_number FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id WHERE r.status='checked_in' ORDER BY rm.number`)
    .map((r) => ({ ...r, invoice_id: ensureInvoice(ctx, r.reservation_id).id }));
}
