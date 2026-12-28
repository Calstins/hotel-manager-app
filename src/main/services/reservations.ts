import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { blockingReservations, roomRate } from './rooms';
import { shortCode } from '../core/ids';
import { diffDays, localDate } from '@shared/dates';

const D = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A discount agreed when the booking is made: a fixed amount (kobo) or a percentage (value in hundredths of a percent, 1000 = 10%). */
export const DiscountSchema = z.object({ kind: z.enum(['amount', 'percent']), value: z.number().int().positive(), reason: z.string().trim().min(3).max(200), override: OverrideSchema }).optional().nullable();
export function discountKobo(kind: string | null | undefined, value: number | null | undefined, total: number): number {
  if (!kind || !value) return 0;
  const k = kind === 'percent' ? Math.round((total * value) / 10000) : value;
  if (kind === 'percent' && value > 10000) throw new AppError('VALIDATION', 'A discount cannot be more than 100%.');
  if (k > total) throw new AppError('VALIDATION', 'The discount is more than the room charge.');
  return k;
}
const CreateSchema = z.object({
  guest_id: z.string().min(1), room_id: z.string().min(1), check_in_date: D, check_out_date: D,
  rate_kobo: z.number().int().min(0).optional(), adults: z.number().int().min(1).max(20).default(1), notes: z.string().max(500).optional().nullable(),
  source: z.enum(['advance', 'walk_in']).default('advance'), status: z.enum(['pending', 'confirmed']).default('confirmed'), discount: DiscountSchema,
});

export function quote(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ room_id: z.string(), check_in_date: D, check_out_date: D, rate_kobo: z.number().int().min(0).optional() }), input);
  const room = ctx.store.db.get('SELECT r.*, c.base_rate_kobo FROM rooms r JOIN room_categories c ON c.id=r.category_id WHERE r.id=?', d.room_id);
  if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
  const nights = diffDays(d.check_in_date, d.check_out_date);
  if (nights < 1) throw new AppError('VALIDATION', 'Check-out must be after check-in.');
  const rate = d.rate_kobo ?? roomRate(room);
  return { nights, rate_kobo: rate, expected_total_kobo: nights * rate };
}

export function assertRoomFree(ctx: Ctx, roomId: string, from: string, to: string, excludeId = '') {
  const room = ctx.store.find('rooms', roomId);
  if (!room || !room.is_active) throw new AppError('NOT_FOUND', 'Room not found.');
  if (room.status === 'maintenance') throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} is under maintenance.`);
  const clash = blockingReservations(ctx.store, roomId, from, to, excludeId);
  if (clash.length) throw new AppError('DOUBLE_BOOKING', `Room ${room.number} is already booked for those dates (${clash[0].guest_name}, ${clash[0].check_in_date} to ${clash[0].check_out_date}).`, { clash });
  // A room that is occupied by this very guest (extending a stay) is not "occupied by someone else".
  const own = excludeId && ctx.store.db.get("SELECT 1 AS x FROM reservations WHERE id=? AND room_id=? AND status='checked_in'", excludeId, roomId);
  if (from <= localDate() && room.status === 'occupied' && !own) throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} is currently occupied.`);
}

export const bookingDiscountText = (kind: any, value: any, reason: any) => `Discount (booking)${kind === 'percent' ? ` ${value / 100}%` : ''}: ${reason ?? ''}`;
const PRICE_LOCKED = 'Prices come from the room rate and cannot be changed here. Use a discount on the bill instead.';

