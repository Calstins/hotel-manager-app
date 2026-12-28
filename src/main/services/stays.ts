import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { createReservation, DiscountSchema } from './reservations';
import { createGuest } from './guests';
import { ensureInvoice, getInvoice, recordPayment, totals, closeIfSettled } from './billing';
import { setRoomStatus } from './rooms';
import { addDays, diffDays, localDate } from '@shared/dates';
import { formatNaira, percentOf } from '@shared/money';
import { getSetting } from './settings';
import { overtime, GRACE_MINUTES } from './shorttime';
import { clock } from '@shared/duration';

const Deposit = z.object({ method: z.enum(['cash', 'transfer', 'pos', 'other']), amount_kobo: z.number().int().positive(), idempotency_key: z.string().min(8) }).optional();

export function checkIn(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stays.checkin');
  const d = parse(z.object({ reservation_id: z.string(), notes: z.string().max(300).optional().nullable(), deposit: Deposit }), input);
  return ctx.store.db.tx(() => {
    const res = ctx.store.find('reservations', d.reservation_id);
    if (!res) throw new AppError('NOT_FOUND', 'Reservation not found.');
    if (!['pending', 'confirmed'].includes(res.status)) throw new AppError('CONFLICT', `Reservation is ${res.status.replace('_', ' ')} and cannot be checked in.`);
    const today = localDate();
    if (res.check_in_date > today) throw new AppError('TOO_EARLY', `Arrival is on ${res.check_in_date}. Edit the reservation dates to check in early.`);
    const room = ctx.store.find('rooms', res.room_id)!;
    if (room.status === 'occupied') throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} is currently occupied.`);
    if (room.status === 'maintenance') throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} is under maintenance.`);
    if (room.status === 'dirty') throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} needs cleaning before a guest can check in.`);
    const other = ctx.store.db.get("SELECT 1 x FROM reservations WHERE room_id=? AND status='checked_in' AND id<>?", room.id, res.id);
    if (other) throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} still has a guest checked in.`);
    const ci = ctx.store.insert('check_ins', { reservation_id: res.id, room_id: room.id, guest_id: res.guest_id, checked_in_at: new Date().toISOString(), checkin_date: today, checked_in_by: ctx.user.id, notes: d.notes ?? null });
    ctx.store.update('reservations', res.id, { status: 'checked_in' });
    setRoomStatus(ctx, room.id, 'occupied', 'Guest checked in');
    const inv = ensureInvoice(ctx, res.id);
    if (d.deposit) recordPayment(ctx, { invoice_id: inv.id, ...d.deposit, note: 'Payment at check-in' });
    audit(ctx, 'checkin', 'reservations', res.id, { room: room.number });
    return { check_in: ci, invoice: getInvoice(ctx, inv.id) };
  });
}

export function walkIn(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'reservations.create'); requirePerm(ctx, 'stays.checkin');
  const d = parse(z.object({
    guest_id: z.string().optional(), guest: z.object({ full_name: z.string(), phone: z.string().optional().nullable(), email: z.string().optional().nullable(), address: z.string().optional().nullable(), id_type: z.string().optional().nullable(), id_number: z.string().optional().nullable(), nationality: z.string().optional().nullable() }).optional(),
    room_id: z.string(), nights: z.number().int().min(1).max(365), rate_kobo: z.number().int().min(0).optional(), adults: z.number().int().min(1).default(1), notes: z.string().optional().nullable(), deposit: Deposit, discount: DiscountSchema,
  }), input);
  if (!d.guest_id && !d.guest) throw new AppError('VALIDATION', 'Select or enter a guest.');
  return ctx.store.db.tx(() => {
    const guestId = d.guest_id ?? createGuest(ctx, d.guest).id;
    const today = localDate();
    const res = createReservation(ctx, { guest_id: guestId, room_id: d.room_id, check_in_date: today, check_out_date: addDays(today, d.nights), rate_kobo: d.rate_kobo, adults: d.adults, notes: d.notes, source: 'walk_in', status: 'confirmed', discount: d.discount });
    return { reservation: res, ...checkIn(ctx, { reservation_id: res.id, deposit: d.deposit }) };
  });
}

function stayState(ctx: Ctx, reservationId: string) {
  const res = ctx.store.db.get(
    `SELECT r.*, g.full_name AS guest_name, rm.number AS room_number FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id WHERE r.id=?`, reservationId);
  if (!res) throw new AppError('NOT_FOUND', 'Reservation not found.');
  if (res.status !== 'checked_in') throw new AppError('CONFLICT', 'This guest is not currently checked in.');
  const today = localDate();
  const overstay = Math.max(0, diffDays(res.check_out_date, today));
  return { res, overstay, today };
}

export function checkoutPreview(ctx: Ctx, reservationId: string) {
  requirePerm(ctx, 'stays.checkout');
  const { res, overstay } = stayState(ctx, reservationId);
  const inv = getInvoice(ctx, ensureInvoice(ctx, reservationId).id);
  const short = res.stay_type === 'short_time';
  const ot = overtime(res); const overstayKobo = short ? 0 : overstay * res.rate_kobo;
  const extraTax = percentOf(overstayKobo + ot.kobo, Math.round(parseFloat(getSetting(ctx.store, 'tax_rate_percent') || '0') * 100));
  const balance = inv.balance_kobo + overstayKobo + ot.kobo + extraTax;
  return { reservation: res, invoice: inv, overstay_nights: short ? 0 : overstay, overstay_kobo: overstayKobo, overtime_minutes: ot.minutes, overtime_hours: ot.hours, overtime_kobo: ot.kobo, balance_kobo: balance };
}

