import { lenText } from '@shared/duration';
import { formatNaira } from '@shared/money';
import { DEVELOPER } from '@shared/branding';
import type { Report } from '../services/reports';
import { cell } from '../services/reports';

export type Paper = 'a4' | 'thermal80';
export interface Hotel { name: string; tagline: string; address: string; city: string; state: string; country: string; phone: string; phone2: string; email: string; website: string; tax_id: string; logo: string; bank_name: string; bank_account_name: string; bank_account_number: string; terms: string; footer: string; tax_label: string }

export const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const money = (k: number) => formatNaira(k);
/** Short-time stays say so on every document: the package, how long, from/to, the room and who handled it. */
function shortBox(i: any): string {
  if (i?.stay_type !== 'short_time') return '';
  const row = (l: string, v: string) => `<tr><td>${esc(l)}</td><td class="n">${v}</td></tr>`;
  return `<div class="box"><div><span class="badge">Short time</span> <strong>${esc(i.short_label ?? '')}</strong></div><table class="tot">${row('Duration', esc(lenText(i.short_minutes)))}${row('From', esc(when(i.starts_at)))}${row('Until', esc(when(i.ends_at)))}${row('Room', esc(i.room_number) + (i.room_category ? ` (${esc(i.room_category)})` : ''))}</table></div>`;
}
const staffNote = (i: any) => { const b = [i?.reserved_by_name && `Booked by ${i.reserved_by_name}`, i?.checked_in_by_name && `Checked in by ${i.checked_in_by_name}`, i?.checked_out_by_name && `Checked out by ${i.checked_out_by_name}`].filter(Boolean); return b.length ? `<div class="muted" style="margin-top:4px">${esc(b.join(' · '))}</div>` : ''; };
const when = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? iso : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }); };

export function hotelFrom(s: Record<string, string>): Hotel {
  return { name: s.hotel_name, tagline: s.hotel_tagline, address: s.hotel_address, city: s.hotel_city, state: s.hotel_state, country: s.hotel_country, phone: s.hotel_phone, phone2: s.hotel_phone2, email: s.hotel_email, website: s.hotel_website, tax_id: s.tax_id, logo: s.hotel_logo, bank_name: s.bank_name, bank_account_name: s.bank_account_name, bank_account_number: s.bank_account_number, terms: s.invoice_terms, footer: s.receipt_footer, tax_label: s.tax_label || 'Tax' };
}

