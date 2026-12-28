import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, requireAny, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { localDate, addDays, spanEnd, diffDays } from '@shared/dates';

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const mins = (t: string) => parseInt(t.slice(0, 2), 10) * 60 + parseInt(t.slice(3, 5), 10);
const nowHM = (d = new Date()) => d.getHours() * 60 + d.getMinutes();
// ---------------------------------------------------------------- continuous shifts (one stretch of hours, days or months)
const p2 = (n: number) => String(n).padStart(2, '0');
export const fmtLocal = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
export const parseLocal = (date: string, hm: string) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +hm.slice(0, 2), +hm.slice(3, 5));
const parseLocalIso = (iso: string) => parseLocal(iso.slice(0, 10), iso.slice(11, 16));
export type DurUnit = 'hours' | 'days' | 'months';
const DUR_MAX: Record<DurUnit, number> = { hours: 720, days: 62, months: 12 };
/** When a continuous stretch that starts on `date` at `hm` ends. Months keep the same day and time (the 31st clamps to the month's last day). */
export function stretchEnd(date: string, hm: string, unit: DurUnit, count: number): Date {
  const st = parseLocal(date, hm);
  if (unit === 'hours') return new Date(st.getTime() + count * 3600000);
  const e = new Date(st);
  if (unit === 'days') { e.setDate(e.getDate() + count); return e; }
  const day = e.getDate(); e.setDate(1); e.setMonth(e.getMonth() + count); e.setDate(Math.min(day, new Date(e.getFullYear(), e.getMonth() + 1, 0).getDate())); return e;
}
const intervalOf = (date: string, startT: string, endT: string, endsAt?: string | null): [Date, Date] => {
  const st = parseLocal(date, startT); if (endsAt) return [st, parseLocalIso(endsAt)];
  const e = parseLocal(date, endT); if (mins(endT) <= mins(startT)) e.setDate(e.getDate() + 1); return [st, e];
};
const lenText = (unit: string, n: number) => `${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`;
const canSeeAll = (ctx: Ctx) => ctx.perms.has('attendance.view') || ctx.perms.has('attendance.manage');

// ---------------------------------------------------------------- shift templates (Morning, Evening, Night…)
export function listShifts(ctx: Ctx, all = false) {
  requireAny(ctx, ['attendance.view', 'attendance.manage', 'attendance.clock']);
  return ctx.store.db.all(`SELECT * FROM shifts ${all ? '' : 'WHERE is_active=1'} ORDER BY start_time, name COLLATE NOCASE`);
}
const Span = z.enum(['open', 'days', 'months']);
const MAX_SPAN_DAYS = 400;
/** Every date from `from` for `count` days/months, skipping the chosen weekdays (0 = Sunday … 6 = Saturday). */
export function spanDates(from: string, unit: 'days' | 'months', count: number, skipWeekdays: number[] = []): string[] {
  const to = spanEnd(from, unit, count); const n = diffDays(from, to) + 1;
  if (n > MAX_SPAN_DAYS) throw new AppError('VALIDATION', `A shift can run for at most ${MAX_SPAN_DAYS} days (about 13 months).`);
  const out: string[] = [];
  for (let i = 0; i < n; i++) { const d = addDays(from, i); const dow = new Date(d + 'T00:00:00Z').getUTCDay(); if (!skipWeekdays.includes(dow)) out.push(d); }
  return out;
}
const SpanInput = { valid_from: DateStr.optional().nullable(), span_unit: Span.default('open'), span_count: z.number().int().min(1).max(MAX_SPAN_DAYS).optional().nullable() };

