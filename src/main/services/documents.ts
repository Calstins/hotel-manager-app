import type { Ctx } from '../core/context';
import { requirePerm, requireAny } from '../core/guard';
import { AppError } from '../core/errors';
import { getSettings } from './settings';
import { getInvoice } from './billing';
import { getReservation } from './reservations';
import { getOrder } from './pos';
import { runReport } from './reports';
import { audit } from './audit';
import { hotelFrom, invoiceDoc, receiptDoc, reservationDoc, reportDoc, posReceiptDoc, ticketDoc, type Paper } from '../print/templates';

export const asPaper = (p: unknown): Paper | undefined => (p === 'a4' || p === 'thermal80' ? p : undefined);
const paperOf = (s: Record<string, string>, key: string): Paper => (s[key] === 'a4' ? 'a4' : 'thermal80');

export function invoice(ctx: Ctx, id: string, paperIn?: unknown) {
  const paper = asPaper(paperIn);
  requirePerm(ctx, 'billing.invoice');
  const s = getSettings(ctx.store); const inv = getInvoice(ctx, id);
  audit(ctx, 'document.invoice', 'invoices', id);
  return { ref: { ch: 'documents.invoice', args: [id] }, title: `Invoice ${inv.number}`, paper: paper ?? paperOf(s, 'paper_invoice'), html: invoiceDoc(hotelFrom(s), inv, paper ?? paperOf(s, 'paper_invoice')) };
}
export function receipt(ctx: Ctx, paymentId: string, paperIn?: unknown) {
  const paper = asPaper(paperIn);
  requireAny(ctx, ['billing.invoice', 'billing.record_payment']);
  const p = ctx.store.db.get('SELECT p.*, u.full_name AS received_by_name FROM payments p JOIN users u ON u.id=p.received_by WHERE p.id=?', paymentId);
  if (!p) throw new AppError('NOT_FOUND', 'Payment not found.');
  if (!p.invoice_id) { // POS payment → order receipt
    const o = getOrder(ctx, p.order_id); const s = getSettings(ctx.store);
    return { ref: { ch: 'documents.receipt', args: [paymentId] }, title: `Receipt ${o.number}`, paper: paper ?? paperOf(s, 'paper_receipt'), html: posReceiptDoc(hotelFrom(s), o, paper ?? paperOf(s, 'paper_receipt')) };
  }
  const s = getSettings(ctx.store); const inv = getInvoice(ctx, p.invoice_id); const pp = paper ?? paperOf(s, 'paper_receipt');
  audit(ctx, 'document.receipt', 'payments', paymentId);
  return { ref: { ch: 'documents.receipt', args: [paymentId] }, title: `Receipt ${p.reference}`, paper: pp, html: receiptDoc(hotelFrom(s), p, inv, pp) };
}
export function reservation(ctx: Ctx, id: string, paperIn?: unknown) {
  const paper = asPaper(paperIn) ?? 'a4';
  const s = getSettings(ctx.store);
  return { ref: { ch: 'documents.reservation', args: [id] }, title: 'Reservation confirmation', paper, html: reservationDoc(hotelFrom(s), getReservation(ctx, id), paper) };
}
export function report(ctx: Ctx, input: unknown) {
  const r = runReport(ctx, input); const s = getSettings(ctx.store);
  audit(ctx, 'document.report', 'reports', undefined, { type: r.type, from: r.from, to: r.to });
  return { title: r.title, paper: 'a4' as Paper, html: reportDoc(hotelFrom(s), r, ctx.user.full_name), report: r };
}
export function posReceipt(ctx: Ctx, orderId: string, paperIn?: unknown) {
  const s = getSettings(ctx.store); const o = getOrder(ctx, orderId); const paper = asPaper(paperIn) ?? paperOf(s, 'paper_receipt');
  return { ref: { ch: 'documents.posReceipt', args: [orderId] }, title: `Receipt ${o.number}`, paper, html: posReceiptDoc(hotelFrom(s), o, paper) };
}
export function ticket(ctx: Ctx, orderId: string, station: 'kitchen' | 'bar', paperIn?: unknown) {
  const s = getSettings(ctx.store); const o = getOrder(ctx, orderId);
  const items = o.items.filter((i: any) => i.station === station && ['sent', 'preparing'].includes(i.status));
  const paper = asPaper(paperIn) ?? paperOf(s, 'paper_kitchen');
  return { ref: { ch: 'documents.ticket', args: [orderId, station] }, title: `${station} ticket ${o.number}`, paper, html: ticketDoc(hotelFrom(s), o, station, items, paper) };
}
