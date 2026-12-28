import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { createGuest } from './guests';
import { checkIn } from './stays';
import { blockingReservations } from './rooms';
import { shortCode } from '../core/ids';
import { addDays, localDate } from '@shared/dates';
import { MAX_AMOUNT_KOBO } from '@shared/money';
import { lenText, clock } from '@shared/duration';

/** Minutes past the end time that are forgiven before extra hours start to be charged. */
export const GRACE_MINUTES = 10;
export const MIN_MINUTES = 60, MAX_MINUTES = 720;

export { lenText, clock };

const Package = z.object({
  id: z.string().optional(), name: z.string().trim().min(2).max(50), category_id: z.string().min(1), room_id: z.string().optional().nullable(),
  minutes: z.number().int().min(MIN_MINUTES, 'A short-time stay is at least 1 hour').max(MAX_MINUTES, 'A short-time stay is at most 12 hours'),
  price_kobo: z.number().int().min(1).max(MAX_AMOUNT_KOBO), extra_hour_kobo: z.number().int().min(0).max(MAX_AMOUNT_KOBO).default(0), is_active: z.boolean().default(true),
});

export function listPackages(ctx: Ctx, includeInactive = false) {
  requireAny(ctx, ['shorttime.manage', 'shorttime.checkin']);
  const all = !!includeInactive && ctx.perms.has('shorttime.manage');
  return ctx.store.db.all(`SELECT p.*, c.name AS category_name, rm.number AS room_number FROM short_time_packages p JOIN room_categories c ON c.id=p.category_id LEFT JOIN rooms rm ON rm.id=p.room_id
    ${all ? '' : 'WHERE p.is_active=1'} ORDER BY p.is_active DESC, c.name COLLATE NOCASE, p.minutes, p.name COLLATE NOCASE`);
}

export function savePackage(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'shorttime.manage');
  const d = parse(Package, input);
  if (!ctx.store.find('room_categories', d.category_id)) throw new AppError('NOT_FOUND', 'Room category not found.');
  if (d.room_id) { const r = ctx.store.find('rooms', d.room_id); if (!r) throw new AppError('NOT_FOUND', 'Room not found.'); if (r.category_id !== d.category_id) throw new AppError('VALIDATION', `Room ${r.number} is not in that category.`); }
  if (ctx.store.db.get('SELECT id FROM short_time_packages WHERE lower(name)=lower(?) AND category_id=? AND id<>?', d.name, d.category_id, d.id ?? '')) throw new AppError('CONFLICT', 'This category already has a short-time package with that name.');
  const row = { name: d.name, category_id: d.category_id, room_id: d.room_id || null, minutes: d.minutes, price_kobo: d.price_kobo, extra_hour_kobo: d.extra_hour_kobo, is_active: d.is_active ? 1 : 0 };
  const out = d.id ? ctx.store.update('short_time_packages', d.id, row) : ctx.store.insert('short_time_packages', row);
  audit(ctx, d.id ? 'shorttime.package_update' : 'shorttime.package_create', 'short_time_packages', out.id, { name: d.name, minutes: d.minutes, price_kobo: d.price_kobo });
  return out;
}

/** Rooms that can take a short stay right now for a package: clean, in its category (or the one room it names), nothing booked today. */
function freeRooms(ctx: Ctx, p: any) {
  const today = localDate(), tomorrow = addDays(today, 1);
  return ctx.store.db.all<any>('SELECT r.id, r.number, r.floor FROM rooms r WHERE r.is_active=1 AND r.status=? AND r.category_id=? ORDER BY r.number', 'available', p.category_id)
    .filter((r) => (!p.room_id || r.id === p.room_id) && !blockingReservations(ctx.store, r.id, today, tomorrow).length);
}

/** What the check-in screen needs: each active package with the rooms that are free for it now. */
export function options(ctx: Ctx) {
  requirePerm(ctx, 'shorttime.checkin');
  return listPackages(ctx).map((p: any) => ({ ...p, rooms: freeRooms(ctx, p) }));
}

const Deposit = z.object({ method: z.enum(['cash', 'transfer', 'pos', 'other']), amount_kobo: z.number().int().positive(), idempotency_key: z.string().min(8) }).optional();

