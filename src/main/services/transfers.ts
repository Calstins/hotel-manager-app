import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { shortCode } from '../core/ids';
import { allowedLocationIds, balance, canAccessLocation, docNumber, fromMilli, postMovement, requireLocation, toBaseMilli } from './inventory';

/**
 * Stock requests and transfers – one document, one workflow:
 *   draft → pending_approval → approved | partially_approved | rejected → issued → partially_received → received   (or cancelled)
 * RULES: a request moves no stock. Approval moves no stock. Stock leaves the warehouse only when it is ISSUED, and reaches the outlet only when
 * the outlet CONFIRMS RECEIPT. Anything not received is recorded as a discrepancy or returned to the warehouse – never silently lost.
 */
export const TRANSFER_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', pending_approval: 'Pending approval', approved: 'Approved', partially_approved: 'Partially approved', rejected: 'Rejected', issued: 'Issued',
  partially_received: 'Partially received', received: 'Received', cancelled: 'Cancelled',
};
const OPEN_STATES = ['draft', 'pending_approval', 'approved', 'partially_approved', 'issued', 'partially_received'];

const base = `SELECT t.*, s.name AS source_name, d.name AS dest_name, r.full_name AS requested_by_name, rv.full_name AS reviewed_by_name, iu.full_name AS issued_by_name,
  (SELECT COUNT(*) FROM stock_transfer_items i WHERE i.transfer_id=t.id AND i.is_removed=0) AS item_count FROM stock_transfers t JOIN locations s ON s.id=t.source_id JOIN locations d ON d.id=t.dest_id
  JOIN users r ON r.id=t.requested_by LEFT JOIN users rv ON rv.id=t.reviewed_by LEFT JOIN users iu ON iu.id=t.issued_by`;

function visible(ctx: Ctx, t: { source_id: string; dest_id: string }) { return canAccessLocation(ctx, t.source_id) || canAccessLocation(ctx, t.dest_id); }
function mustSee(ctx: Ctx, id: string) {
  const t = ctx.store.db.get(`${base} WHERE t.id=?`, id);
  if (!t) throw new AppError('NOT_FOUND', 'Stock request not found.');
  if (!visible(ctx, t)) throw new AppError('FORBIDDEN', 'You do not have access to this request.');
  return t;
}

export function listTransfers(ctx: Ctx, f: { status?: string; location_id?: string; open_only?: boolean; q?: string } = {}) {
  requirePerm(ctx, 'inventory.view');
  const q = f.q?.trim().toLowerCase();
  return ctx.store.db.all(`${base} ORDER BY t.created_at DESC LIMIT 1000`)
    .filter((t: any) => visible(ctx, t) && (!f.status || t.status === f.status) && (!f.location_id || t.source_id === f.location_id || t.dest_id === f.location_id)
      && (!f.open_only || OPEN_STATES.includes(t.status)) && (!q || t.number.toLowerCase().includes(q)));
}
/** Same list for anyone who can raise, approve or receive stock (they may not hold inventory.view). */
export function myTransfers(ctx: Ctx, f: { status?: string; open_only?: boolean } = {}) {
  if (!ctx.perms.has('inventory.view') && !ctx.perms.has('stock.request') && !ctx.perms.has('stock.approve') && !ctx.perms.has('stock.receive')) requirePerm(ctx, 'stock.request');
  return ctx.store.db.all(`${base} ORDER BY t.created_at DESC LIMIT 1000`)
    .filter((t: any) => visible(ctx, t) && (!f.status || t.status === f.status) && (!f.open_only || OPEN_STATES.includes(t.status)));
}

