import { z } from 'zod';
import type { Ctx } from '../core/context';
import type { Store } from '../db/store';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { DEVELOPER, APP_NAME } from '@shared/branding';

export const SETTING_DEFAULTS: Record<string, string> = {
  hotel_name: 'My Hotel', hotel_tagline: '', hotel_address: '', hotel_city: '', hotel_state: '', hotel_country: 'Nigeria',
  hotel_phone: '', hotel_phone2: '', hotel_email: '', hotel_website: '', tax_id: '', hotel_logo: '',
  bank_name: '', bank_account_name: '', bank_account_number: '',
  invoice_prefix: 'INV', invoice_terms: 'Payment is due on check-out. Thank you for staying with us.', receipt_footer: 'Thank you for your patronage.',
  tax_label: 'VAT', tax_rate_percent: '0', check_in_time: '14:00', check_out_time: '12:00', session_timeout_minutes: '30',
  paper_invoice: 'a4', paper_receipt: 'thermal80', paper_kitchen: 'thermal80', auto_backup: '1', currency: 'NGN',
  allow_negative_stock: '0', adjustment_approval_kobo: '1000000', expiry_alert_days: '30',
};
const SECRET_FREE = new Set(Object.keys(SETTING_DEFAULTS));

export function getSettings(store: Store): Record<string, string> {
  const out = { ...SETTING_DEFAULTS };
  for (const r of store.db.all<{ key: string; value: string | null }>('SELECT key, value FROM settings')) if (r.key in out) out[r.key] = r.value ?? '';
  return out;
}
export function getSetting(store: Store, key: string): string { return getSettings(store)[key] ?? ''; }

function put(store: Store, key: string, value: string) {
  const row = store.db.get<{ id: string; value: string }>('SELECT id, value FROM settings WHERE key=?', key);
  if (!row) store.insert('settings', { key, value });
  else if (row.value !== value) store.update('settings', row.id, { value });
}

export function branding(store: Store) {
  const s = getSettings(store);
  return {
    app_name: APP_NAME, hotel_name: s.hotel_name, tagline: s.hotel_tagline, logo: s.hotel_logo, address: s.hotel_address,
    phone: s.hotel_phone, email: s.hotel_email, developer: DEVELOPER,
  };
}

const NUM = (min: number, max: number) => z.string().regex(/^\d+(\.\d+)?$/).refine((v) => +v >= min && +v <= max, `must be between ${min} and ${max}`);
const UpdateSchema = z.object({
  hotel_name: z.string().trim().min(1).max(120), hotel_tagline: z.string().max(160), hotel_address: z.string().max(240), hotel_city: z.string().max(80),
  hotel_state: z.string().max(80), hotel_country: z.string().max(80), hotel_phone: z.string().max(40), hotel_phone2: z.string().max(40),
  hotel_email: z.string().max(120).refine((v) => v === '' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), 'invalid email'),
  hotel_website: z.string().max(120), tax_id: z.string().max(60), bank_name: z.string().max(80), bank_account_name: z.string().max(120),
  bank_account_number: z.string().max(30), invoice_prefix: z.string().trim().regex(/^[A-Za-z0-9]{1,8}$/), invoice_terms: z.string().max(500),
  receipt_footer: z.string().max(200), tax_label: z.string().max(20), tax_rate_percent: NUM(0, 100), check_in_time: z.string().regex(/^\d{2}:\d{2}$/),
  check_out_time: z.string().regex(/^\d{2}:\d{2}$/), session_timeout_minutes: NUM(1, 600),
  paper_invoice: z.enum(['a4', 'thermal80']), paper_receipt: z.enum(['a4', 'thermal80']), paper_kitchen: z.enum(['a4', 'thermal80']), auto_backup: z.enum(['0', '1']),
  allow_negative_stock: z.enum(['0', '1']), adjustment_approval_kobo: NUM(0, 2000000000), expiry_alert_days: NUM(1, 365),
}).partial();

export function updateSettings(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'settings.manage');
  const data = parse(UpdateSchema, input);
  ctx.store.db.tx(() => {
    const before = getSettings(ctx.store);
    const changed: Record<string, [string, string]> = {};
    for (const [k, v] of Object.entries(data)) {
      if (!SECRET_FREE.has(k) || v === undefined) continue;
      if (before[k] !== v) { put(ctx.store, k, v); changed[k] = [before[k], v]; }
    }
    if (Object.keys(changed).length) audit(ctx, 'settings.update', 'settings', undefined, changed);
  });
  return getSettings(ctx.store);
}

export function setLogo(ctx: Ctx, dataUrl: string | null) {
  requirePerm(ctx, 'settings.manage');
  if (dataUrl !== null) {
    if (!/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) throw new AppError('VALIDATION', 'Logo must be a PNG, JPEG, WebP or SVG image.');
    if (dataUrl.length > 1_400_000) throw new AppError('VALIDATION', 'Logo is too large (max about 1 MB).');
  }
  put(ctx.store, 'hotel_logo', dataUrl ?? '');
  audit(ctx, 'settings.logo', 'settings', undefined, { removed: dataUrl === null });
  return { logo: dataUrl ?? '' };
}
