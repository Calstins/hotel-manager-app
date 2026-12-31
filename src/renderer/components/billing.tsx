import { useRef, useState } from 'react';
import { Printer, Plus, Percent, Receipt, Undo2, Ban, Wallet, Gift } from 'lucide-react';
import { api, newKey } from '@/lib/api';
import { useQuery } from '@/lib/hooks';
import { naira, dt, METHOD_LABEL } from '@/lib/format';
import { useAction, useAuth, useAuthorized, useDialogs } from '@/lib/providers';
import { Button, DataTable, Field, Input, Modal, Select, Spinner, StatusBadge, ErrorBox } from './ui';
import { MoneyInput, moneyToKobo, koboToInput } from './pickers';
import { LoyaltyOfferDialog } from './Loyalty';

export function PaymentDialog({ invoice, open, onClose, onDone, defaultAmount }: { invoice: any; open: boolean; onClose: () => void; onDone: (p: any) => void; defaultAmount?: number }) {
  const { run, busy } = useAction(); const dialogs = useDialogs();
  const key = useRef(newKey()); const [method, setMethod] = useState('cash'); const [amt, setAmt] = useState(koboToInput(defaultAmount ?? invoice.balance_kobo)); const [note, setNote] = useState('');
  const kobo = moneyToKobo(amt); const bad = kobo == null || kobo <= 0 || kobo > invoice.balance_kobo;
  const submit = async () => {
    const p = await run(() => api('billing.pay', { invoice_id: invoice.id, method, amount_kobo: kobo, idempotency_key: key.current, note: note || null }), 'Payment recorded.');
    if (p) { onDone(p); onClose(); if (await dialogs.confirm({ title: 'Print receipt?', message: 'Payment saved. Print or preview the receipt now?', confirmLabel: 'Show receipt' })) { const d = await api('documents.receipt', p.id); dialogs.showDoc(d); } }
  };
  return (<Modal open={open} onClose={onClose} title="Record payment" description={`${invoice.number} · ${invoice.guest_name}`} width="max-w-md" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={bad} onClick={submit}><Wallet className="h-4 w-4" />Record payment</Button></>}>
    <div className="space-y-3"><div className="grid grid-cols-2 gap-2 rounded-md bg-ink-50 p-3 text-sm"><span className="text-ink-500">Total</span><span className="text-right tabular-nums">{naira(invoice.total_kobo)}</span><span className="text-ink-500">Paid so far</span><span className="text-right tabular-nums">{naira(invoice.paid_kobo)}</span><span className="font-semibold">Balance</span><span className="text-right font-semibold tabular-nums">{naira(invoice.balance_kobo)}</span></div>
      <Field label="Payment method"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <MoneyInput label="Amount" value={amt} onChange={setAmt} error={kobo != null && kobo > invoice.balance_kobo ? 'More than the outstanding balance' : null} />
      <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. transfer reference" /></Field></div></Modal>);
}