export function getTransfer(ctx: Ctx, id: string) {
  if (!ctx.perms.has('inventory.view') && !ctx.perms.has('stock.request') && !ctx.perms.has('stock.approve') && !ctx.perms.has('stock.receive')) requirePerm(ctx, 'stock.request');
  const t = mustSee(ctx, id);
  const items = ctx.store.db.all(`SELECT i.*, p.name AS product_name, p.sku, u.abbr AS unit_abbr FROM stock_transfer_items i JOIN products p ON p.id=i.product_id JOIN units u ON u.id=p.unit_id WHERE i.transfer_id=? AND i.is_removed=0 ORDER BY p.name COLLATE NOCASE`, id)
    .map((i: any) => ({ ...i, in_transit_milli: Math.max(0, i.issued_milli - i.received_milli - i.discrepancy_milli - i.returned_milli),
      source_available_milli: canAccessLocation(ctx, t.source_id) ? balance(ctx.store, i.product_id, t.source_id) : null }));
  const receipts = ctx.store.db.all('SELECT r.*, u.full_name AS received_by_name FROM stock_receipts r JOIN users u ON u.id=r.received_by WHERE r.transfer_id=? ORDER BY r.receipt_at', id)
    .map((r: any) => ({ ...r, items: ctx.store.db.all('SELECT ri.*, p.name AS product_name FROM stock_receipt_items ri JOIN products p ON p.id=ri.product_id WHERE ri.receipt_id=?', r.id) }));
  const movements = ctx.store.db.all(`SELECT m.*, p.name AS product_name, l.name AS location_name FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN locations l ON l.id=m.location_id WHERE m.ref_type='transfer' AND m.ref_id=? ORDER BY m.moved_at, m.rowid`, id);
  return { ...t, status_label: TRANSFER_STATUS_LABEL[t.status], items, receipts, movements };
}

const Line = z.object({ product_id: z.string(), qty: z.number(), unit_id: z.string().optional().nullable(), note: z.string().max(120).optional().nullable() });
const NewTransfer = z.object({ id: z.string().optional(), source_id: z.string(), dest_id: z.string(), note: z.string().max(300).optional().nullable(), lines: z.array(Line).min(1, 'Add at least one item').max(200), submit: z.boolean().default(true) });

/** Create (or re-save a draft of) a stock request from an outlet. Moves no stock. */
export function saveRequest(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stock.request');
  const d = parse(NewTransfer, input);
  const dest = requireLocation(ctx, d.dest_id);
  const src = ctx.store.find('locations', d.source_id);
  if (!src || !src.is_active) throw new AppError('NOT_FOUND', 'Supplying location not found.');
  if (d.source_id === d.dest_id) throw new AppError('VALIDATION', 'A request must go to a different location.');
  if (src.kind !== 'warehouse' && !ctx.perms.has('stock.approve')) throw new AppError('VALIDATION', 'Stock is requested from a warehouse.');
  if (dest.kind === 'warehouse' && !ctx.perms.has('stock.approve')) throw new AppError('VALIDATION', 'Choose the outlet that needs the stock as the destination.');
  const merged = new Map<string, { product_id: string; milli: number; note: string | null }>();
  for (const l of d.lines) {
    const p = ctx.store.find('products', l.product_id);
    if (!p || !p.is_active) throw new AppError('NOT_FOUND', 'An item on the request was not found.');
    const m = toBaseMilli(ctx.store, p.id, l.unit_id, l.qty, `Quantity of ${p.name}`);
    const cur = merged.get(p.id); merged.set(p.id, { product_id: p.id, milli: (cur?.milli ?? 0) + m, note: l.note ?? cur?.note ?? null });
  }
  return ctx.store.db.tx(() => {
    let t: any;
    if (d.id) {
      t = ctx.store.find('stock_transfers', d.id);
      if (!t) throw new AppError('NOT_FOUND', 'Stock request not found.');
      if (t.status !== 'draft') throw new AppError('CONFLICT', 'Only a draft can be edited.');
      if (t.requested_by !== ctx.user.id && !ctx.perms.has('stock.approve')) throw new AppError('FORBIDDEN', 'This draft belongs to someone else.');
      for (const it of ctx.store.db.all('SELECT * FROM stock_transfer_items WHERE transfer_id=?', t.id)) if (!merged.has(it.product_id) && !it.is_removed) ctx.store.update('stock_transfer_items', it.id, { is_removed: 1 }); // a draft never reached anyone: the line is hidden, nothing is deleted
      ctx.store.update('stock_transfers', t.id, { source_id: d.source_id, dest_id: d.dest_id, note: d.note ?? null });
    } else {
      t = ctx.store.insert('stock_transfers', { number: docNumber(ctx.store, 'TR'), source_id: d.source_id, dest_id: d.dest_id, status: 'draft', note: d.note ?? null, requested_by: ctx.user.id });
    }
    const existing = new Map(ctx.store.db.all('SELECT * FROM stock_transfer_items WHERE transfer_id=? ORDER BY created_at', t.id).map((i: any) => [i.product_id, i]));
    for (const m of merged.values()) {
      const cur = existing.get(m.product_id);
      if (cur) ctx.store.update('stock_transfer_items', cur.id, { requested_milli: m.milli, note: m.note, is_removed: 0 });
      else ctx.store.insert('stock_transfer_items', { transfer_id: t.id, product_id: m.product_id, requested_milli: m.milli, approved_milli: 0, issued_milli: 0, received_milli: 0, discrepancy_milli: 0, returned_milli: 0, unit_cost_kobo: 0, note: m.note, is_removed: 0 });
    }
    audit(ctx, d.id ? 'transfer.draft_update' : 'transfer.create', 'stock_transfers', t.id, { number: t.number, from: src.name, to: dest.name, lines: merged.size });
    if (d.submit) return submitRequest(ctx, t.id);
    return getTransfer(ctx, t.id);
  });
}
const liveItems = (ctx: Ctx, id: string) => ctx.store.db.all('SELECT * FROM stock_transfer_items WHERE transfer_id=? AND is_removed=0', id);