/** A shift is a time window (Morning 07:00-15:00) that can also run for a set number of days or months from a start date, e.g. "Night shift, 22:00-06:00, for 3 months". */
const DurInput = { duration_unit: z.enum(['hours', 'days', 'months']).optional().nullable(), duration_count: z.number().int().min(1).max(720).optional().nullable() };
export function saveShift(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.manage');
  const d = parse(z.object({ id: z.string().optional(), name: z.string().trim().min(2).max(40), start_time: Time, end_time: Time, grace_minutes: z.number().int().min(0).max(120).default(10), is_active: z.boolean().default(true), ...SpanInput, ...DurInput,
    assign: z.object({ user_ids: z.array(z.string()).min(1).max(100), skip_weekdays: z.array(z.number().int().min(0).max(6)).max(6).default([]) }).optional() }), input);
  const cont = !!d.duration_unit;
  if (cont) {
    if (!d.duration_count) throw new AppError('VALIDATION', 'Say how long the shift lasts.');
    if (d.duration_count > DUR_MAX[d.duration_unit!]) throw new AppError('VALIDATION', `A continuous shift can last at most ${lenText(d.duration_unit!, DUR_MAX[d.duration_unit!])}.`);
    if (d.span_unit !== 'open' || d.assign) throw new AppError('VALIDATION', 'A continuous shift is rostered by its start date (Roster → Assign shifts), not by a repeating period.');
    d.end_time = p2(stretchEnd(localDate(), d.start_time, d.duration_unit!, d.duration_count).getHours()) + ':' + p2(stretchEnd(localDate(), d.start_time, d.duration_unit!, d.duration_count).getMinutes());
  } else if (d.start_time === d.end_time) throw new AppError('VALIDATION', 'A shift cannot start and end at the same time.');
  if (d.id) { const old = ctx.store.find('shifts', d.id); const changed = old && ((old.duration_unit ?? null) !== (d.duration_unit ?? null) || (old.duration_count ?? null) !== (d.duration_count ?? null) || (cont && old.start_time !== d.start_time));
    if (changed && ctx.store.db.get('SELECT 1 x FROM shift_assignments WHERE shift_id=? AND is_cancelled=0', d.id)) throw new AppError('CONFLICT', 'Staff are already rostered on this shift, so its length cannot change. Create a new shift instead.'); }
  if (ctx.store.db.get('SELECT 1 x FROM shifts WHERE lower(name)=lower(?) AND id<>?', d.name, d.id ?? '')) throw new AppError('CONFLICT', 'A shift with that name exists.');
  if (d.span_unit !== 'open' && (!d.span_count || !d.valid_from)) throw new AppError('VALIDATION', 'Choose when the shift starts and for how many days or months it runs.');
  if (d.assign && d.span_unit === 'open') throw new AppError('VALIDATION', 'To assign staff when creating a shift, set how many days or months it runs.');
  const open = d.span_unit === 'open';
  const valid_to = open ? null : spanEnd(d.valid_from!, d.span_unit as 'days' | 'months', d.span_count!);
  const body = { name: d.name, start_time: d.start_time, end_time: d.end_time, grace_minutes: d.grace_minutes, is_active: d.is_active ? 1 : 0, valid_from: open ? null : d.valid_from!, span_unit: d.span_unit, span_count: open ? null : d.span_count!, valid_to, duration_unit: cont ? d.duration_unit! : null, duration_count: cont ? d.duration_count! : null };
  return ctx.store.db.tx(() => {
    const row = d.id ? ctx.store.update('shifts', d.id, body) : ctx.store.insert('shifts', body);
    audit(ctx, d.id ? 'shift.update' : 'shift.create', 'shifts', row.id, body);
    const assigned = d.assign ? assignShift(ctx, { user_ids: d.assign.user_ids, shift_id: row.id, dates: spanDates(d.valid_from!, d.span_unit as 'days' | 'months', d.span_count!, d.assign.skip_weekdays).filter((x) => x >= localDate()) }) : null;
    return { ...row, assigned };
  });
}