export function InvoiceModal({ invoiceId, open, onClose, onChanged }: { invoiceId: string | null; open: boolean; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth(); const dialogs = useDialogs(); const authz = useAuthorized(); const { run } = useAction();
  const q = useQuery(() => api('billing.invoice', invoiceId), [invoiceId, open], { enabled: open && !!invoiceId });
  const [refund, setRefund] = useState(false); const [pay, setPay] = useState(false); const [charge, setCharge] = useState(false); const [loyal, setLoyal] = useState(false); const inv = q.data;
  const reload = () => { void q.reload(); onChanged?.(); };
  const print = async (kind: 'invoice' | 'receipt', id: string) => { await run(async () => dialogs.showDoc(await api(kind === 'invoice' ? 'documents.invoice' : 'documents.receipt', id))); };
  const discount = async () => {
    const amt = await dialogs.prompt({ title: 'Apply discount', label: 'Discount amount (₦)', placeholder: '0.00' }); if (!amt) return; const kobo = moneyToKobo(amt); if (!kobo) return;
    const reason = await dialogs.prompt({ title: 'Reason for discount', label: 'Reason', minLength: 3 }); if (!reason) return;
    await run(() => authz((override) => api('billing.discount', { invoice_id: invoiceId, amount_kobo: kobo, reason, override })), 'Discount applied.'); reload();
  };
  const voidItem = async (it: any) => {
    const reason = await dialogs.prompt({ title: `Remove “${it.description}”`, label: 'Reason', minLength: 3 }); if (!reason) return;
    await run(() => authz((override) => api('billing.voidItem', { item_id: it.id, reason, override })), 'Charge removed.'); reload();
  };
  const reverse = async (p: any) => {
    const reason = await dialogs.prompt({ title: `Reverse payment ${p.reference}`, label: 'Reason for reversal', message: 'The payment stays in the records marked as reversed. Owner authorisation is required.', minLength: 3 }); if (!reason) return;
    await run(() => authz((override) => api('billing.reverse', { payment_id: p.id, reason, override })), 'Payment reversed.'); reload();
  };
  return (<>
    <Modal open={open} onClose={onClose} width="max-w-3xl" title={inv ? `Invoice ${inv.number}` : 'Invoice'} description={inv ? `${inv.guest_name}${inv.room_number ? ' · Room ' + inv.room_number : ''}` : undefined}
      footer={inv && <><Button variant="secondary" onClick={() => print('invoice', inv.id)}><Printer className="h-4 w-4" />Print invoice</Button>{can('billing.record_payment') && inv.balance_kobo < 0 && <Button variant="secondary" onClick={() => setRefund(true)}><Undo2 className="h-4 w-4" />Refund {naira(-inv.balance_kobo)}</Button>}{inv.status === 'open' && can('billing.record_payment') && inv.balance_kobo > 0 && <Button onClick={() => setPay(true)}><Wallet className="h-4 w-4" />Record payment</Button>}</>}>
      {q.loading && !inv ? <Spinner /> : q.error ? <ErrorBox message={q.error} onRetry={q.reload} /> : inv && (<div className="space-y-4">
        <div className="flex items-center justify-between"><StatusBadge status={inv.status} />
          {inv.status === 'open' && <div className="flex gap-2">{can('billing.invoice') && <Button size="sm" variant="secondary" onClick={() => setCharge(true)}><Plus className="h-4 w-4" />Add charge</Button>}{(can('billing.discount') || can('loyalty.apply')) && <Button size="sm" variant="secondary" onClick={discount}><Percent className="h-4 w-4" />Discount</Button>}{(can('loyalty.apply') || can('loyalty.manage')) && <Button size="sm" variant="secondary" onClick={() => setLoyal(true)}><Gift className="h-4 w-4" />Loyalty offer</Button>}</div>}</div>
        <DataTable dense paginate={false} rows={inv.items} rowKey={(r: any) => r.id} columns={[
          { key: 'd', header: 'Description', cell: (r: any) => <span className={r.status === 'void' ? 'text-ink-400 line-through' : ''}>{r.description}{r.status === 'void' && <em className="ml-2 text-xs no-underline">({r.void_reason})</em>}</span> },
          { key: 'q', header: 'Qty', align: 'right', cell: (r: any) => r.quantity }, { key: 'u', header: 'Unit', align: 'right', cell: (r: any) => naira(r.unit_kobo) }, { key: 'a', header: 'Amount', align: 'right', cell: (r: any) => <span className={r.status === 'void' ? 'text-ink-400 line-through' : ''}>{naira(r.amount_kobo)}</span> },
          { key: 'x', header: '', align: 'right', cell: (r: any) => r.status === 'active' && r.kind !== 'room' && inv.status === 'open' && can('billing.reverse') ? <button title="Remove" className="text-ink-400 hover:text-danger" onClick={() => voidItem(r)}><Ban className="h-4 w-4" /></button> : null },
        ]} />
        <div className="ml-auto w-64 space-y-1 text-sm"><Row l="Subtotal" v={naira(inv.gross_kobo)} />{inv.discount_kobo > 0 && <Row l="Discount" v={'-' + naira(inv.discount_kobo)} />}{inv.tax_kobo > 0 && <Row l="Tax" v={naira(inv.tax_kobo)} />}<Row l="Total" v={naira(inv.total_kobo)} bold /><Row l="Paid" v={naira(inv.paid_kobo)} /><Row l="Balance" v={naira(inv.balance_kobo)} bold /></div>
        <div><h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Payments</h4>
          <DataTable dense rows={inv.payments} rowKey={(r: any) => r.id} empty={<p className="rounded border border-dashed border-ink-200 p-3 text-center text-sm text-ink-500">No payments yet.</p>} columns={[
            { key: 'r', header: 'Reference', cell: (r: any) => <span className="font-mono text-xs">{r.reference}</span> }, { key: 'd', header: 'Date', cell: (r: any) => dt(r.paid_at) }, { key: 'm', header: 'Method', cell: (r: any) => METHOD_LABEL[r.method] }, { key: 's', header: 'By', cell: (r: any) => r.received_by_name },
            { key: 'a', header: 'Amount', align: 'right', cell: (r: any) => <span className={r.status === 'reversed' ? 'line-through text-ink-400' : ''}>{naira(r.amount_kobo)}</span> }, { key: 'st', header: '', cell: (r: any) => r.status === 'reversed' ? <StatusBadge status="reversed" /> : null },
            { key: 'x', header: '', align: 'right', cell: (r: any) => <div className="flex justify-end gap-2"><button title="Receipt" className="text-ink-400 hover:text-lagoon-700" onClick={() => print('receipt', r.id)}><Receipt className="h-4 w-4" /></button>{r.status === 'completed' && can('billing.reverse') && <button title="Reverse" className="text-ink-400 hover:text-danger" onClick={() => reverse(r)}><Undo2 className="h-4 w-4" /></button>}</div> },
          ]} />{inv.refunds?.length > 0 && <div className="mt-3"><h4 className="mb-1 text-sm font-semibold">Refunds</h4><DataTable dense rows={inv.refunds} rowKey={(r: any) => r.id} columns={[{ key: 'r', header: 'Reference', cell: (r: any) => r.reference }, { key: 'w', header: 'When', cell: (r: any) => dt(r.refunded_at) }, { key: 'm', header: 'Method', cell: (r: any) => METHOD_LABEL[r.method] ?? r.method }, { key: 'y', header: 'Reason', cell: (r: any) => r.reason }, { key: 'b', header: 'Approved by', cell: (r: any) => r.approved_by_name ?? r.refunded_by_name }, { key: 'a', header: 'Amount', align: 'right', cell: (r: any) => <span className="text-danger">-{naira(r.amount_kobo)}</span> }]} /></div>}</div></div>)}
    </Modal>
    {inv && loyal && <LoyaltyOfferDialog invoiceId={inv.id} onClose={() => setLoyal(false)} onApplied={reload} />}
    {inv && refund && <RefundDialog invoice={inv} onClose={() => setRefund(false)} onDone={reload} />}
    {inv && pay && <PaymentDialog invoice={inv} open onClose={() => setPay(false)} onDone={reload} />}
    {inv && charge && <ChargeDialog invoiceId={inv.id} onClose={() => setCharge(false)} onDone={reload} />}
  </>);
}
const Row = ({ l, v, bold }: { l: string; v: string; bold?: boolean }) => <div className={`flex justify-between ${bold ? 'border-t border-ink-200 pt-1 font-semibold' : ''}`}><span className="text-ink-500">{l}</span><span className="tabular-nums">{v}</span></div>;

function ChargeDialog({ invoiceId, onClose, onDone }: { invoiceId: string; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction(); const [d, setD] = useState(''); const [qty, setQty] = useState('1'); const [price, setPrice] = useState('');
  const unit = moneyToKobo(price); const ok = d.trim().length >= 2 && unit && unit > 0 && +qty >= 1;
  return (<Modal open onClose={onClose} title="Add charge" width="max-w-md" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!ok} onClick={async () => { const r = await run(() => api('billing.addCharge', { invoice_id: invoiceId, description: d, quantity: +qty, unit_kobo: unit }), 'Charge added.'); if (r) { onDone(); onClose(); } }}>Add charge</Button></>}>
    <div className="space-y-3"><Field label="Description"><Input autoFocus value={d} onChange={(e) => setD(e.target.value)} placeholder="e.g. Laundry, minibar, extra bed" /></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="Quantity"><Input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field><MoneyInput label="Unit price" value={price} onChange={setPrice} /></div></div></Modal>);
}