export function submitRequest(ctx: Ctx, id: string) {
  requirePerm(ctx, 'stock.request');
  const t = mustSee(ctx, id);
  if (t.status !== 'draft') throw new AppError('CONFLICT', 'This request was already submitted.');
  if (t.requested_by !== ctx.user.id && !ctx.perms.has('stock.approve')) throw new AppError('FORBIDDEN', 'This draft belongs to someone else.');
  return ctx.store.db.tx(() => {
    if (!liveItems(ctx, id).length) throw new AppError('VALIDATION', 'Add at least one item.');
    ctx.store.update('stock_transfers', id, { status: 'pending_approval', requested_at: new Date().toISOString() });
    audit(ctx, 'transfer.submit', 'stock_transfers', id, { number: t.number, to: t.dest_name, from: t.source_name });
    return getTransfer(ctx, id);
  });
}

/** Warehouse manager reviews each line: approve the full quantity, a smaller quantity, or none. Moves no stock. */
export function reviewRequest(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stock.approve');
  const d = parse(z.object({ id: z.string(), lines: z.array(z.object({ item_id: z.string(), approved_qty: z.number().min(0) })).optional(), reject_all: z.boolean().default(false), note: z.string().max(300).optional().nullable() }), input);
  const t = mustSee(ctx, d.id);
  if (t.status !== 'pending_approval') throw new AppError('CONFLICT', 'This request is not waiting for approval.');
  if (!canAccessLocation(ctx, t.source_id)) throw new AppError('FORBIDDEN', 'You are not assigned to the supplying warehouse.');
  return ctx.store.db.tx(() => {
    const items = liveItems(ctx, t.id);
    const want = new Map((d.lines ?? []).map((l) => [l.item_id, l.approved_qty]));
    let approvedAny = false, partial = false;
    const detail: unknown[] = [];
    for (const it of items) {
      let a = 0;
      if (!d.reject_all) {
        const q = want.has(it.id) ? want.get(it.id)! : fromMilli(it.requested_milli);
        a = q === 0 ? 0 : toBaseMilli(ctx.store, it.product_id, null, q, 'Approved quantity');
        if (a > it.requested_milli) throw new AppError('VALIDATION', 'You cannot approve more than was requested.');
      }
      if (a > 0) approvedAny = true;
      if (a !== it.requested_milli) partial = true;
      ctx.store.update('stock_transfer_items', it.id, { approved_milli: a, unit_cost_kobo: ctx.store.find('products', it.product_id)!.purchase_price_kobo });
      detail.push({ product_id: it.product_id, requested: fromMilli(it.requested_milli), approved: fromMilli(a) });
    }
    const status = !approvedAny ? 'rejected' : partial ? 'partially_approved' : 'approved';
    ctx.store.update('stock_transfers', t.id, { status, reviewed_by: ctx.user.id, reviewed_at: new Date().toISOString(), review_note: d.note ?? null });
    audit(ctx, `transfer.${status}`, 'stock_transfers', t.id, { number: t.number, location: t.source_name, note: d.note, lines: detail });
    return getTransfer(ctx, t.id);
  });
}

