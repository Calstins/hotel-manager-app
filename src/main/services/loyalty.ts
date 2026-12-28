import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse, authorize, OverrideSchema } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { totals, openInvoice } from './billing';
import { localDate, addDays } from '@shared/dates';
import { MAX_AMOUNT_KOBO, formatNaira } from '@shared/money';

/** Guest tiers by completed stays. Fixed thresholds, shown on the guest statistics only. */
export const TIERS = [{ name: 'Loyal', min: 6 }, { name: 'Regular', min: 3 }, { name: 'Returning', min: 1 }, { name: 'New', min: 0 }] as const;
export const tierOf = (completedStays: number) => TIERS.find((t) => completedStays >= t.min)!.name;

/** What a guest has done with us before (completed stays only), optionally ignoring the stay being billed now. */
function track(ctx: Ctx, guestId: string, exceptReservationId?: string | null) {
  const db = ctx.store.db; const ex = exceptReservationId ?? '';
  const r = db.get<{ stays: number; nights: number }>("SELECT COUNT(*) stays, COALESCE(SUM(nights),0) nights FROM reservations WHERE guest_id=? AND status='checked_out' AND id<>?", guestId, ex)!;
  const spend = db.get<{ s: number }>("SELECT COALESCE(SUM(p.amount_kobo),0) s FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.guest_id=? AND p.status='completed' AND COALESCE(i.reservation_id,'')<>?", guestId, ex)!.s
    - db.get<{ s: number }>("SELECT COALESCE(SUM(f.amount_kobo),0) s FROM refunds f JOIN invoices i ON i.id=f.invoice_id WHERE i.guest_id=? AND f.status='completed' AND COALESCE(i.reservation_id,'')<>?", guestId, ex)!.s;
  return { stays: r.stays, nights: r.nights, spend_kobo: spend };
}

/* ───────────────────────── statistics (owner / manager) ───────────────────────── */