// ---------------------------------------------------------------- roster (who works which shift on which day)
export function roster(ctx: Ctx, f: { from?: string; to?: string; user_id?: string } = {}) {
  requireAny(ctx, ['attendance.view', 'attendance.manage', 'attendance.clock']);
  const from = f.from ?? localDate(), to = f.to ?? addDays(from, 6);
  const own = !canSeeAll(ctx);
  return ctx.store.db.all(`SELECT a.*, COALESCE(substr(a.ends_at,1,10), a.work_date) AS ends_on, u.full_name, u.role, s.name AS shift_name, s.start_time, s.end_time, s.duration_unit, s.duration_count FROM shift_assignments a JOIN users u ON u.id=a.user_id JOIN shifts s ON s.id=a.shift_id
    WHERE a.is_cancelled=0 AND a.work_date <= ? AND COALESCE(substr(a.ends_at,1,10), a.work_date) >= ? ORDER BY a.work_date, s.start_time, u.full_name COLLATE NOCASE`, to, from)
    .filter((r: any) => (own ? r.user_id === ctx.user.id : !f.user_id || r.user_id === f.user_id));
}
export function assignShift(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.manage');
  const d = parse(z.object({ user_ids: z.array(z.string()).min(1).max(100), shift_id: z.string(), dates: z.array(DateStr).min(1).max(MAX_SPAN_DAYS), note: z.string().max(120).optional().nullable() }), input);
  const sh = ctx.store.find('shifts', d.shift_id);
  if (!sh || !sh.is_active) throw new AppError('NOT_FOUND', 'Shift not found.');
  const outside = d.dates.find((x) => (sh.valid_from && x < sh.valid_from) || (sh.valid_to && x > sh.valid_to));
  if (outside) throw new AppError('VALIDATION', `${outside} is outside the period this shift runs (${sh.valid_from} to ${sh.valid_to}).`);
  return ctx.store.db.tx(() => {
    let added = 0, skipped = 0;
    for (const uid of d.user_ids) {
      const u = ctx.store.find('users', uid);
      if (!u || !u.is_active) throw new AppError('NOT_FOUND', 'A staff member was not found or is inactive.');
      for (const date of d.dates) {
        if (date < localDate()) throw new AppError('VALIDATION', 'Shifts cannot be rostered in the past.');
        const cur = ctx.store.db.get<any>('SELECT * FROM shift_assignments WHERE user_id=? AND shift_id=? AND work_date=?', uid, d.shift_id, date);
        if (cur && !cur.is_cancelled) { skipped++; continue; }
        const ends_at = sh.duration_unit ? fmtLocal(stretchEnd(date, sh.start_time, sh.duration_unit, sh.duration_count)) : null;
        // a person cannot be in two places: a continuous stretch may not overlap any other rostered shift of theirs
        const [ns, ne] = intervalOf(date, sh.start_time, sh.end_time, ends_at);
        const others = ctx.store.db.all<any>(`SELECT a.work_date, a.ends_at, s.name, s.start_time, s.end_time, s.duration_unit FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.user_id=? AND a.is_cancelled=0 AND a.work_date<=? AND COALESCE(substr(a.ends_at,1,10), a.work_date)>=? AND NOT (a.shift_id=? AND a.work_date=?)`, uid, fmtLocal(ne).slice(0, 10), addDays(date, -1), d.shift_id, date);
        for (const o of others) { if (!sh.duration_unit && !o.duration_unit) continue; const [os, oe] = intervalOf(o.work_date, o.start_time, o.end_time, o.ends_at);
          if (ns < oe && os < ne) throw new AppError('CONFLICT', `${u.full_name} is already on “${o.name}” from ${fmtLocal(os).replace('T', ' ')} to ${fmtLocal(oe).replace('T', ' ')}, which overlaps ${fmtLocal(ns).replace('T', ' ')} – ${fmtLocal(ne).replace('T', ' ')}.`); }
        if (cur) ctx.store.update('shift_assignments', cur.id, { is_cancelled: 0, note: d.note ?? null, ends_at }); else ctx.store.insert('shift_assignments', { user_id: uid, shift_id: d.shift_id, work_date: date, note: d.note ?? null, is_cancelled: 0, ends_at });
        added++;
      }
    }
    audit(ctx, 'shift.assign', 'shifts', d.shift_id, { shift: sh.name, staff: d.user_ids.length, days: d.dates.length, added, skipped, ...(sh.duration_unit ? { stretch: lenText(sh.duration_unit, sh.duration_count) } : {}) });
    return { added, skipped };
  });
}
/** Roster people on a shift for a number of days or months from a start date (optionally skipping weekdays, e.g. Sundays). */
export function assignShiftSpan(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.manage');
  const d = parse(z.object({ user_ids: z.array(z.string()).min(1).max(100), shift_id: z.string(), start_date: DateStr, unit: z.enum(['days', 'months']), count: z.number().int().min(1).max(MAX_SPAN_DAYS), skip_weekdays: z.array(z.number().int().min(0).max(6)).max(6).default([]), note: z.string().max(120).optional().nullable() }), input);
  const sh0 = ctx.store.find('shifts', d.shift_id); if (sh0?.duration_unit) throw new AppError('VALIDATION', `“${sh0.name}” is one continuous stretch of ${lenText(sh0.duration_unit, sh0.duration_count)}. Choose its start date instead of a repeating period.`);
  const dates = spanDates(d.start_date, d.unit, d.count, d.skip_weekdays);
  if (!dates.length) throw new AppError('VALIDATION', 'Every day in that period is skipped.');
  return { ...assignShift(ctx, { user_ids: d.user_ids, shift_id: d.shift_id, dates, note: d.note }), from: dates[0], to: dates[dates.length - 1], days: dates.length };
}
export function unassignShift(ctx: Ctx, id: string) {
  requirePerm(ctx, 'attendance.manage');
  const a = ctx.store.find('shift_assignments', id);
  if (!a || a.is_cancelled) throw new AppError('NOT_FOUND', 'Roster entry not found.');
  if (ctx.store.db.get('SELECT 1 x FROM attendance WHERE assignment_id=?', id)) throw new AppError('CONFLICT', 'This person already clocked in on this shift; it stays on record.');
  ctx.store.update('shift_assignments', id, { is_cancelled: 1 });
  audit(ctx, 'shift.unassign', 'shift_assignments', id, { user_id: a.user_id, date: a.work_date });
  return { ok: true };
}