/** Goods physically leave the warehouse here – and only here. */
export function issueTransfer(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stock.approve');
  const d = parse(z.object({ id: z.string(), lines: z.array(z.object({ item_id: z.string(), issue_qty: z.number().min(0) })).optional(), idempotency_key: z.string().min(8) }), input);
  const t = mustSee(ctx, d.id);
  if (t.status === 'issued' && ctx.store.db.get("SELECT 1 x FROM stock_movements WHERE idempotency_key LIKE ?", `transfer:${t.id}:out:%`)) return getTransfer(ctx, t.id); // repeated click / replay: already issued
  if (!['approved', 'partially_approved'].includes(t.status)) throw new AppError('CONFLICT', 'Only an approved request can be issued.');
  if (!canAccessLocation(ctx, t.source_id)) throw new AppError('FORBIDDEN', 'You are not assigned to the supplying warehouse.');
  return ctx.store.db.tx(() => {
    const want = new Map((d.lines ?? []).map((l) => [l.item_id, l.issue_qty]));
    let any = false;
    for (const it of liveItems(ctx, t.id)) {
      const q = want.has(it.id) ? want.get(it.id)! : fromMilli(it.approved_milli);
      const m = q === 0 ? 0 : toBaseMilli(ctx.store, it.product_id, null, q, 'Issued quantity');
      if (m > it.approved_milli) throw new AppError('VALIDATION', 'You cannot issue more than was approved.');
      if (m === 0) continue;
      const cost = ctx.store.find('products', it.product_id)!.purchase_price_kobo;
      postMovement(ctx, { product_id: it.product_id, location_id: t.source_id, qty_milli: -m, type: 'transfer_out', unit_cost_kobo: cost, other_location_id: t.dest_id, ref_type: 'transfer', ref_id: t.id, reference_no: t.number,
        reason: `Issued to ${t.dest_name}`, idempotency_key: `transfer:${t.id}:out:${it.id}`, allowNegative: false });
      ctx.store.update('stock_transfer_items', it.id, { issued_milli: m, unit_cost_kobo: cost });
      any = true;
    }
    if (!any) throw new AppError('VALIDATION', 'Nothing to issue.');
    ctx.store.update('stock_transfers', t.id, { status: 'issued', issued_by: ctx.user.id, issued_at: new Date().toISOString() });
    audit(ctx, 'transfer.issue', 'stock_transfers', t.id, { number: t.number, from: t.source_name, to: t.dest_name });
    return getTransfer(ctx, t.id);
  });
}