export function createReservation(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'reservations.create');
  const d = parse(CreateSchema, input);
  if (!ctx.store.find('guests', d.guest_id)) throw new AppError('NOT_FOUND', 'Guest not found.');
  if (d.check_in_date < localDate() && d.source !== 'walk_in') throw new AppError('VALIDATION', 'Check-in date cannot be in the past.');
  return ctx.store.db.tx(() => {
    assertRoomFree(ctx, d.room_id, d.check_in_date, d.check_out_date);
    const q = quote(ctx, { ...d, rate_kobo: undefined });
    if (d.rate_kobo != null && d.rate_kobo !== q.rate_kobo) throw new AppError('VALIDATION', PRICE_LOCKED);
    let disc: Record<string, unknown> = {};
    if (d.discount) { const by = authorize(ctx, 'billing.discount', d.discount.override); disc = { discount_kind: d.discount.kind, discount_value: d.discount.value, discount_kobo: discountKobo(d.discount.kind, d.discount.value, q.expected_total_kobo), discount_reason: d.discount.reason, discount_by: by.id };
      audit(ctx, 'reservation.discount', 'reservations', undefined, { kind: d.discount.kind, value: d.discount.value, amount_kobo: disc.discount_kobo, reason: d.discount.reason, authorised_by: by.username }); }
    const row = ctx.store.insert('reservations', {
      ...disc, code: 'R-' + shortCode(6), guest_id: d.guest_id, room_id: d.room_id, check_in_date: d.check_in_date, check_out_date: d.check_out_date,
      nights: q.nights, rate_kobo: q.rate_kobo, expected_total_kobo: q.expected_total_kobo, status: d.status, source: d.source,
      adults: d.adults, notes: d.notes ?? null, created_by: ctx.user.id,
    });
    audit(ctx, 'reservation.create', 'reservations', row.id, { code: row.code, room: d.room_id, from: d.check_in_date, to: d.check_out_date });
    return row;
  });
}

export function updateReservation(ctx: Ctx, id: string, input: unknown) {
  requirePerm(ctx, 'reservations.edit');
  const d = parse(CreateSchema.partial().omit({ source: true }), input);
  return ctx.store.db.tx(() => {
    const cur = ctx.store.find('reservations', id);
    if (!cur) throw new AppError('NOT_FOUND', 'Reservation not found.');
    if (!['pending', 'confirmed', 'checked_in'].includes(cur.status)) throw new AppError('CONFLICT', `A ${cur.status.replace('_', ' ')} reservation cannot be edited.`);
    if (cur.stay_type === 'short_time') throw new AppError('CONFLICT', 'A short-time stay has a fixed time and price and cannot be edited. To give the guest more time, use Extend on the Check-in / Check-out page.');
    const next = { ...cur, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) } as any;
    if (cur.status === 'checked_in' && (next.room_id !== cur.room_id || next.check_in_date !== cur.check_in_date))
      throw new AppError('CONFLICT', 'For a checked-in guest only the check-out date, rate and notes can change.');
    assertRoomFree(ctx, next.room_id, next.check_in_date, next.check_out_date, id);
    const q = quote(ctx, { room_id: next.room_id, check_in_date: next.check_in_date, check_out_date: next.check_out_date, rate_kobo: d.room_id && d.room_id !== cur.room_id ? undefined : cur.rate_kobo });
    if (d.rate_kobo != null && d.rate_kobo !== q.rate_kobo) throw new AppError('VALIDATION', PRICE_LOCKED);
    const patch = { guest_id: next.guest_id, room_id: next.room_id, check_in_date: next.check_in_date, check_out_date: next.check_out_date, nights: q.nights, rate_kobo: q.rate_kobo, expected_total_kobo: q.expected_total_kobo, adults: next.adults, notes: next.notes ?? null, status: cur.status === 'checked_in' ? cur.status : (d.status ?? cur.status) };
    const dk = d.discount === undefined ? cur.discount_kind : d.discount?.kind ?? null; const dv = d.discount === undefined ? cur.discount_value : d.discount?.value ?? null;
    let dBy = cur.discount_by, dReason = cur.discount_reason;
    if (d.discount) { const by = authorize(ctx, 'billing.discount', d.discount.override); dBy = by.id; dReason = d.discount.reason; audit(ctx, 'reservation.discount', 'reservations', id, { kind: d.discount.kind, value: d.discount.value, reason: d.discount.reason, authorised_by: by.username }); }
    const dKobo = discountKobo(dk, dv, q.expected_total_kobo);
    const row = ctx.store.update('reservations', id, { ...patch, discount_kind: dk ?? null, discount_value: dv ?? null, discount_kobo: dKobo || null, discount_reason: dKobo ? dReason ?? null : null, discount_by: dKobo ? dBy ?? null : null });
    // keep the open room line on the invoice in step with the stay
    const inv = ctx.store.db.get("SELECT id FROM invoices WHERE reservation_id=? AND status='open'", id);
    if (inv) {
      const line = ctx.store.db.get("SELECT * FROM invoice_items WHERE invoice_id=? AND kind='room' AND status='active'", inv.id);
      if (line) ctx.store.update('invoice_items', line.id, { quantity: q.nights, unit_kobo: q.rate_kobo, amount_kobo: q.expected_total_kobo, description: `Room accommodation (${q.nights} night${q.nights > 1 ? 's' : ''})` });
      const dl = ctx.store.db.get("SELECT * FROM invoice_items WHERE invoice_id=? AND kind='discount' AND status='active' AND description LIKE 'Discount (booking)%'", inv.id);
      if (dl && dKobo) ctx.store.update('invoice_items', dl.id, { unit_kobo: -dKobo, amount_kobo: -dKobo });
      else if (dl && !dKobo) ctx.store.update('invoice_items', dl.id, { status: 'void' });
      else if (!dl && dKobo) ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'discount', description: bookingDiscountText(dk, dv, dReason), quantity: 1, unit_kobo: -dKobo, amount_kobo: -dKobo, status: 'active', created_by: dBy ?? ctx.user.id });
    }
    audit(ctx, 'reservation.update', 'reservations', id, patch);
    return row;
  });
}