export function guestStats(ctx: Ctx, guestId: string) {
  requirePerm(ctx, 'guests.stats');
  const db = ctx.store.db; const guest = ctx.store.find('guests', guestId);
  if (!guest) throw new AppError('NOT_FOUND', 'Guest not found.');
  const rs = db.all<any>(`SELECT r.*, rc.name AS category FROM reservations r JOIN rooms rm ON rm.id=r.room_id LEFT JOIN room_categories rc ON rc.id=rm.category_id WHERE r.guest_id=? ORDER BY r.check_in_date`, guestId);
  const checkedIn = rs.filter((r) => ['checked_in', 'checked_out'].includes(r.status)), done = rs.filter((r) => r.status === 'checked_out');
  const billed = db.get<{ s: number }>("SELECT COALESCE(SUM(ii.amount_kobo),0) s FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.guest_id=? AND ii.status='active' AND i.status<>'void'", guestId)!.s;
  const paid = db.get<{ s: number }>("SELECT COALESCE(SUM(p.amount_kobo),0) s FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.guest_id=? AND p.status='completed'", guestId)!.s
    - db.get<{ s: number }>("SELECT COALESCE(SUM(f.amount_kobo),0) s FROM refunds f JOIN invoices i ON i.id=f.invoice_id WHERE i.guest_id=? AND f.status='completed'", guestId)!.s;
  const disc = db.get<{ n: number; s: number }>("SELECT COUNT(*) n, COALESCE(-SUM(ii.amount_kobo),0) s FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.guest_id=? AND ii.status='active' AND ii.kind='discount'", guestId)!;
  const loy = db.get<{ n: number; s: number }>('SELECT COUNT(*) n, COALESCE(SUM(amount_kobo),0) s FROM loyalty_redemptions WHERE guest_id=?', guestId)!;
  const fav = new Map<string, number>(); for (const r of checkedIn) fav.set(r.category ?? 'Unknown', (fav.get(r.category ?? 'Unknown') ?? 0) + 1);
  const favourite = [...fav.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const nights = checkedIn.reduce((n, r) => n + r.nights, 0); const today = localDate();
  const balance = db.all<any>("SELECT id FROM invoices WHERE guest_id=? AND status='open'", guestId).reduce((n, i) => n + totals(ctx.store, i.id).balance_kobo, 0);
  return {
    guest_id: guestId, tier: tierOf(done.length), check_ins: checkedIn.length, completed_stays: done.length, nights, avg_nights: checkedIn.length ? Math.round((nights / checkedIn.length) * 10) / 10 : 0,
    billed_kobo: billed, paid_kobo: paid, avg_spend_kobo: done.length ? Math.round(paid / done.length) : 0, outstanding_kobo: balance,
    first_stay: checkedIn[0]?.check_in_date ?? null, last_stay: checkedIn.length ? checkedIn[checkedIn.length - 1].check_out_date : null,
    upcoming: rs.filter((r) => ['pending', 'confirmed'].includes(r.status) && r.check_in_date >= today).length,
    cancellations: rs.filter((r) => r.status === 'cancelled').length, no_shows: rs.filter((r) => r.status === 'no_show').length,
    favourite_room_type: favourite, discounts_count: disc.n, discounts_kobo: disc.s, loyalty_uses: loy.n, loyalty_kobo: loy.s,
    registered_on: String(guest.created_at).slice(0, 10),
  };
}

export function guestInsights(ctx: Ctx, input: unknown = {}) {
  requirePerm(ctx, 'guests.stats');
  const d = parse(z.object({ days: z.number().int().min(1).max(3650).optional() }), input ?? {}); const db = ctx.store.db; const since = d.days ? addDays(localDate(), -d.days) : '0000-01-01';
  const per = db.all<any>(`SELECT g.id, g.full_name, g.phone, g.created_at,
      (SELECT COUNT(*) FROM reservations r WHERE r.guest_id=g.id AND r.status IN ('checked_in','checked_out')) AS check_ins,
      (SELECT COUNT(*) FROM reservations r WHERE r.guest_id=g.id AND r.status='checked_out') AS completed,
      (SELECT COALESCE(SUM(nights),0) FROM reservations r WHERE r.guest_id=g.id AND r.status IN ('checked_in','checked_out')) AS nights,
      (SELECT COALESCE(SUM(p.amount_kobo),0) FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.guest_id=g.id AND p.status='completed') - (SELECT COALESCE(SUM(f.amount_kobo),0) FROM refunds f JOIN invoices i ON i.id=f.invoice_id WHERE i.guest_id=g.id AND f.status='completed') AS paid_kobo,
      (SELECT MAX(check_out_date) FROM reservations r WHERE r.guest_id=g.id AND r.status IN ('checked_in','checked_out')) AS last_stay
    FROM guests g`);
  const stayed = per.filter((g) => g.check_ins > 0), repeat = per.filter((g) => g.completed >= 2);
  const tiers = TIERS.map((t) => ({ tier: t.name, guests: 0 })); for (const g of per) tiers.find((t) => t.tier === tierOf(g.completed))!.guests++;
  const rank = (key: string) => [...stayed].sort((a, b) => b[key] - a[key] || a.full_name.localeCompare(b.full_name)).slice(0, 10).map((g) => ({ id: g.id, full_name: g.full_name, phone: g.phone, check_ins: g.check_ins, nights: g.nights, paid_kobo: g.paid_kobo, last_stay: g.last_stay, tier: tierOf(g.completed) }));
  const win = db.get<{ n: number; s: number; g: number }>('SELECT COUNT(*) n, COALESCE(SUM(amount_kobo),0) s, COUNT(DISTINCT guest_id) g FROM loyalty_redemptions WHERE substr(created_at,1,10)>=?', since)!;
  const checkInsInWindow = db.get<{ n: number }>("SELECT COUNT(*) n FROM reservations WHERE status IN ('checked_in','checked_out') AND check_in_date>=?", since)!.n;
  const byCampaign = db.all<any>('SELECT campaign_name AS name, COUNT(*) uses, COALESCE(SUM(amount_kobo),0) total_kobo FROM loyalty_redemptions WHERE substr(created_at,1,10)>=? GROUP BY campaign_id, campaign_name ORDER BY total_kobo DESC', since);
  return {
    days: d.days ?? null, guests: per.length, guests_who_stayed: stayed.length, repeat_guests: repeat.length, repeat_rate_percent: stayed.length ? Math.round((repeat.length / stayed.length) * 1000) / 10 : 0,
    new_guests: per.filter((g) => String(g.created_at).slice(0, 10) >= since).length, check_ins: checkInsInWindow,
    avg_check_ins_per_guest: stayed.length ? Math.round((stayed.reduce((n, g) => n + g.check_ins, 0) / stayed.length) * 10) / 10 : 0,
    tiers, top_by_stays: rank('check_ins'), top_by_spend: rank('paid_kobo'),
    loyalty: { uses: win.n, discount_kobo: win.s, guests: win.g, by_campaign: byCampaign },
  };
}

/* ───────────────────────── campaigns ───────────────────────── */

const Campaign = z.object({
  id: z.string().optional(), name: z.string().trim().min(2).max(60), description: z.string().trim().max(200).optional().nullable(),
  kind: z.enum(['percent', 'fixed']), value: z.number().int().min(1).max(MAX_AMOUNT_KOBO), applies_to: z.enum(['all', 'room']).default('all'),
  min_stays: z.number().int().min(0).max(1000).default(0), min_nights: z.number().int().min(0).max(10000).default(0), min_spend_kobo: z.number().int().min(0).max(MAX_AMOUNT_KOBO).default(0),
  max_discount_kobo: z.number().int().min(1).max(MAX_AMOUNT_KOBO).optional().nullable(), max_uses_per_guest: z.number().int().min(1).max(1000).optional().nullable(),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), is_active: z.boolean().default(true),
});