/** The outlet confirms what actually arrived. Stock reaches the outlet only for what is confirmed; the rest is a recorded discrepancy. */
export function receiveTransfer(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stock.receive');
  const d = parse(z.object({ id: z.string(), lines: z.array(z.object({ item_id: z.string(), received_qty: z.number().min(0), discrepancy_qty: z.number().min(0).default(0), discrepancy_note: z.string().max(200).optional().nullable() })).min(1), note: z.string().max(300).optional().nullable(), idempotency_key: z.string().min(8) }), input);
  const t = mustSee(ctx, d.id);
  const dup = ctx.store.db.get('SELECT 1 x FROM stock_receipts WHERE idempotency_key=?', d.idempotency_key);
  if (dup) return getTransfer(ctx, t.id);
  if (!['issued', 'partially_received'].includes(t.status)) throw new AppError('CONFLICT', 'This transfer has no goods waiting to be received.');
  requireLocation(ctx, t.dest_id);
  return ctx.store.db.tx(() => {
    const rec = ctx.store.insert('stock_receipts', { number: docNumber(ctx.store, 'RCV'), transfer_id: t.id, received_by: ctx.user.id, receipt_at: new Date().toISOString(), note: d.note ?? null, idempotency_key: d.idempotency_key });
    let touched = 0;
    for (const l of d.lines) {
      const it = ctx.store.find('stock_transfer_items', l.item_id);
      if (!it || it.transfer_id !== t.id) throw new AppError('NOT_FOUND', 'A line does not belong to this transfer.');
      const got = l.received_qty === 0 ? 0 : toBaseMilli(ctx.store, it.product_id, null, l.received_qty, 'Received quantity');
      const dis = l.discrepancy_qty === 0 ? 0 : toBaseMilli(ctx.store, it.product_id, null, l.discrepancy_qty, 'Discrepancy quantity');
      if (got === 0 && dis === 0) continue;
      const outstanding = it.issued_milli - it.received_milli - it.discrepancy_milli - it.returned_milli;
      if (got + dis > outstanding) throw new AppError('VALIDATION', `More than was issued: only ${fromMilli(outstanding)} of this item is still to be received.`);
      if (dis > 0 && !(l.discrepancy_note ?? '').trim()) throw new AppError('VALIDATION', 'Explain the discrepancy (missing or damaged on arrival).');
      const key = `transfer:${t.id}:in:${rec.id}:${it.id}`;
      if (got > 0) postMovement(ctx, { product_id: it.product_id, location_id: t.dest_id, qty_milli: got, type: 'transfer_in', unit_cost_kobo: it.unit_cost_kobo, other_location_id: t.source_id, ref_type: 'transfer', ref_id: t.id, reference_no: t.number, reason: `Received from ${t.source_name}`, idempotency_key: key });
      if (dis > 0) { // the goods left the warehouse but never became usable stock: show it as a loss at the receiving outlet (in, then out) so valuation reports stay honest
        postMovement(ctx, { product_id: it.product_id, location_id: t.dest_id, qty_milli: dis, type: 'transfer_in', unit_cost_kobo: it.unit_cost_kobo, other_location_id: t.source_id, ref_type: 'transfer', ref_id: t.id, reference_no: t.number, reason: 'Arrived with discrepancy', idempotency_key: key + ':d1' });
        postMovement(ctx, { product_id: it.product_id, location_id: t.dest_id, qty_milli: -dis, type: 'missing', unit_cost_kobo: it.unit_cost_kobo, ref_type: 'transfer', ref_id: t.id, reference_no: t.number, reason: `Discrepancy: ${l.discrepancy_note}`, idempotency_key: key + ':d2' });
      }
      ctx.store.insert('stock_receipt_items', { receipt_id: rec.id, transfer_item_id: it.id, product_id: it.product_id, received_milli: got, discrepancy_milli: dis, discrepancy_note: l.discrepancy_note ?? null });
      ctx.store.update('stock_transfer_items', it.id, { received_milli: it.received_milli + got, discrepancy_milli: it.discrepancy_milli + dis });
      touched++;
    }
    if (!touched) throw new AppError('VALIDATION', 'Enter the quantities that arrived.');
    const done = liveItems(ctx, t.id).filter((i: any) => i.issued_milli > 0).every((i: any) => i.received_milli + i.discrepancy_milli + i.returned_milli >= i.issued_milli);
    ctx.store.update('stock_transfers', t.id, { status: done ? 'received' : 'partially_received' });
    audit(ctx, 'transfer.receive', 'stock_transfers', t.id, { number: t.number, receipt: rec.number, location: t.dest_name, complete: done });
    return getTransfer(ctx, t.id);
  });
}