export function cancelReservation(ctx: Ctx, id: string, reason: string, status: 'cancelled' | 'no_show' = 'cancelled') {
  requirePerm(ctx, 'reservations.cancel');
  if (!reason || reason.trim().length < 3) throw new AppError('VALIDATION', 'A reason is required.');
  return ctx.store.db.tx(() => {
    const cur = ctx.store.find('reservations', id);
    if (!cur) throw new AppError('NOT_FOUND', 'Reservation not found.');
    if (!['pending', 'confirmed'].includes(cur.status)) throw new AppError('CONFLICT', 'Only pending or confirmed reservations can be cancelled.');
    const row = ctx.store.update('reservations', id, { status, cancel_reason: reason.trim() });
    audit(ctx, `reservation.${status}`, 'reservations', id, { reason });
    return row;
  });
}

export function listReservations(ctx: Ctx, f: { status?: string; q?: string; from?: string; to?: string; room_id?: string } = {}) {
  requirePerm(ctx, 'reservations.view');
  const rows = ctx.store.db.all(
    `SELECT r.*, g.full_name AS guest_name, g.phone AS guest_phone, rm.number AS room_number, c.name AS category_name,
            (SELECT full_name FROM users WHERE id=r.created_by) AS created_by_name,
            (SELECT u.full_name FROM check_ins ci JOIN users u ON u.id=ci.checked_in_by WHERE ci.reservation_id=r.id ORDER BY ci.created_at DESC LIMIT 1) AS checked_in_by_name
     FROM reservations r JOIN guests g ON g.id=r.guest_id JOIN rooms rm ON rm.id=r.room_id JOIN room_categories c ON c.id=rm.category_id
     ORDER BY r.check_in_date DESC, r.created_at DESC`);
  const q = f.q?.toLowerCase();
  return rows.filter((r) => (!f.status || r.status === f.status) && (!f.room_id || r.room_id === f.room_id)
    && (!f.from || r.check_out_date > f.from) && (!f.to || r.check_in_date <= f.to)
    && (!q || r.guest_name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q) || r.room_number.toLowerCase().includes(q)));
}
export function getReservation(ctx: Ctx, id: string) {
  requirePerm(ctx, 'reservations.view');
  const r = listReservations(ctx).find((x) => x.id === id);
  if (!r) throw new AppError('NOT_FOUND', 'Reservation not found.');
  return r;
}