/** Walk-in only. The price and the time come from the package; nothing about them can be typed in. */
export function shortCheckIn(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'shorttime.checkin'); requirePerm(ctx, 'stays.checkin'); requirePerm(ctx, 'reservations.create');
  const d = parse(z.object({
    package_id: z.string(), room_id: z.string(), guest_id: z.string().optional(),
    guest: z.object({ full_name: z.string(), phone: z.string().optional().nullable(), email: z.string().optional().nullable(), address: z.string().optional().nullable(), id_type: z.string().optional().nullable(), id_number: z.string().optional().nullable(), nationality: z.string().optional().nullable(), notes: z.string().optional().nullable() }).optional(),
    notes: z.string().max(300).optional().nullable(), deposit: Deposit,
    /** Whole extra hours on top of the package, charged at the package's own hourly price. */
    extra_hours: z.number().int().min(0).max(11).optional(),
  }).strict(), input);
  if (!d.guest_id && !d.guest) throw new AppError('VALIDATION', 'Select or enter a guest.');
  return ctx.store.db.tx(() => {
    const p = ctx.store.find('short_time_packages', d.package_id);
    if (!p || !p.is_active) throw new AppError('NOT_FOUND', 'That short-time package is not available.');
    const room = ctx.store.find('rooms', d.room_id);
    if (!room || !room.is_active) throw new AppError('NOT_FOUND', 'Room not found.');
    if (room.category_id !== p.category_id || (p.room_id && p.room_id !== room.id)) throw new AppError('VALIDATION', `Room ${room.number} is not covered by the “${p.name}” package.`);
    if (!freeRooms(ctx, p).some((r) => r.id === room.id)) throw new AppError('ROOM_UNAVAILABLE', `Room ${room.number} is not free for a short stay right now.`);
    const guestId = d.guest_id ?? createGuest(ctx, d.guest).id;
    if (!ctx.store.find('guests', guestId)) throw new AppError('NOT_FOUND', 'Guest not found.');
    const extra = d.extra_hours ?? 0, minutes = p.minutes + extra * 60, price = p.price_kobo + extra * (p.extra_hour_kobo ?? 0);
    if (extra > 0 && !(p.extra_hour_kobo > 0)) throw new AppError('VALIDATION', `The “${p.name}” package has no price for extra hours. Ask the owner or a manager to set one, or pick a longer package.`);
    if (minutes > MAX_MINUTES) throw new AppError('VALIDATION', 'A short-time stay can be at most 12 hours in total.');
    const label = extra > 0 ? `${p.name} + ${extra} extra hr` : p.name;
    const now = new Date(), start = now.toISOString(), end = new Date(now.getTime() + minutes * 60000).toISOString(), today = localDate();
    const res = ctx.store.insert('reservations', {
      code: 'R-' + shortCode(6), guest_id: guestId, room_id: room.id, check_in_date: today, check_out_date: addDays(today, 1), nights: 1, rate_kobo: price, expected_total_kobo: price,
      status: 'confirmed', source: 'walk_in', adults: 1, notes: d.notes ?? null, created_by: ctx.user.id,
      stay_type: 'short_time', short_package_id: p.id, short_label: label, short_minutes: minutes, short_extra_kobo: p.extra_hour_kobo, starts_at: start, ends_at: end,
    });
    audit(ctx, 'reservation.create', 'reservations', res.id, { code: res.code, room: room.number, short_time: true });
    const out = checkIn(ctx, { reservation_id: res.id, deposit: d.deposit, notes: d.notes ?? null });
    audit(ctx, 'shorttime.checkin', 'reservations', res.id, { room: room.number, package: p.name, extra_hours: extra, minutes, price_kobo: price, ends_at: end });
    return { reservation: ctx.store.find('reservations', res.id), ...out };
  });
}

/** Minutes past the end time (0 inside the grace period) and what they cost. Used at check-out and in the live list. */
export function overtime(res: { stay_type?: string | null; ends_at?: string | null; short_extra_kobo?: number | null }, now = new Date()) {
  if (res.stay_type !== 'short_time' || !res.ends_at) return { minutes: 0, hours: 0, kobo: 0 };
  const over = Math.floor((now.getTime() - new Date(res.ends_at).getTime()) / 60000);
  if (over <= GRACE_MINUTES) return { minutes: Math.max(0, over), hours: 0, kobo: 0 };
  const hours = Math.ceil(over / 60);
  return { minutes: over, hours, kobo: hours * (res.short_extra_kobo ?? 0) };
}