const css = (paper: Paper) => `
*{box-sizing:border-box} body{font-family:'Segoe UI',Arial,sans-serif;color:#14212b;margin:0;font-size:${paper === 'a4' ? 12 : 11}px;line-height:1.4}
.page{${paper === 'a4' ? 'width:190mm;margin:0 auto;padding:6mm 0' : 'width:72mm;margin:0 auto;padding:2mm 0'}}
h1{font-size:${paper === 'a4' ? 22 : 14}px;margin:0;letter-spacing:.02em} h2{font-size:${paper === 'a4' ? 15 : 12}px;margin:14px 0 6px}
.head{display:flex;gap:14px;align-items:flex-start;justify-content:space-between;border-bottom:2px solid #0d5c63;padding-bottom:10px;margin-bottom:12px;${paper === 'thermal80' ? 'flex-direction:column;align-items:center;text-align:center;' : ''}}
.logo{max-height:${paper === 'a4' ? 64 : 44}px;max-width:${paper === 'a4' ? 160 : 120}px;object-fit:contain}
.muted{color:#5b6b76} .right{text-align:right} .center{text-align:center}
table{width:100%;border-collapse:collapse;margin:6px 0} th{background:#0d5c63;color:#fff;text-align:left;padding:5px 7px;font-size:.92em} td{padding:5px 7px;border-bottom:1px solid #dfe6ea;vertical-align:top}
.n{text-align:right;white-space:nowrap} .tot td{border:0;padding:3px 7px} .grand td{font-weight:700;font-size:1.1em;border-top:2px solid #14212b}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;background:#e7f3f1;color:#0d5c63;font-weight:600;font-size:.9em;text-transform:uppercase}
.void{text-decoration:line-through;color:#8a97a0} .box{border:1px solid #dfe6ea;border-radius:6px;padding:8px 10px;margin:8px 0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px} .foot{margin-top:18px;border-top:1px solid #dfe6ea;padding-top:8px;text-align:center;font-size:.9em;color:#5b6b76}
.dev{margin-top:4px;font-size:.85em;color:#8a97a0} .dev a{color:inherit;text-decoration:underline} .thermal-line{border-top:1px dashed #14212b;margin:6px 0}
${paper === 'thermal80' ? `.head{padding-bottom:6px;margin-bottom:6px;border-bottom:1px dashed #14212b} .head .right{text-align:center} .grid{grid-template-columns:1fr;gap:4px} .grid .right{text-align:left}
table{margin:3px 0} th{background:none;color:#14212b;border-bottom:1px dashed #14212b;padding:2px 1px} td{padding:2px 1px;border-bottom:0} .tot td{padding:1px} .box{padding:4px 6px;margin:5px 0} .foot{margin-top:8px}
.it td{padding:0 1px} .it .d{padding-top:3px;font-weight:600} .it .m td{border-bottom:1px dotted #c3ccd2;padding-bottom:3px;color:#33444f} .badge{padding:0 6px}` : ''}
@page{size:${paper === 'a4' ? 'A4' : '80mm auto'};margin:${paper === 'a4' ? '12mm' : '3mm'}}`;

function header(h: Hotel) {
  const addr = [h.address, h.city, h.state, h.country].filter(Boolean).join(', ');
  const contact = [h.phone, h.phone2, h.email, h.website].filter(Boolean).join(' · ');
  return `<div class="head"><div>${h.logo ? `<img class="logo" src="${esc(h.logo)}" alt="">` : ''}</div>
  <div class="${'right'}" style="${''}"><h1>${esc(h.name)}</h1>${h.tagline ? `<div class="muted">${esc(h.tagline)}</div>` : ''}<div>${esc(addr)}</div><div>${esc(contact)}</div>${h.tax_id ? `<div class="muted">Tax ID: ${esc(h.tax_id)}</div>` : ''}</div></div>`;
}
const footer = (h: Hotel, text?: string) => `<div class="foot">${text ? `<div>${esc(text)}</div>` : ''}<div class="dev"><a href="${esc(DEVELOPER.website)}" target="_blank" rel="noopener">${esc(DEVELOPER.credit)}</a></div></div>`;
const shell = (title: string, paper: Paper, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css(paper)}</style></head><body><div class="page">${body}</div></body></html>`;

export function invoiceDoc(h: Hotel, inv: any, paper: Paper): string {
  const t = paper === 'thermal80';
  const rows = t ? inv.items.map((i: any) => `<tbody class="it ${i.status === 'void' ? 'void' : ''}"><tr><td class="d" colspan="2">${esc(i.description)}${i.status === 'void' ? ` <em>(void: ${esc(i.void_reason)})</em>` : ''}</td></tr><tr class="m"><td>${i.quantity} × ${money(i.unit_kobo)}</td><td class="n">${money(i.amount_kobo)}</td></tr></tbody>`).join('') : inv.items.map((i: any) => `<tr class="${i.status === 'void' ? 'void' : ''}"><td>${esc(i.description)}${i.status === 'void' ? ` <em>(void: ${esc(i.void_reason)})</em>` : ''}</td><td class="n">${i.quantity}</td><td class="n">${money(i.unit_kobo)}</td><td class="n">${money(i.amount_kobo)}</td></tr>`).join('');
  const pays = t ? inv.payments.map((p: any) => `<tr class="${p.status === 'reversed' ? 'void' : ''}"><td>${esc(when(p.paid_at))}<br><span class="muted">${esc(p.method)} · ${esc(p.reference)}</span></td><td class="n">${money(p.amount_kobo)}</td></tr>`).join('') : inv.payments.map((p: any) => `<tr class="${p.status === 'reversed' ? 'void' : ''}"><td>${esc(when(p.paid_at))}</td><td>${esc(p.reference)}</td><td>${esc(p.method)}</td><td class="n">${money(p.amount_kobo)}</td></tr>`).join('');
  const bank = h.bank_account_number ? `<div class="box"><strong>Bank details</strong><br>${esc(h.bank_name)} · ${esc(h.bank_account_name)}<br>Account: ${esc(h.bank_account_number)}</div>` : '';
  return shell(`Invoice ${inv.number}`, paper, `${header(h)}
  <div class="grid"><div><h2>INVOICE <span class="badge">${esc(inv.status)}</span></h2><div><strong>${esc(inv.number)}</strong></div><div class="muted">Issued ${esc(when(inv.created_at))}</div></div>
  <div class="right"><strong>${esc(inv.guest_name)}</strong><div>${esc(inv.guest_phone ?? '')}</div><div>${esc(inv.guest_email ?? '')}</div><div>${esc(inv.guest_address ?? '')}</div>${inv.room_number ? `<div class="muted">Room ${esc(inv.room_number)} · ${esc(inv.check_in_date)} to ${esc(inv.check_out_date)}</div>` : ''}</div></div>
  ${shortBox(inv)}
  <table>${t ? `<tr><th>Item</th><th class="n">Amount</th></tr>` : `<tr><th>Description</th><th class="n">Qty</th><th class="n">Unit</th><th class="n">Amount</th></tr>`}${rows}</table>
  <table class="tot"><tr><td class="right">Subtotal</td><td class="n">${money(inv.gross_kobo)}</td></tr>${inv.discount_kobo ? `<tr><td class="right">Discount</td><td class="n">-${money(inv.discount_kobo)}</td></tr>` : ''}${inv.tax_kobo ? `<tr><td class="right">${esc(h.tax_label)}</td><td class="n">${money(inv.tax_kobo)}</td></tr>` : ''}
  <tr class="grand"><td class="right">Total</td><td class="n">${money(inv.total_kobo)}</td></tr><tr><td class="right">Paid</td><td class="n">${money(inv.paid_kobo)}</td></tr><tr class="grand"><td class="right">Balance due</td><td class="n">${money(inv.balance_kobo)}</td></tr></table>
  ${pays ? `<h2>Payments</h2><table>${t ? '' : `<tr><th>Date</th><th>Reference</th><th>Method</th><th class="n">Amount</th></tr>`}${pays}</table>` : ''}${bank}
  ${staffNote(inv)}<div class="muted">${esc(h.terms)}</div>${footer(h)}`);
}

export function receiptDoc(h: Hotel, p: any, inv: any, paper: Paper): string {
  return shell(`Receipt ${p.reference}`, paper, `${header(h)}<h2>PAYMENT RECEIPT ${p.status === 'reversed' ? '<span class="badge">REVERSED</span>' : ''}</h2>${shortBox(inv)}
  <table class="tot"><tr><td>Reference</td><td class="n"><strong>${esc(p.reference)}</strong></td></tr><tr><td>Date</td><td class="n">${esc(when(p.paid_at))}</td></tr>
  <tr><td>Received from</td><td class="n">${esc(inv.guest_name)}</td></tr><tr><td>Invoice</td><td class="n">${esc(inv.number)}</td></tr>${inv.room_number ? `<tr><td>Room</td><td class="n">${esc(inv.room_number)}</td></tr>` : ''}
  <tr><td>Method</td><td class="n">${esc(p.method)}</td></tr><tr><td>Received by</td><td class="n">${esc(p.received_by_name ?? '')}</td></tr>
  <tr class="grand"><td>Amount paid</td><td class="n">${money(p.amount_kobo)}</td></tr><tr><td>Invoice total</td><td class="n">${money(inv.total_kobo)}</td></tr><tr><td>Total paid to date</td><td class="n">${money(inv.paid_kobo)}</td></tr><tr class="grand"><td>Balance</td><td class="n">${money(inv.balance_kobo)}</td></tr></table>
  ${staffNote(inv)}${footer(h, h.footer)}`);
}

export function reservationDoc(h: Hotel, r: any, paper: Paper): string {
  return shell(`Reservation ${r.code}`, paper, `${header(h)}<h2>RESERVATION CONFIRMATION <span class="badge">${esc(String(r.status).replace('_', ' '))}</span></h2>
  <div class="box"><strong>${esc(r.guest_name)}</strong><br>${esc(r.guest_phone ?? '')}</div>
  <table class="tot"><tr><td>Confirmation code</td><td class="n"><strong>${esc(r.code)}</strong></td></tr><tr><td>Room</td><td class="n">${esc(r.room_number)} (${esc(r.category_name)})</td></tr>
  <tr><td>Arrival</td><td class="n">${esc(r.check_in_date)}</td></tr><tr><td>Departure</td><td class="n">${esc(r.check_out_date)}</td></tr><tr><td>Nights</td><td class="n">${r.nights}</td></tr>
  <tr><td>Rate per night</td><td class="n">${money(r.rate_kobo)}</td></tr><tr class="grand"><td>Expected accommodation cost</td><td class="n">${money(r.expected_total_kobo)}</td></tr></table>
  ${r.notes ? `<div class="muted">Notes: ${esc(r.notes)}</div>` : ''}<div class="muted">${esc(h.terms)}</div>${footer(h, 'We look forward to welcoming you.')}`);
}

export function reportDoc(h: Hotel, r: Report, by: string, paper: Paper = 'a4'): string {
  const head = r.columns.map((c) => `<th class="${c.type === 'money' || c.type === 'int' ? 'n' : ''}">${esc(c.label)}</th>`).join('');
  const body = r.rows.map((row) => `<tr>${r.columns.map((c) => `<td class="${c.type === 'money' || c.type === 'int' ? 'n' : ''}">${esc(cell(c, row[c.key]))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${r.columns.length}" class="center muted">No records for this period.</td></tr>`;
  return shell(r.title, paper, `${header(h)}<h2>${esc(r.title)}</h2><div class="muted">Period: ${esc(r.from)} to ${esc(r.to)} · Generated ${esc(when(new Date().toISOString()))} by ${esc(by)}</div>
  <div class="grid">${r.summary.map((s) => `<div class="box"><span class="muted">${esc(s.label)}</span><br><strong>${esc(s.value)}</strong></div>`).join('')}</div>
  <table><tr>${head}</tr>${body}</table>${footer(h)}`);
}

export function posReceiptDoc(h: Hotel, o: any, paper: Paper): string {
  const rows = o.items.filter((i: any) => i.status !== 'void').map((i: any) => `<tr><td>${esc(i.name)}</td><td class="n">${i.quantity}</td><td class="n">${money(i.unit_kobo * i.quantity)}</td></tr>`).join('');
  const pays = o.payments.map((p: any) => `<tr><td>${esc(p.method)}</td><td></td><td class="n">${money(p.amount_kobo)}</td></tr>`).join('');
  return shell(`Order ${o.number}`, paper, `${header(h)}<h2>RECEIPT · ${esc(o.number)}</h2><div class="muted">${esc(o.table_name ?? o.kind)} · ${esc(when(o.closed_at ?? o.created_at))} · ${esc(o.staff_name ?? '')}</div>
  <table><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr>${rows}</table>
  <table class="tot"><tr><td class="right">Subtotal</td><td class="n">${money(o.subtotal_kobo)}</td></tr>${o.discount_kobo ? `<tr><td class="right">Discount</td><td class="n">-${money(o.discount_kobo)}</td></tr>` : ''}<tr class="grand"><td class="right">Total</td><td class="n">${money(o.total_kobo)}</td></tr></table>
  ${o.status === 'room_charged' ? `<div class="box">Charged to guest room (${esc(o.invoice_number ?? '')}) ${o.guest_name ? '· ' + esc(o.guest_name) : ''}</div>` : `<table>${pays}</table>`}${footer(h, h.footer)}`);
}

export function ticketDoc(h: Hotel, o: any, station: string, items: any[], paper: Paper): string {
  const rows = items.map((i) => `<div style="font-size:1.25em"><strong>${i.quantity} ×</strong> ${esc(i.name)}${i.note ? `<div class="muted">↳ ${esc(i.note)}</div>` : ''}</div>`).join('');
  return shell(`Ticket ${o.number}`, paper, `<div class="center"><h2>${esc(station.toUpperCase())} ORDER</h2><div><strong>${esc(o.number)}</strong> · ${esc(o.table_name ?? o.kind)}</div><div class="muted">${esc(when(new Date().toISOString()))}</div></div><div class="thermal-line"></div>${rows}<div class="thermal-line"></div><div class="center dev">${esc(h.name)} · ${esc(DEVELOPER.credit)}</div>`);
}

/** Several report sections in one A4 document: company letterhead, who downloaded it and when, then each section. */
export function reportsBundleDoc(h: Hotel, reports: Report[], meta: { by: string; role: string; at: string; from: string; to: string; title?: string }): string {
  const sec = (r: Report, i: number) => {
    const head = r.columns.map((c) => `<th class="${c.type === 'money' || c.type === 'int' ? 'n' : ''}">${esc(c.label)}</th>`).join('');
    const body = r.rows.map((row) => `<tr>${r.columns.map((c) => `<td class="${c.type === 'money' || c.type === 'int' ? 'n' : ''}">${esc(cell(c, row[c.key]))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${r.columns.length}" class="center muted">No records in this period</td></tr>`;
    return `<section style="${i ? 'break-before:page;' : 'margin-top:10px;'}"><h2>${i + 1}. ${esc(r.title)}</h2>
      ${r.summary.length ? `<div class="grid" style="grid-template-columns:repeat(${Math.min(4, r.summary.length)},1fr)">${r.summary.map((s) => `<div class="box"><span class="muted">${esc(s.label)}</span><br><strong>${esc(s.value)}</strong></div>`).join('')}</div>` : ''}
      <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></section>`;
  };
  const title = meta.title ?? (reports.length === 1 ? reports[0].title : 'Management report');
  return shell(title, 'a4', `<style>thead{display:table-header-group} tr{break-inside:avoid} h2{break-after:avoid}</style>${header(h)}
  <h2 style="font-size:19px;margin-top:4px">${esc(title)}</h2>
  <table class="tot" style="width:auto"><tr><td class="muted">Period</td><td><strong>${esc(meta.from)} to ${esc(meta.to)}</strong></td></tr>
  <tr><td class="muted">Downloaded by</td><td><strong>${esc(meta.by)}</strong> (${esc(meta.role)})</td></tr><tr><td class="muted">Downloaded on</td><td>${esc(meta.at)}</td></tr>
  <tr><td class="muted">Sections</td><td>${reports.map((r) => esc(r.title)).join(' · ')}</td></tr></table>
  ${reports.map(sec).join('')}${footer(h, `Generated by ${meta.by} on ${meta.at}. Confidential: for management use.`)}`);
}
