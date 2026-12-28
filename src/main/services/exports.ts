import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { getSettings } from './settings';
import { runReport, type Report } from './reports';
import { hotelFrom, reportsBundleDoc } from '../print/templates';
import { csvStringify, xlsxBuild, type Cell, type SheetData } from '../core/sheet-codec';
import { localDate, startOfMonth } from '@shared/dates';
import { ROLES } from '@shared/permissions';
import { toFile, XLSX_MIME, type FileOut } from './sheets';

const BundleInput = z.object({ types: z.array(z.string()).min(1, 'Choose at least one report.').max(20), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), location_id: z.string().optional() });
const ATTENDANCE_TYPES = ['attendance_summary', 'attendance', 'shift_roster'];

/** Runs several reports for the same period. A section the user may not open stops the whole request, so nothing is silently left out. */
export function runBundle(ctx: Ctx, input: unknown): { reports: Report[]; from: string; to: string } {
  const d = parse(BundleInput, input); const types = [...new Set(d.types)];
  const from = d.from ?? startOfMonth(localDate()), to = d.to ?? localDate();
  const reports = types.map((type) => runReport(ctx, { type, from, to, location_id: d.location_id }));
  return { reports, from, to };
}
const stamp = (d = new Date()) => d.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' });
const whoIs = (ctx: Ctx) => ({ by: ctx.user.full_name, role: ROLES[ctx.user.role] ?? ctx.user.role });
const safe = (s: string) => s.replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '-');

function pdfDoc(ctx: Ctx, input: unknown, title?: string, action = 'document.report_pdf') {
  const { reports, from, to } = runBundle(ctx, input); const s = getSettings(ctx.store); const w = whoIs(ctx);
  audit(ctx, action, 'reports', undefined, { types: reports.map((r) => r.type), from, to });
  const name = reports.length === 1 ? reports[0].title : title ?? 'Management report';
  return { title: name, filename: `${safe(name)}_${from}_to_${to}`, paper: 'a4' as const, html: reportsBundleDoc(hotelFrom(s), reports, { ...w, at: stamp(), from, to, title }), reports };
}
/** One PDF with the company details, the person who downloaded it, and every chosen report. Owner and manager (or anyone given 'Download reports as PDF'). */
export function reportsPdf(ctx: Ctx, input: unknown) { requirePerm(ctx, 'reports.pdf'); return pdfDoc(ctx, input); }

function sheetsFor(ctx: Ctx, reports: Report[], from: string, to: string): SheetData[] {
  const s = getSettings(ctx.store); const w = whoIs(ctx); const used = new Set<string>();
  const about: Cell[][] = [['Report', 'Details'], ['Company', s.hotel_name], ['Address', [s.hotel_address, s.hotel_city, s.hotel_state, s.hotel_country].filter(Boolean).join(', ')], ['Phone', [s.hotel_phone, s.hotel_phone2].filter(Boolean).join(' / ')], ['Email', s.hotel_email], ['Tax ID', s.tax_id],
    ['Period', `${from} to ${to}`], ['Sections', reports.map((r) => r.title).join(', ')], ['Downloaded by', `${w.by} (${w.role})`], ['Downloaded on', stamp()]];
  const sheets: SheetData[] = [{ name: 'About', rows: about, widths: [18, 70] }];
  for (const r of reports) {
    let name = r.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || r.type; for (let i = 2; used.has(name.toLowerCase()); i++) name = `${name.slice(0, 26)} ${i}`; used.add(name.toLowerCase());
    const rows: Cell[][] = [r.columns.map((c) => (c.type === 'money' ? `${c.label} (₦)` : c.label)), ...r.rows.map((row) => r.columns.map((c) => { const v = row[c.key]; return c.type === 'money' ? (v == null ? '' : Number(v) / 100) : v ?? ''; }))];
    if (r.summary.length) { rows.push([], ...r.summary.map((x) => [x.label, x.value])); }
    sheets.push({ name, rows });
  }
  return sheets;
}
/** Spreadsheet of one or more reports (one sheet each). Owner only. */
export function reportsSpreadsheet(ctx: Ctx, input: unknown, fmt: 'xlsx' | 'csv' = 'xlsx'): FileOut {
  if (ctx.user.role !== 'owner') throw new AppError('FORBIDDEN', 'Only the owner can export reports to a spreadsheet.');
  const { reports, from, to } = runBundle(ctx, input); audit(ctx, 'data.export', 'reports', undefined, { types: reports.map((r) => r.type), from, to, format: fmt });
  const base = `${safe(reports.length === 1 ? reports[0].title : 'Reports')}_${from}_to_${to}`;
  if (fmt === 'csv') return toFile(base + '.csv', csvStringify(sheetsFor(ctx, reports, from, to).slice(1).flatMap((s, i) => [...(i ? [[]] : []), [reports[i].title], ...s.rows])), 'text/csv');
  return toFile(base + '.xlsx', xlsxBuild(sheetsFor(ctx, reports, from, to)), XLSX_MIME);
}

/** Staff report for owner and manager: hours and lateness per person, every clock record, and the shift roster. */
export function attendanceReport(ctx: Ctx, input: unknown, format: 'xlsx' | 'pdf' = 'xlsx') {
  requirePerm(ctx, 'attendance.export');
  const d = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), input);
  const bundleIn = { types: ATTENDANCE_TYPES, from: d.from, to: d.to };
  if (format === 'pdf') return { kind: 'pdf' as const, ...pdfDoc(ctx, bundleIn, 'Staff attendance report', 'document.attendance_pdf') };
  const { reports, from, to } = runBundle(ctx, bundleIn); audit(ctx, 'data.export', 'attendance', undefined, { from, to, format });
  return { kind: 'file' as const, file: toFile(`Staff-attendance_${from}_to_${to}.xlsx`, xlsxBuild(sheetsFor(ctx, reports, from, to)), XLSX_MIME) };
}