/** Cancel a request. Before issue it only closes the paperwork. After issue (and before anything was received) the goods go back to the warehouse. */
export function cancelTransfer(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(200) }), input);
  const t = mustSee(ctx, d.id);
  if (!OPEN_STATES.includes(t.status)) throw new AppError('CONFLICT', 'This request is already closed.');
  const issued = ['issued', 'partially_received'].includes(t.status);
  const mine = t.requested_by === ctx.user.id && !issued && ctx.perms.has('stock.request');
  if (!mine) requirePerm(ctx, 'stock.approve');
  return ctx.store.db.tx(() => {
    if (issued) {
      if (liveItems(ctx, t.id).some((i: any) => i.received_milli + i.discrepancy_milli > 0)) throw new AppError('CONFLICT', 'Part of this transfer was already received. Use "Return remaining stock" instead.');
      returnOutstanding(ctx, t, `Transfer cancelled: ${d.reason}`);
    }
    ctx.store.update('stock_transfers', t.id, { status: 'cancelled', cancelled_by: ctx.user.id, cancelled_at: new Date().toISOString(), cancel_reason: d.reason });
    audit(ctx, 'transfer.cancel', 'stock_transfers', t.id, { number: t.number, reason: d.reason, was: t.status, stock_returned: issued });
    return getTransfer(ctx, t.id);
  });
}
/** Partly received transfer: the goods still in transit go back to the warehouse and the transfer is closed. */
export function returnRemaining(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'stock.approve');
  const d = parse(z.object({ id: z.string(), reason: z.string().trim().min(3).max(200) }), input);
  const t = mustSee(ctx, d.id);
  if (!['issued', 'partially_received'].includes(t.status)) throw new AppError('CONFLICT', 'There is nothing in transit.');
  return ctx.store.db.tx(() => {
    const n = returnOutstanding(ctx, t, `Remaining stock returned: ${d.reason}`);
    ctx.store.update('stock_transfers', t.id, { status: 'received' });
    audit(ctx, 'transfer.return_remaining', 'stock_transfers', t.id, { number: t.number, reason: d.reason, lines: n });
    return getTransfer(ctx, t.id);
  });
}
function returnOutstanding(ctx: Ctx, t: any, reason: string) {
  let n = 0;
  for (const it of liveItems(ctx, t.id)) {
    const out = it.issued_milli - it.received_milli - it.discrepancy_milli - it.returned_milli;
    if (out <= 0) continue;
    postMovement(ctx, { product_id: it.product_id, location_id: t.source_id, qty_milli: out, type: 'transfer_return', unit_cost_kobo: it.unit_cost_kobo, other_location_id: t.dest_id, ref_type: 'transfer', ref_id: t.id, reference_no: t.number, reason, idempotency_key: `transfer:${t.id}:ret:${it.id}` });
    ctx.store.update('stock_transfer_items', it.id, { returned_milli: it.returned_milli + out });
    n++;
  }
  return n;
}

/** Stock on its way: issued but not yet confirmed received. Counted in neither the warehouse nor the outlet. */
export function inTransit(ctx: Ctx) {
  const a = allowedLocationIds(ctx);
  return ctx.store.db.all(`SELECT t.id, t.number, t.status, s.name AS source_name, d.name AS dest_name, t.dest_id, t.source_id, p.name AS product_name, u.abbr AS unit_abbr, i.unit_cost_kobo,
      (i.issued_milli - i.received_milli - i.discrepancy_milli - i.returned_milli) AS qty_milli
    FROM stock_transfer_items i JOIN stock_transfers t ON t.id=i.transfer_id JOIN locations s ON s.id=t.source_id JOIN locations d ON d.id=t.dest_id JOIN products p ON p.id=i.product_id JOIN units u ON u.id=p.unit_id
    WHERE t.status IN ('issued','partially_received') AND (i.issued_milli - i.received_milli - i.discrepancy_milli - i.returned_milli) > 0`)
    .filter((r: any) => a === null || a.includes(r.source_id) || a.includes(r.dest_id));
}
export const newKey = () => `k-${shortCode(10)}-${Date.now()}`;