// ---------------------------------------------------------------- clock in / out
function openRecord(ctx: Ctx, userId: string) { return ctx.store.db.get<any>("SELECT * FROM attendance WHERE user_id=? AND status='open' ORDER BY clock_in_at DESC", userId); }
/** Picks the rostered shift for this clock-in: a continuous stretch that is running (or about to start), else today's shift closest to now (an overnight shift that started yesterday counts too). */
function matchAssignment(ctx: Ctx, userId: string, today: string) {
  const rows = ctx.store.db.all<any>(`SELECT a.id, a.work_date, a.ends_at, s.name, s.start_time, s.end_time, s.grace_minutes, s.duration_unit,
      (SELECT COUNT(*) FROM attendance t WHERE t.assignment_id=a.id) AS used FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.user_id=? AND a.is_cancelled=0 AND
      ((s.duration_unit IS NULL AND a.work_date IN (?,?)) OR (s.duration_unit IS NOT NULL AND a.work_date<=? AND substr(a.ends_at,1,10)>=?))`, userId, today, addDays(today, -1), addDays(today, 1), today);
  const nowD = new Date();
  const stretch = rows.filter((r) => r.duration_unit && nowD.getTime() >= parseLocal(r.work_date, r.start_time).getTime() - 4 * 3600000 && nowD < parseLocalIso(r.ends_at))
    .sort((x, y) => Math.abs(+parseLocal(x.work_date, x.start_time) - +nowD) - Math.abs(+parseLocal(y.work_date, y.start_time) - +nowD));
  if (stretch.length) return stretch[0]; // breaks inside a stretch re-use it: several clock-ins can belong to the same assignment
  const n = nowHM();
  const fit = rows.filter((r) => !r.duration_unit && !r.used && ((r.work_date === today) || mins(r.end_time) < mins(r.start_time))); // yesterday's only if it runs overnight
  fit.sort((a, b) => Math.abs(mins(a.start_time) - n - (a.work_date === today ? 0 : -1440)) - Math.abs(mins(b.start_time) - n - (b.work_date === today ? 0 : -1440)));
  return fit[0] ?? null;
}
export function myStatus(ctx: Ctx) {
  requirePerm(ctx, 'attendance.clock');
  const today = localDate();
  const open = openRecord(ctx, ctx.user.id);
  const todays = ctx.store.db.all('SELECT * FROM attendance WHERE user_id=? AND work_date=? ORDER BY clock_in_at', ctx.user.id, today);
  const next = ctx.store.db.all(`SELECT a.work_date, a.ends_at, s.name, s.start_time, s.end_time, s.duration_unit FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.user_id=? AND a.is_cancelled=0 AND (a.work_date>=? OR substr(a.ends_at,1,10)>=?) ORDER BY a.work_date, s.start_time LIMIT 5`, ctx.user.id, today, today);
  return { open, today: todays, upcoming: next, now: new Date().toISOString() };
}
export function clockIn(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.clock');
  const d = parse(z.object({ note: z.string().max(160).optional().nullable(), idempotency_key: z.string().min(8) }).default({ idempotency_key: 'x'.repeat(8) }), input);
  return ctx.store.db.tx(() => {
    const dup = ctx.store.db.get('SELECT * FROM attendance WHERE idempotency_key=?', d.idempotency_key);
    if (dup) return dup;
    if (openRecord(ctx, ctx.user.id)) throw new AppError('CONFLICT', 'You are already clocked in. Clock out first.');
    const today = localDate(), now = new Date();
    const a = matchAssignment(ctx, ctx.user.id, today);
    let late = 0;
    if (a?.duration_unit) { if (!a.used) late = Math.max(0, Math.round((now.getTime() - parseLocal(a.work_date, a.start_time).getTime()) / 60000) - a.grace_minutes); } // lateness counts once, at the start of the stretch
    else if (a) { const diff = nowHM(now) - mins(a.start_time) + (a.work_date === today ? 0 : 1440); late = Math.max(0, diff - a.grace_minutes); if (late > 12 * 60) late = 0; }
    const row = ctx.store.insert('attendance', { user_id: ctx.user.id, work_date: a?.work_date ?? today, assignment_id: a?.id ?? null, shift_name: a?.name ?? null, scheduled_start: a?.start_time ?? null, scheduled_end: a?.duration_unit ? a.ends_at.slice(11) : a?.end_time ?? null,
      clock_in_at: now.toISOString(), clock_out_at: null, late_minutes: late, worked_minutes: 0, status: 'open', note: d.note ?? null, adjusted_by: null, adjust_reason: null, idempotency_key: d.idempotency_key });
    audit(ctx, 'attendance.clock_in', 'attendance', row.id, { shift: a?.name ?? 'unscheduled', late_minutes: late });
    return row;
  });
}
export function clockOut(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.clock');
  const d = parse(z.object({ note: z.string().max(160).optional().nullable() }).default({}), input);
  return ctx.store.db.tx(() => {
    const o = openRecord(ctx, ctx.user.id);
    if (!o) throw new AppError('CONFLICT', 'You are not clocked in.');
    const now = new Date();
    const worked = Math.max(0, Math.round((now.getTime() - new Date(o.clock_in_at).getTime()) / 60000));
    const row = ctx.store.update('attendance', o.id, { clock_out_at: now.toISOString(), worked_minutes: worked, status: 'closed', note: d.note ? (o.note ? `${o.note} | ${d.note}` : d.note) : o.note });
    audit(ctx, 'attendance.clock_out', 'attendance', o.id, { worked_minutes: worked });
    return row;
  });
}

