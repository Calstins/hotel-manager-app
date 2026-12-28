import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';

export const normPhone = (p: string) => p.replace(/[^\d]/g, '').replace(/^234/, '').replace(/^0+/, '');

const GuestSchema = z.object({
  full_name: z.string().trim().min(2).max(100), phone: z.string().trim().max(30).optional().nullable(), email: z.string().trim().max(120).optional().nullable()
    .refine((v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), 'invalid email'),
  address: z.string().max(240).optional().nullable(), id_type: z.string().max(40).optional().nullable(), id_number: z.string().max(60).optional().nullable(),
  nationality: z.string().max(60).optional().nullable(), notes: z.string().max(500).optional().nullable(),
});

export function searchGuests(ctx: Ctx, q = '', limit = 50) {
  requirePerm(ctx, 'guests.view');
  const term = q.trim();
  const stats = ctx.perms.has('guests.stats'); // stay counts are guest statistics: owner / manager only
  const all = ctx.store.db.all<any>(
    stats ? `SELECT g.*, (SELECT COUNT(*) FROM reservations r WHERE r.guest_id=g.id AND r.status IN ('checked_in','checked_out')) AS stays,
            (SELECT MAX(check_out_date) FROM reservations r WHERE r.guest_id=g.id AND r.status IN ('checked_in','checked_out')) AS last_stay
     FROM guests g ORDER BY g.full_name COLLATE NOCASE` : 'SELECT g.* FROM guests g ORDER BY g.full_name COLLATE NOCASE');
  if (!term) return all.slice(0, limit);
  const lt = term.toLowerCase(), np = normPhone(term);
  return all.filter((g) => g.full_name.toLowerCase().includes(lt) || (np.length >= 3 && g.phone && normPhone(g.phone).includes(np))).slice(0, limit);
}

export function createGuest(ctx: Ctx, input: unknown, opts: { force?: boolean } = {}) {
  requirePerm(ctx, 'guests.manage');
  const d = parse(GuestSchema, input);
  if (!opts.force && d.phone && normPhone(d.phone).length >= 7) {
    const np = normPhone(d.phone);
    const dup = ctx.store.db.all('SELECT * FROM guests').find((g) => g.phone && normPhone(g.phone) === np);
    if (dup) throw new AppError('DUPLICATE_GUEST', `A guest with this phone number already exists: ${dup.full_name}.`, { existing: dup });
  }
  const row = ctx.store.insert('guests', { ...d, phone: d.phone ?? null, email: d.email ?? null, address: d.address ?? null, id_type: d.id_type ?? null, id_number: d.id_number ?? null, nationality: d.nationality ?? null, notes: d.notes ?? null, created_by: ctx.user.id });
  audit(ctx, 'guest.create', 'guests', row.id, { name: d.full_name });
  return row;
}
export function updateGuest(ctx: Ctx, id: string, input: unknown) {
  requirePerm(ctx, 'guests.manage');
  const d = parse(GuestSchema, input);
  const row = ctx.store.update('guests', id, { ...d, phone: d.phone ?? null, email: d.email ?? null, address: d.address ?? null, id_type: d.id_type ?? null, id_number: d.id_number ?? null, nationality: d.nationality ?? null, notes: d.notes ?? null });
  audit(ctx, 'guest.update', 'guests', id, { name: d.full_name });
  return row;
}
export function guestHistory(ctx: Ctx, id: string) {
  requirePerm(ctx, 'guests.view');
  const guest = ctx.store.find('guests', id);
  if (!guest) throw new AppError('NOT_FOUND', 'Guest not found.');
  const reservations = ctx.store.db.all(
    `SELECT r.*, rm.number AS room_number, (SELECT COALESCE(SUM(amount_kobo),0) FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.reservation_id=r.id AND ii.status='active') AS billed_kobo,
     (SELECT COALESCE(SUM(p.amount_kobo),0) FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.reservation_id=r.id AND p.status='completed') - (SELECT COALESCE(SUM(f.amount_kobo),0) FROM refunds f JOIN invoices i ON i.id=f.invoice_id WHERE i.reservation_id=r.id AND f.status='completed') AS paid_kobo
     FROM reservations r JOIN rooms rm ON rm.id=r.room_id WHERE r.guest_id=? ORDER BY r.check_in_date DESC`, id);
  // what a guest has spent is a statistic: owner / manager only
  if (!ctx.perms.has('guests.stats')) return { guest, reservations: reservations.map((r: any) => ({ ...r, billed_kobo: null, paid_kobo: null, rate_kobo: null, expected_total_kobo: null })) };
  return { guest, reservations };
}