export function checkOut(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stays.checkout');
  const d = parse(z.object({
    reservation_id: z.string(), payment: Deposit, notes: z.string().optional(),
    exception: z.object({ reason: z.string().trim().min(3).max(200), override: OverrideSchema }).optional(),
  }), input);
  return ctx.store.db.tx(() => {
    const { res, overstay: overstayNights, today } = stayState(ctx, d.reservation_id);
    const inv = ensureInvoice(ctx, res.id);
    const short = res.stay_type === 'short_time'; const overstay = short ? 0 : overstayNights;
    const ot = overtime(res);
    if (ot.kobo > 0) ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'charge', description: `Short time overtime: ${ot.hours} extra hour${ot.hours > 1 ? 's' : ''} (${ot.minutes} min past ${clock(res.ends_at)})`, quantity: ot.hours, unit_kobo: res.short_extra_kobo, amount_kobo: ot.hours * res.short_extra_kobo, status: 'active', created_by: ctx.user.id });
    if (short && ot.minutes > GRACE_MINUTES) audit(ctx, 'shorttime.overtime', 'reservations', res.id, { minutes: ot.minutes, charged_kobo: ot.kobo });
    if (overstay > 0) {
      ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'charge', description: `Late departure: ${overstay} extra night${overstay > 1 ? 's' : ''}`, quantity: overstay, unit_kobo: res.rate_kobo, amount_kobo: overstay * res.rate_kobo, status: 'active', created_by: ctx.user.id });
      ctx.store.update('reservations', res.id, { check_out_date: today, nights: res.nights + overstay, expected_total_kobo: res.expected_total_kobo + overstay * res.rate_kobo });
    }
    if (d.payment) recordPayment(ctx, { invoice_id: inv.id, ...d.payment, note: 'Payment at check-out' });
    const t = totals(ctx.store, inv.id);
    let exceptionBy: string | null = null, exceptionReason: string | null = null;
    if (t.balance_kobo > 0) {
      if (!d.exception) throw new AppError('BALANCE_DUE', `Outstanding balance of ${formatNaira(t.balance_kobo)} must be paid, or the owner must authorise an exception.`, { balance_kobo: t.balance_kobo });
      const by = authorize(ctx, 'stays.balance_exception', d.exception.override);
      exceptionBy = by.id; exceptionReason = d.exception.reason;
      audit(ctx, 'checkout.balance_exception', 'reservations', res.id, { balance: t.balance_kobo, reason: d.exception.reason, authorised_by: by.username });
    }
    const ci = ctx.store.db.get('SELECT id FROM check_ins WHERE reservation_id=? ORDER BY created_at DESC', res.id);
    const co = ctx.store.insert('check_outs', { reservation_id: res.id, check_in_id: ci?.id ?? null, checked_out_at: new Date().toISOString(), checkout_date: today, checked_out_by: ctx.user.id, balance_kobo: Math.max(0, t.balance_kobo), exception_by: exceptionBy, exception_reason: exceptionReason });
    ctx.store.update('reservations', res.id, { status: 'checked_out' });
    setRoomStatus(ctx, res.room_id, 'dirty', 'Guest checked out');
    closeIfSettled(ctx, inv.id);
    audit(ctx, 'checkout', 'reservations', res.id, { room: res.room_number, balance: t.balance_kobo });
    return { check_out: co, invoice: getInvoice(ctx, inv.id) };
  });
}

export function currentStays(ctx: Ctx) {
  requirePerm(ctx, 'billing.view');
  return ctx.store.db.all(
    `SELECT r.*, g.full_name AS guest_name, g.phone AS guest_phone, rm.number AS room_number,
            (SELECT full_name FROM users WHERE id=r.created_by) AS created_by_name,
            (SELECT u.full_name FROM check_ins ci JOIN users u ON u.id=ci.checked_in_by WHERE ci.reservation_id=r.id ORDER BY ci.created_at DESC LIMIT 1) AS checked_in_by_name
     FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id WHERE r.status='checked_in' ORDER BY rm.number`)
    .map((r) => {
      const inv = ctx.store.db.get("SELECT id FROM invoices WHERE reservation_id=? AND status<>'void'", r.id);
      return { ...r, ...(inv ? totals(ctx.store, inv.id) : { total_kobo: r.expected_total_kobo - (r.discount_kobo ?? 0), paid_kobo: 0, balance_kobo: r.expected_total_kobo - (r.discount_kobo ?? 0) }), invoice_id: inv?.id ?? null, overstay: r.stay_type === 'short_time' ? 0 : Math.max(0, diffDays(r.check_out_date, localDate())), ...(r.stay_type === 'short_time' ? { overtime_minutes: overtime(r).minutes, minutes_left: Math.ceil((new Date(r.ends_at).getTime() - Date.now()) / 60000) } : {}) };
    });
}
export function arrivalsAndDepartures(ctx: Ctx) {
  requirePerm(ctx, 'reservations.view');
  const today = localDate();
  const base = `SELECT r.*, g.full_name AS guest_name, rm.number AS room_number FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id`;
  return {
    arrivals: ctx.store.db.all(`${base} WHERE r.status IN ('pending','confirmed') AND r.check_in_date<=? ORDER BY r.check_in_date`, today),
    departures: ctx.store.db.all(`${base} WHERE r.status='checked_in' AND r.check_out_date<=? ORDER BY rm.number`, today),
  };
}
