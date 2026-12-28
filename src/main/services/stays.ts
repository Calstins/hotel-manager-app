import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { createReservation, updateReservation, DiscountSchema, discountKobo } from './reservations';
import { createGuest } from './guests';
import { ensureInvoice, getInvoice, recordPayment, totals, closeIfSettled } from './billing';
import { setRoomStatus } from './rooms';
import { addDays, diffDays, localDate } from '@shared/dates';
import { formatNaira, percentOf } from '@shared/money';
import { getSetting } from './settings';
import { overtime, GRACE_MINUTES, MAX_MINUTES } from './shorttime';
import { clock, lenText } from '@shared/duration';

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

/**
 * Extending a stay the guest is already in: more nights for a normal stay, more hours for a short-time stay.
 * The price is never typed in: nights use the guest's agreed rate, hours use the package's price for an extra hour.
 */
const ExtendInput = z.object({ reservation_id: z.string(), nights: z.number().int().min(1).max(60).optional(), hours: z.number().int().min(1).max(11).optional(), payment: Deposit });
const MAX_EXTRA_NIGHTS = 60;

function extensionPlan(ctx: Ctx, reservationId: string, nights?: number, hours?: number) {
  const { res } = stayState(ctx, reservationId);
  const short = res.stay_type === 'short_time';
  if (short) {
    if (nights != null || hours == null) throw new AppError('VALIDATION', 'For a short-time stay choose the number of extra hours.');
    const hourly = res.short_extra_kobo ?? 0, newMinutes = res.short_minutes + hours * 60;
    if (newMinutes > MAX_MINUTES) throw new AppError('VALIDATION', `A short-time stay can be at most 12 hours in total. This guest can have ${Math.max(0, Math.floor((MAX_MINUTES - res.short_minutes) / 60))} more hour(s).`);
    if (!(hourly > 0)) throw new AppError('VALIDATION', 'This package has no price for extra hours. Ask the owner or a manager to set one, or check the guest out and in again.');
    const added = hours * hourly, endsAt = new Date(new Date(res.ends_at).getTime() + hours * 3600000).toISOString();
    const oldTotal = res.expected_total_kobo - (res.discount_kobo ?? 0);
    return { kind: 'hours' as const, res, hours, hourly_kobo: hourly, added_kobo: added, new_total_kobo: oldTotal + added, new_minutes: newMinutes, new_ends_at: endsAt, max_hours: Math.max(0, Math.floor((MAX_MINUTES - res.short_minutes) / 60)) };
  }
  if (hours != null || nights == null) throw new AppError('VALIDATION', 'For a normal stay choose the number of extra nights.');
  const next = ctx.store.db.get<any>(`SELECT r.check_in_date AS d, g.full_name AS guest FROM reservations r JOIN guests g ON g.id=r.guest_id
    WHERE r.room_id=? AND r.id<>? AND r.status IN ('pending','confirmed') AND r.check_out_date>? ORDER BY r.check_in_date LIMIT 1`, res.room_id, res.id, res.check_out_date);
  const maxNights = next ? Math.max(0, Math.min(MAX_EXTRA_NIGHTS, diffDays(res.check_out_date, next.d))) : MAX_EXTRA_NIGHTS;
  if (nights > maxNights) throw new AppError('DOUBLE_BOOKING', next ? `Room ${res.room_number} is booked from ${next.d} (${next.guest}). It can be extended by ${maxNights} night${maxNights === 1 ? '' : 's'} at most.` : `A stay can be extended by ${MAX_EXTRA_NIGHTS} nights at most at a time.`, { max_nights: maxNights });
  const newOut = addDays(res.check_out_date, nights), newNights = res.nights + nights, gross = res.rate_kobo * newNights;
  const newTotal = gross - discountKobo(res.discount_kind, res.discount_value, gross), oldTotal = res.expected_total_kobo - (res.discount_kobo ?? 0);
  return { kind: 'nights' as const, res, nights, new_check_out: newOut, new_nights: newNights, rate_kobo: res.rate_kobo, added_kobo: newTotal - oldTotal, new_total_kobo: newTotal, max_nights: maxNights, next_booking: next ?? null };
}

