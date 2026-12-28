import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Store } from '../db/store';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { localDate, addDays } from '@shared/dates';
import { MAX_AMOUNT_KOBO } from '@shared/money';

const Kobo = z.number().int().min(0).max(MAX_AMOUNT_KOBO);
const CatSchema = z.object({ name: z.string().trim().min(1).max(60), description: z.string().max(300).optional().nullable(), base_rate_kobo: Kobo, capacity: z.number().int().min(1).max(20).default(2) });

export function listCategories(ctx: Ctx) {
  requirePerm(ctx, 'rooms.view');
  return ctx.store.db.all('SELECT c.*, (SELECT COUNT(*) FROM rooms r WHERE r.category_id=c.id AND r.is_active=1) AS room_count FROM room_categories c WHERE c.is_active=1 ORDER BY c.name');
}
export function saveCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'rooms.manage');
  const d = parse(CatSchema.extend({ id: z.string().optional() }), input);
  const dup = ctx.store.db.get('SELECT id FROM room_categories WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '');
  if (dup) throw new AppError('CONFLICT', 'A category with that name already exists.');
  const body = { name: d.name, description: d.description ?? null, base_rate_kobo: d.base_rate_kobo, capacity: d.capacity };
  const row = d.id ? ctx.store.update('room_categories', d.id, body) : ctx.store.insert('room_categories', { ...body, is_active: 1 });
  audit(ctx, d.id ? 'category.update' : 'category.create', 'room_categories', row.id, body);
  return row;
}
export function archiveCategory(ctx: Ctx, id: string) {
  requirePerm(ctx, 'rooms.manage');
  const n = ctx.store.db.get<{ n: number }>('SELECT COUNT(*) n FROM rooms WHERE category_id=? AND is_active=1', id)!.n;
  if (n) throw new AppError('CONFLICT', 'Move or archive the rooms in this category first.');
  ctx.store.update('room_categories', id, { is_active: 0 });
  audit(ctx, 'category.archive', 'room_categories', id);
  return { ok: true };
}

export function roomRate(room: { rate_kobo: number | null; base_rate_kobo?: number }): number { return room.rate_kobo ?? room.base_rate_kobo ?? 0; }

/** Reservations that occupy a room: an overstaying checked-in guest blocks it until they leave. */
export function blockingReservations(store: Store, roomId: string, from: string, to: string, excludeId = '') {
  const today = localDate();
  return store.db.all(
    `SELECT r.*, g.full_name AS guest_name FROM reservations r JOIN guests g ON g.id=r.guest_id
     WHERE r.room_id=? AND r.id<>? AND r.status IN ('pending','confirmed','checked_in')
       AND r.check_in_date < ?
       AND (CASE WHEN r.status='checked_in' AND r.check_out_date <= ? THEN ? ELSE r.check_out_date END) > ?`,
    roomId, excludeId, to, today, addDays(today, 1), from);
}

export function effectiveStatus(store: Store, room: any, today = localDate()): string {
  if (room.status !== 'available') return room.status;
  const r = store.db.get("SELECT 1 x FROM reservations WHERE room_id=? AND status IN ('pending','confirmed') AND check_in_date<=? AND check_out_date>?", room.id, today, today);
  return r ? 'reserved' : 'available';
}

export function listRooms(ctx: Ctx, filter: { status?: string; category_id?: string; q?: string } = {}) {
  requirePerm(ctx, 'rooms.view');
  const rows = ctx.store.db.all(
    `SELECT r.*, c.name AS category_name, c.base_rate_kobo, COALESCE(r.rate_kobo, c.base_rate_kobo) AS effective_rate_kobo
     FROM rooms r JOIN room_categories c ON c.id=r.category_id WHERE r.is_active=1 ORDER BY r.number`);
  const today = localDate();
  const occupant = ctx.store.db.all(
    `SELECT r.room_id, g.full_name, r.check_out_date, r.id AS reservation_id FROM reservations r JOIN guests g ON g.id=r.guest_id WHERE r.status='checked_in'`);
  const out = rows.map((r) => {
    const occ = occupant.find((o) => o.room_id === r.id);
    return { ...r, display_status: effectiveStatus(ctx.store, r, today), guest_name: occ?.full_name ?? null, stay_until: occ?.check_out_date ?? null, reservation_id: occ?.reservation_id ?? null };
  });
  return out.filter((r) => (!filter.status || r.display_status === filter.status) && (!filter.category_id || r.category_id === filter.category_id)
    && (!filter.q || r.number.toLowerCase().includes(filter.q.toLowerCase())));
}

const RoomSchema = z.object({
  number: z.string().trim().min(1).max(12), category_id: z.string().min(1), floor: z.string().max(20).optional().nullable(),
  description: z.string().max(300).optional().nullable(), rate_kobo: Kobo.nullable().optional(), notes: z.string().max(300).optional().nullable(),
});
export function saveRoom(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'rooms.manage');
  const d = parse(RoomSchema.extend({ id: z.string().optional() }), input);
  if (!ctx.store.find('room_categories', d.category_id)) throw new AppError('NOT_FOUND', 'Category not found.');
  const dup = ctx.store.db.get('SELECT id FROM rooms WHERE lower(number)=lower(?) AND id<>?', d.number, d.id ?? '');
  if (dup) throw new AppError('CONFLICT', `Room ${d.number} already exists.`);
  const body = { number: d.number, category_id: d.category_id, floor: d.floor ?? null, description: d.description ?? null, rate_kobo: d.rate_kobo ?? null, notes: d.notes ?? null };
  const row = d.id ? ctx.store.update('rooms', d.id, body) : ctx.store.insert('rooms', { ...body, status: 'available', is_active: 1 });
  audit(ctx, d.id ? 'room.update' : 'room.create', 'rooms', row.id, body);
  return row;
}
export function archiveRoom(ctx: Ctx, id: string) {
  requirePerm(ctx, 'rooms.manage');
  const open = ctx.store.db.get("SELECT 1 x FROM reservations WHERE room_id=? AND status IN ('pending','confirmed','checked_in')", id);
  if (open) throw new AppError('CONFLICT', 'This room has active or upcoming reservations.');
  ctx.store.update('rooms', id, { is_active: 0 });
  audit(ctx, 'room.archive', 'rooms', id);
  return { ok: true };
}

export function availability(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'rooms.view');
  const d = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), exclude_reservation_id: z.string().optional(), category_id: z.string().optional() }), input);
  if (d.to <= d.from) throw new AppError('VALIDATION', 'Check-out must be after check-in.');
  const today = localDate();
  return listRooms(ctx, { category_id: d.category_id }).filter((r) => {
    if (r.status === 'maintenance') return false;
    if (blockingReservations(ctx.store, r.id, d.from, d.to, d.exclude_reservation_id).length) return false;
    // a room occupied/dirty right now is only unavailable for a stay that starts today
    if (d.from <= today && r.status === 'occupied') return false;
    return true;
  });
}

/** Low-level status change used by housekeeping, check-in/out. */
export function setRoomStatus(ctx: Ctx, roomId: string, to: string, note?: string, kind: 'status_change' | 'issue' = 'status_change') {
  const room = ctx.store.find('rooms', roomId);
  if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
  if (room.status === to) return room;
  const r = ctx.store.update('rooms', roomId, { status: to });
  ctx.store.insert('housekeeping_records', { room_id: roomId, kind, from_status: room.status, to_status: to, note: note ?? null, status: 'done', created_by: ctx.user.id });
  audit(ctx, 'room.status', 'rooms', roomId, { from: room.status, to, note });
  return r;
}
