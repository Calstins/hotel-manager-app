import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { listRooms, setRoomStatus } from './rooms';

export function board(ctx: Ctx) {
  requirePerm(ctx, 'housekeeping.view');
  const rooms = listRooms({ ...ctx, perms: new Set([...ctx.perms, 'rooms.view']) } as Ctx);
  const issues = ctx.store.db.all("SELECT h.*, u.full_name AS reporter, a.full_name AS assignee FROM housekeeping_records h JOIN users u ON u.id=h.created_by LEFT JOIN users a ON a.id=h.assigned_to WHERE h.status='open' ORDER BY h.created_at");
  return rooms.map((r) => ({ ...r, open_items: issues.filter((i) => i.room_id === r.id) }));
}
export function setStatus(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'housekeeping.update');
  const d = parse(z.object({ room_id: z.string(), status: z.enum(['available', 'dirty', 'occupied', 'maintenance']), note: z.string().max(200).optional().nullable() }), input);
  return ctx.store.db.tx(() => {
    const room = ctx.store.find('rooms', d.room_id);
    if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
    const guest = ctx.store.db.get("SELECT 1 x FROM reservations WHERE room_id=? AND status='checked_in'", room.id);
    if (guest && d.status !== 'occupied' && d.status !== 'maintenance') throw new AppError('CONFLICT', `Room ${room.number} has a guest checked in.`);
    if (guest && d.status === 'maintenance') throw new AppError('CONFLICT', `Room ${room.number} has a guest checked in. Move the guest first.`);
    if (!guest && d.status === 'occupied') throw new AppError('CONFLICT', 'A room can only be occupied when a guest is checked in.');
    const r = setRoomStatus(ctx, room.id, d.status, d.note ?? undefined);
    if (d.status === 'available') for (const o of ctx.store.db.all("SELECT id FROM housekeeping_records WHERE room_id=? AND status='open' AND kind='task'", room.id)) ctx.store.update('housekeeping_records', o.id, { status: 'done' });
    return r;
  });
}
export function reportIssue(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'housekeeping.update');
  const d = parse(z.object({ room_id: z.string(), note: z.string().trim().min(3).max(300), block_room: z.boolean().default(false) }), input);
  return ctx.store.db.tx(() => {
    const room = ctx.store.find('rooms', d.room_id);
    if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
    const rec = ctx.store.insert('housekeeping_records', { room_id: room.id, kind: 'issue', note: d.note, status: 'open', created_by: ctx.user.id });
    if (d.block_room && room.status !== 'occupied') setRoomStatus(ctx, room.id, 'maintenance', d.note, 'issue');
    audit(ctx, 'housekeeping.issue', 'rooms', room.id, { note: d.note, blocked: d.block_room });
    return rec;
  });
}
export function resolveIssue(ctx: Ctx, id: string) {
  requirePerm(ctx, 'housekeeping.update');
  const rec = ctx.store.find('housekeeping_records', id);
  if (!rec || rec.status !== 'open') throw new AppError('NOT_FOUND', 'Issue not found.');
  const r = ctx.store.update('housekeeping_records', id, { status: 'done' });
  audit(ctx, 'housekeeping.issue_resolved', 'rooms', rec.room_id);
  return r;
}
export function assignTask(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'housekeeping.assign');
  const d = parse(z.object({ room_id: z.string(), assigned_to: z.string(), note: z.string().max(200).optional().nullable() }), input);
  const u = ctx.store.find('users', d.assigned_to);
  if (!u || !u.is_active) throw new AppError('NOT_FOUND', 'Staff member not found.');
  const rec = ctx.store.insert('housekeeping_records', { room_id: d.room_id, kind: 'task', note: d.note ?? 'Clean room', assigned_to: d.assigned_to, status: 'open', created_by: ctx.user.id });
  audit(ctx, 'housekeeping.assign', 'rooms', d.room_id, { to: u.username });
  return rec;
}
export function history(ctx: Ctx, roomId?: string) {
  requirePerm(ctx, 'housekeeping.view');
  return ctx.store.db.all(`SELECT h.*, r.number AS room_number, u.full_name AS staff_name FROM housekeeping_records h JOIN rooms r ON r.id=h.room_id JOIN users u ON u.id=h.created_by ${roomId ? 'WHERE h.room_id=?' : ''} ORDER BY h.created_at DESC LIMIT 200`, ...(roomId ? [roomId] : []));
}