/** What an extension would do, without doing it. Never throws for "too long": it reports how long the guest can stay. */
export function extendPreview(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stays.extend');
  const d = parse(ExtendInput.omit({ payment: true }), input);
  const { res } = stayState(ctx, d.reservation_id); const short = res.stay_type === 'short_time';
  const inv = ensureInvoice(ctx, res.id), t = totals(ctx.store, inv.id);
  const base: any = { short_time: short, guest_name: res.guest_name, room_number: res.room_number, current_total_kobo: t.total_kobo, paid_kobo: t.paid_kobo };
  if (short) {
    const maxHours = Math.max(0, Math.floor((MAX_MINUTES - res.short_minutes) / 60)); const hourly = res.short_extra_kobo ?? 0;
    Object.assign(base, { ends_at: res.ends_at, minutes: res.short_minutes, hourly_kobo: hourly, max_hours: maxHours });
    if (d.hours != null && hourly > 0 && d.hours <= maxHours) { const p = extensionPlan(ctx, d.reservation_id, undefined, d.hours); Object.assign(base, { added_kobo: p.added_kobo, new_total_kobo: p.new_total_kobo, new_minutes: p.new_minutes, new_ends_at: p.new_ends_at, balance_after_kobo: p.new_total_kobo - t.paid_kobo }); }
    return base;
  }
  const next = ctx.store.db.get<any>(`SELECT r.check_in_date AS d, g.full_name AS guest FROM reservations r JOIN guests g ON g.id=r.guest_id WHERE r.room_id=? AND r.id<>? AND r.status IN ('pending','confirmed') AND r.check_out_date>? ORDER BY r.check_in_date LIMIT 1`, res.room_id, res.id, res.check_out_date);
  const maxNights = next ? Math.max(0, Math.min(MAX_EXTRA_NIGHTS, diffDays(res.check_out_date, next.d))) : MAX_EXTRA_NIGHTS;
  Object.assign(base, { check_out_date: res.check_out_date, nights_now: res.nights, rate_kobo: res.rate_kobo, max_nights: maxNights, next_booking: next ?? null });
  if (d.nights != null && d.nights <= maxNights) { const p = extensionPlan(ctx, d.reservation_id, d.nights); Object.assign(base, { added_kobo: p.added_kobo, new_total_kobo: p.new_total_kobo, new_check_out: p.new_check_out, new_nights: p.new_nights, balance_after_kobo: p.new_total_kobo - t.paid_kobo }); }
  return base;
}

export function extendStay(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stays.extend');
  const d = parse(ExtendInput, input);
  if ((d.nights == null) === (d.hours == null)) throw new AppError('VALIDATION', 'Choose the number of extra nights, or of extra hours, to add.');
  return ctx.store.db.tx(() => {
    const plan = extensionPlan(ctx, d.reservation_id, d.nights, d.hours);
    const res = plan.res; const inv = ensureInvoice(ctx, res.id);
    if (plan.kind === 'nights') {
      // The existing, tested edit path keeps the invoice room line, the discount and the bill in step with the stay.
      updateReservation({ ...ctx, perms: new Set([...ctx.perms, 'reservations.edit']) } as Ctx, res.id, { check_out_date: plan.new_check_out });
    } else {
      ctx.store.update('reservations', res.id, { short_minutes: plan.new_minutes, ends_at: plan.new_ends_at, expected_total_kobo: res.expected_total_kobo + plan.added_kobo });
      ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'charge', description: `Short time extension: ${plan.hours} extra hour${plan.hours > 1 ? 's' : ''}, now until ${clock(plan.new_ends_at)} (${lenText(plan.new_minutes)} in all)`, quantity: plan.hours, unit_kobo: plan.hourly_kobo, amount_kobo: plan.added_kobo, status: 'active', created_by: ctx.user.id });
    }
    if (d.payment) recordPayment(ctx, { invoice_id: inv.id, ...d.payment, note: 'Payment when the stay was extended' });
    audit(ctx, 'stay.extend', 'reservations', res.id, plan.kind === 'nights'
      ? { room: res.room_number, nights: plan.nights, from: res.check_out_date, to: plan.new_check_out, added_kobo: plan.added_kobo }
      : { room: res.room_number, hours: plan.hours, until: plan.new_ends_at, added_kobo: plan.added_kobo });
    return { reservation: ctx.store.find('reservations', res.id), invoice: getInvoice(ctx, inv.id), added_kobo: plan.added_kobo };
  });
}