export function listCampaigns(ctx: Ctx, includeInactive = false) {
  requireAny(ctx, ['loyalty.manage', 'loyalty.apply']);
  const all = !!includeInactive && ctx.perms.has('loyalty.manage');
  return ctx.store.db.all<any>(`SELECT c.*, (SELECT COUNT(*) FROM loyalty_redemptions r WHERE r.campaign_id=c.id) AS uses,
      (SELECT COALESCE(SUM(amount_kobo),0) FROM loyalty_redemptions r WHERE r.campaign_id=c.id) AS given_kobo FROM loyalty_campaigns c ${all ? '' : 'WHERE c.is_active=1'} ORDER BY c.is_active DESC, c.name COLLATE NOCASE`);
}

export function saveCampaign(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'loyalty.manage');
  const d = parse(Campaign, input);
  if (d.kind === 'percent' && d.value > 100) throw new AppError('VALIDATION', 'A percentage discount cannot be more than 100%.');
  if (d.starts_on && d.ends_on && d.ends_on < d.starts_on) throw new AppError('VALIDATION', 'The end date is before the start date.');
  if (ctx.store.db.get('SELECT id FROM loyalty_campaigns WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A campaign with that name already exists.');
  const row = { name: d.name, description: d.description ?? null, kind: d.kind, value: d.value, applies_to: d.applies_to, min_stays: d.min_stays, min_nights: d.min_nights, min_spend_kobo: d.min_spend_kobo,
    max_discount_kobo: d.max_discount_kobo ?? null, max_uses_per_guest: d.max_uses_per_guest ?? null, starts_on: d.starts_on ?? null, ends_on: d.ends_on ?? null, is_active: d.is_active ? 1 : 0 };
  const out = d.id ? ctx.store.update('loyalty_campaigns', d.id, row) : ctx.store.insert('loyalty_campaigns', row);
  audit(ctx, d.id ? 'loyalty.campaign_update' : 'loyalty.campaign_create', 'loyalty_campaigns', out.id, { name: d.name, kind: d.kind, value: d.value });
  return out;
}