// ---------------------------------------------------------------- monitoring (owner / manager)
const SQL = `SELECT t.*, u.full_name, u.role, u.username, u.avatar FROM attendance t JOIN users u ON u.id=t.user_id`;
export function listAttendance(ctx: Ctx, f: { from?: string; to?: string; user_id?: string; late_only?: boolean; open_only?: boolean } = {}) {
  requireAny(ctx, ['attendance.view', 'attendance.manage', 'attendance.clock']);
  const from = f.from ?? addDays(localDate(), -13), to = f.to ?? localDate();
  const all = canSeeAll(ctx);
  return ctx.store.db.all(`${SQL} WHERE t.work_date BETWEEN ? AND ? ORDER BY t.clock_in_at DESC LIMIT 2000`, from, to)
    .filter((r: any) => (all ? !f.user_id || r.user_id === f.user_id : r.user_id === ctx.user.id) && (!f.late_only || r.late_minutes > 0) && (!f.open_only || r.status === 'open'))
    .map((r: any) => { const { avatar, ...rest } = r; return { ...rest, has_avatar: !!avatar, worked_minutes: r.status === 'open' ? Math.max(0, Math.round((Date.now() - new Date(r.clock_in_at).getTime()) / 60000)) : r.worked_minutes }; });
}
/** Live board for today: everyone rostered or clocked in, with who is on duty, late, absent or not yet due. */
export function todayBoard(ctx: Ctx) {
  requireAny(ctx, ['attendance.view', 'attendance.manage']);
  const today = localDate(), n = nowHM();
  const staff = ctx.store.db.all<any>('SELECT id, full_name, role, avatar, job_title FROM users WHERE is_active=1 ORDER BY full_name COLLATE NOCASE');
  const ros = ctx.store.db.all<any>(`SELECT a.id, a.user_id, a.work_date, a.ends_at, s.name, s.start_time, s.end_time, s.grace_minutes, s.duration_unit FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.is_cancelled=0 AND ((s.duration_unit IS NULL AND a.work_date=?) OR (s.duration_unit IS NOT NULL AND a.work_date<=? AND substr(a.ends_at,1,10)>=?))`, today, today, today);
  const stretchIds = ros.filter((r) => r.duration_unit).map((r) => r.id);
  const att = ctx.store.db.all<any>('SELECT * FROM attendance WHERE work_date=? OR status=\'open\'', today).concat(stretchIds.length ? ctx.store.db.all<any>(`SELECT * FROM attendance WHERE assignment_id IN (${stretchIds.map(() => '?').join(',')}) AND work_date<>? AND status<>'open'`, ...stretchIds, today) : []);
  const nowD = new Date();
  const rows = staff.map((u) => {
    const mine = att.filter((a) => a.user_id === u.id); const open = mine.find((a) => a.status === 'open'); const shifts = ros.filter((r) => r.user_id === u.id);
    let state: 'on_duty' | 'late' | 'completed' | 'absent' | 'upcoming' | 'off' = 'off';
    if (open) state = open.late_minutes > 0 ? 'late' : 'on_duty';
    else if (mine.length) state = 'completed';
    else if (shifts.length) { const stretch = shifts.filter((s) => s.duration_unit), daily = shifts.filter((s) => !s.duration_unit);
      state = stretch.some((s) => nowD.getTime() > parseLocal(s.work_date, s.start_time).getTime() + s.grace_minutes * 60000) ? 'absent'
        : daily.length && daily.some((s) => n > mins(s.start_time) + s.grace_minutes && mins(s.end_time) > mins(s.start_time) && n < mins(s.end_time)) ? 'absent' : daily.length && daily.every((s) => mins(s.end_time) > mins(s.start_time) && n >= mins(s.end_time)) ? 'absent' : 'upcoming'; }
    return { user_id: u.id, full_name: u.full_name, role: u.role, job_title: u.job_title, has_avatar: !!u.avatar, state, shifts: shifts.map((s) => (s.duration_unit ? `${s.name} until ${s.ends_at.replace('T', ' ')}` : `${s.name} ${s.start_time}–${s.end_time}`)), clock_in_at: open?.clock_in_at ?? mine[0]?.clock_in_at ?? null, clock_out_at: !open ? mine[mine.length - 1]?.clock_out_at ?? null : null, late_minutes: mine.reduce((s, a) => s + a.late_minutes, 0) };
  });
  const count = (k: string) => rows.filter((r) => r.state === k).length;
  return { date: today, rows, on_duty: count('on_duty') + count('late'), late: count('late'), absent: count('absent'), completed: count('completed'), upcoming: count('upcoming') };
}
/** Hours worked, days present and lateness per person over a period. */
export function summary(ctx: Ctx, f: { from?: string; to?: string } = {}) {
  requireAny(ctx, ['attendance.view', 'attendance.manage']);
  const from = f.from ?? addDays(localDate(), -29), to = f.to ?? localDate();
  const rows = ctx.store.db.all<any>(`SELECT u.id, u.full_name, u.role, COUNT(t.id) AS shifts, COALESCE(SUM(t.worked_minutes),0) AS minutes, COALESCE(SUM(CASE WHEN t.late_minutes>0 THEN 1 ELSE 0 END),0) AS late_count, COALESCE(SUM(t.late_minutes),0) AS late_minutes
    FROM users u LEFT JOIN attendance t ON t.user_id=u.id AND t.work_date BETWEEN ? AND ? AND t.status='closed' WHERE u.is_active=1 GROUP BY u.id ORDER BY u.full_name COLLATE NOCASE`, from, to);
  const today = localDate();
  const missed = ctx.store.db.all<any>(`SELECT a.user_id, COUNT(*) n FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.is_cancelled=0 AND a.work_date BETWEEN ? AND ? AND ((s.duration_unit IS NULL AND a.work_date<?) OR (s.duration_unit IS NOT NULL AND substr(a.ends_at,1,10)<?)) AND NOT EXISTS (SELECT 1 FROM attendance t WHERE t.assignment_id=a.id) GROUP BY a.user_id`, from, to, today, today);
  // days present: every calendar day a clock record touches (a 48-hour stretch counts both days)
  const touched = new Map<string, Set<string>>();
  for (const t of ctx.store.db.all<any>("SELECT user_id, work_date, clock_in_at, clock_out_at FROM attendance WHERE work_date BETWEEN ? AND ? AND status='closed'", from, to)) {
    const set = touched.get(t.user_id) ?? new Set<string>(); const first = fmtLocal(new Date(t.clock_in_at)).slice(0, 10), last = fmtLocal(new Date(t.clock_out_at ?? t.clock_in_at)).slice(0, 10);
    for (let d = first, i = 0; d <= last && i < 70; d = addDays(d, 1), i++) set.add(d); set.add(t.work_date); touched.set(t.user_id, set);
  }
  const m = new Map(missed.map((r) => [r.user_id, r.n]));
  return { from, to, rows: rows.map((r) => ({ ...r, days: touched.get(r.id)?.size ?? 0, hours: Math.round((r.minutes / 60) * 10) / 10, missed_shifts: m.get(r.id) ?? 0 })) };
}
/** A manager corrects a forgotten clock-out or wrong time. Original values are kept in the audit trail. */
export function correctAttendance(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'attendance.manage');
  const d = parse(z.object({ id: z.string(), clock_in_at: z.string().datetime().optional(), clock_out_at: z.string().datetime().optional().nullable(), reason: z.string().trim().min(3).max(200) }), input);
  const a = ctx.store.find('attendance', d.id);
  if (!a) throw new AppError('NOT_FOUND', 'Attendance record not found.');
  const inAt = d.clock_in_at ?? a.clock_in_at, outAt = d.clock_out_at === undefined ? a.clock_out_at : d.clock_out_at;
  if (outAt && new Date(outAt) <= new Date(inAt)) throw new AppError('VALIDATION', 'Clock-out must be after clock-in.');
  if (new Date(inAt).getTime() > Date.now() + 60000 || (outAt && new Date(outAt).getTime() > Date.now() + 60000)) throw new AppError('VALIDATION', 'Times cannot be in the future.');
  let limitH = 24; // an ordinary shift is at most a day; a continuous stretch may last as long as it was rostered, plus half a day of overrun
  if (a.assignment_id) { const as = ctx.store.db.get<any>('SELECT a.work_date, a.ends_at, s.start_time FROM shift_assignments a JOIN shifts s ON s.id=a.shift_id WHERE a.id=?', a.assignment_id); if (as?.ends_at) limitH = Math.ceil((+parseLocalIso(as.ends_at) - +parseLocal(as.work_date, as.start_time)) / 3600000) + 12; }
  if (outAt && new Date(outAt).getTime() - new Date(inAt).getTime() > limitH * 3600000) throw new AppError('VALIDATION', limitH > 24 ? `A record on this shift cannot be longer than ${limitH} hours.` : 'A shift cannot be longer than 24 hours.');
  const worked = outAt ? Math.round((new Date(outAt).getTime() - new Date(inAt).getTime()) / 60000) : 0;
  const row = ctx.store.update('attendance', a.id, { clock_in_at: inAt, clock_out_at: outAt, status: outAt ? 'closed' : 'open', worked_minutes: worked, adjusted_by: ctx.user.id, adjust_reason: d.reason });
  audit(ctx, 'attendance.correct', 'attendance', a.id, { user_id: a.user_id, before: { in: a.clock_in_at, out: a.clock_out_at }, after: { in: inAt, out: outAt }, reason: d.reason });
  return row;
}