/** A discount agreed with the guest when the booking is made: a fixed amount or a percentage of the room charge. */
export interface DiscountState { on: boolean; kind: 'amount' | 'percent'; val: string; reason: string }
export const noDiscount: DiscountState = { on: false, kind: 'amount', val: '', reason: '' };
/** The discount in kobo for a room total, or null when what was typed is not valid. */
export function discountOf(d: DiscountState, total: number | null): number | null {
  if (!d.on) return 0; if (total == null) return null;
  if (d.kind === 'percent') { const p = parseFloat(d.val); if (!(p > 0 && p <= 100)) return null; return Math.round((total * Math.round(p * 100)) / 10000); }
  const k = d.val.trim() ? moneyToKobo(d.val) : null; return k != null && k > 0 && k <= total ? k : null;
}
export const discountValid = (d: DiscountState, total: number | null) => !d.on || (discountOf(d, total) != null && d.reason.trim().length >= 3);
/** What the server expects (percent is sent in hundredths of a percent). */
export function discountPayload(d: DiscountState, total: number | null, override?: { username: string; password: string; reason?: string }) {
  if (!d.on || discountOf(d, total) == null) return undefined;
  return { kind: d.kind, value: d.kind === 'percent' ? Math.round(parseFloat(d.val) * 100) : moneyToKobo(d.val)!, reason: d.reason.trim(), override };
}
export function DiscountFields({ value, onChange, total }: { value: DiscountState; onChange: (d: DiscountState) => void; total: number | null }) {
  const set = (p: Partial<DiscountState>) => onChange({ ...value, ...p }); const k = discountOf(value, total);
  return (<div className="rounded-md border border-ink-200 p-3">
    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={value.on} onChange={(e) => set({ on: e.target.checked })} /><Percent className="h-4 w-4" />Give a discount</label>
    {value.on && <div className="mt-3 space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <Field label="Type"><Select value={value.kind} onChange={(e) => set({ kind: e.target.value as any, val: '' })}><option value="amount">Fixed amount (₦)</option><option value="percent">Percentage (%)</option></Select></Field>
        <Field label={value.kind === 'percent' ? 'Percent *' : 'Amount *'} error={value.val && k == null ? (value.kind === 'percent' ? 'Between 0 and 100' : 'More than the room charge or not a valid amount') : null}>
          <Input inputMode="decimal" placeholder={value.kind === 'percent' ? 'e.g. 10' : 'e.g. 2000'} value={value.val} onChange={(e) => set({ val: e.target.value })} /></Field>
        <Field label="Discount in ₦"><div className="rounded-md bg-ink-50 px-3 py-2 text-right text-sm font-semibold tabular-nums">{k ? naira(k) : '—'}</div></Field>
      </div>
      <Field label="Reason *"><Input value={value.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="e.g. Returning guest" /></Field>
      <p className="text-xs text-ink-500">An owner or manager must approve this. If you are not one, you will be asked for their password.</p>
    </div>}
  </div>);
}

/** Give back money the guest has overpaid (for example a discount agreed after they paid). */
export function RefundDialog({ invoice, order, onClose, onDone }: { invoice?: any; order?: any; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction(); const authz = useAuthorized(); const key = useRef(newKey()); const doc = order ?? invoice; const max = order ? Math.max(0, order.paid_kobo - (order.refunded_kobo ?? 0)) : Math.max(0, -invoice.balance_kobo);
  const [amt, setAmt] = useState(koboToInput(max).replace(/^0\.00$/, '')); const [method, setMethod] = useState('cash'); const [reason, setReason] = useState('');
  const kobo = moneyToKobo(amt); const bad = kobo == null || kobo <= 0 || kobo > max || reason.trim().length < 3;
  return (<Modal open onClose={onClose} width="max-w-md" title="Refund to guest" description={order ? `${order.table_name || order.kind || 'Order'} · ${order.number}` : `${invoice.guest_name} · ${invoice.number}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={bad} onClick={async () => {
    const r = await run(() => authz((override) => api(order ? 'pos.refundPart' : 'billing.refund', { ...(order ? { order_id: order.id } : { invoice_id: invoice.id }), amount_kobo: kobo, method, reason: reason.trim(), idempotency_key: key.current, override }), { title: 'Approval needed for the refund', message: 'An owner or manager must approve a refund.' }), 'Refund recorded. Hand the money to the guest.'); if (r) { onDone(); onClose(); } }}>Record refund</Button></>}>
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 rounded-md bg-ink-50 p-3 text-sm"><span className="text-ink-500">{order ? 'Order total' : 'Bill'}</span><span className="text-right tabular-nums">{naira(doc.total_kobo)}</span><span className="text-ink-500">{order ? 'Paid, less refunds so far' : 'Paid (net of refunds)'}</span><span className="text-right tabular-nums">{naira(order ? doc.paid_kobo - (doc.refunded_kobo ?? 0) : doc.paid_kobo)}</span><span className="font-semibold">{order ? 'Most that can be refunded' : 'Owed to guest'}</span><b className="text-right tabular-nums">{naira(max)}</b></div>
      <MoneyInput label="Amount to refund" value={amt} onChange={setAmt} error={kobo != null && kobo > max ? (order ? 'More than the customer paid' : 'More than is owed to the guest') : null} />
      <Field label="Paid back by"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v as string}</option>)}</Select></Field>
      <Field label="Reason *"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={order ? 'e.g. Wrong item served' : 'e.g. Discount agreed after payment'} /></Field>
      <p className="text-xs text-ink-500">An owner or manager must approve. The refund is recorded against today and reduces today's takings.</p></div></Modal>);
}