/** Why a guest can or cannot have a campaign on this bill, and how much it would take off. */
function assess(ctx: Ctx, c: any, inv: any) {
  const today = localDate(); const why: string[] = [];
  if (!c.is_active) why.push('Campaign is switched off');
  if (c.starts_on && today < c.starts_on) why.push(`Starts ${c.starts_on}`);
  if (c.ends_on && today > c.ends_on) why.push(`Ended ${c.ends_on}`);
  const t = track(ctx, inv.guest_id, inv.reservation_id);
  if (t.stays < c.min_stays) why.push(`For guests with ${c.min_stays}+ earlier stays`);
  if (t.nights < c.min_nights) why.push(`For guests with ${c.min_nights}+ earlier nights`);
  if (t.spend_kobo < c.min_spend_kobo) why.push(`For guests who have spent ${formatNaira(c.min_spend_kobo)}+ before`);
  if (c.max_uses_per_guest != null) { const used = ctx.store.db.get<{ n: number }>('SELECT COUNT(*) n FROM loyalty_redemptions WHERE campaign_id=? AND guest_id=?', c.id, inv.guest_id)!.n; if (used >= c.max_uses_per_guest) why.push('Already used the maximum number of times'); }
  if (ctx.store.db.get('SELECT id FROM loyalty_redemptions WHERE campaign_id=? AND invoice_id=?', c.id, inv.id)) why.push('Already applied to this bill');
  const items = ctx.store.db.all<any>("SELECT * FROM invoice_items WHERE invoice_id=? AND status='active' AND kind<>'discount'", inv.id);
  const base = items.filter((i) => c.applies_to === 'all' || i.kind === 'room').reduce((n, i) => n + i.amount_kobo, 0);
  const room = totals(ctx.store, inv.id); const left = room.gross_kobo - room.discount_kobo;
  let amount = c.kind === 'percent' ? Math.floor((base * c.value) / 100) : c.value;
  if (c.max_discount_kobo != null) amount = Math.min(amount, c.max_discount_kobo);
  amount = Math.max(0, Math.min(amount, left));
  if (amount <= 0 && !why.length) why.push('Nothing on the bill to discount');
  return { eligible: !why.length, reasons: why, amount_kobo: why.length ? 0 : amount };
}

/** Campaigns for a bill, with what each would take off. Safe for reception: no guest figures are shown. */
export function eligibleCampaigns(ctx: Ctx, invoiceId: string) {
  requireAny(ctx, ['loyalty.apply', 'loyalty.manage']);
  const inv = ctx.store.find('invoices', invoiceId); if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found.');
  return ctx.store.db.all<any>('SELECT * FROM loyalty_campaigns WHERE is_active=1 ORDER BY name COLLATE NOCASE').map((c) => ({ id: c.id, name: c.name, description: c.description, kind: c.kind, value: c.value, applies_to: c.applies_to, ...assess(ctx, c, inv) }));
}

/** Apply a campaign to an open bill. Reception (no discount authority) always needs an owner or manager to approve with their password. */
export function applyCampaign(ctx: Ctx, input: unknown) {
  requireAny(ctx, ['loyalty.apply', 'loyalty.manage']);
  const d = parse(z.object({ invoice_id: z.string(), campaign_id: z.string(), override: OverrideSchema }), input);
  const approver = authorize(ctx, 'billing.discount', d.override);
  return ctx.store.db.tx(() => {
    const inv = openInvoice(ctx, d.invoice_id); const c = ctx.store.find('loyalty_campaigns', d.campaign_id);
    if (!c) throw new AppError('NOT_FOUND', 'Campaign not found.');
    const a = assess(ctx, c, inv); if (!a.eligible) throw new AppError('CONFLICT', `This guest does not qualify: ${a.reasons[0]}.`);
    const item = ctx.store.insert('invoice_items', { invoice_id: inv.id, kind: 'discount', description: `Loyalty: ${c.name}`, quantity: 1, unit_kobo: -a.amount_kobo, amount_kobo: -a.amount_kobo, status: 'active', created_by: ctx.user.id });
    ctx.store.insert('loyalty_redemptions', { campaign_id: c.id, guest_id: inv.guest_id, invoice_id: inv.id, invoice_item_id: item.id, campaign_name: c.name, amount_kobo: a.amount_kobo, applied_by: ctx.user.id, approved_by: approver.id });
    audit(ctx, 'loyalty.apply', 'invoices', inv.id, { campaign: c.name, amount: a.amount_kobo, applied_by: ctx.user.username, authorised_by: approver.username });
    return { amount_kobo: a.amount_kobo, item };
  });
}
