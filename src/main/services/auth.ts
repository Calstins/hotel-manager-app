import bcrypt from 'bcryptjs';
import { z } from 'zod';
import type { Store } from '../db/store';
import type { Ctx, SessionUser } from '../core/context';
import { AppError } from '../core/errors';
import { parse } from '../core/guard';
import { audit } from './audit';
import { ALL_PERMISSIONS, AUDITOR_ALLOWED, AUTHORISING_ROLES, DEFAULT_ROLE_PERMISSIONS, MANAGER_FORBIDDEN, ROLE_KEYS, type Permission, type Role } from '@shared/permissions';
import { uuid } from '../core/ids';

const COST = 11;
const EPOCH = '2000-01-01T00:00:00.000Z';
export const PasswordSchema = z.string().min(8, 'Password must be at least 8 characters').max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must contain letters and numbers');
const UsernameSchema = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, . _ - only');

export const hashPassword = (p: string) => bcrypt.hashSync(p, COST);

/** Reference data present on every device. Fixed epoch timestamps + INSERT OR IGNORE: identical everywhere, never queued. */
export function seedReference(store: Store) {
  store.db.tx(() => {
    for (const role of ROLE_KEYS) for (const perm of ALL_PERMISSIONS) {
      const allowed = DEFAULT_ROLE_PERMISSIONS[role].includes(perm) ? 1 : 0;
      store.db.run(`INSERT OR IGNORE INTO role_permissions(id,role,permission,allowed,created_at,updated_at,version,device_id)
        VALUES (?,?,?,?,?,?,1,'seed')`, `rp-${role}-${perm}`, role, perm, allowed, EPOCH, EPOCH);
      // A default that changed in a newer version reaches existing installs too, but only where nobody has changed that permission by hand (still the untouched seed row).
      store.db.run("UPDATE role_permissions SET allowed=? WHERE id=? AND device_id='seed' AND version=1 AND allowed<>?", allowed, `rp-${role}-${perm}`, allowed);
    }
    for (const n of ['Utilities', 'Salaries & Wages', 'Maintenance & Repairs', 'Supplies', 'Food & Beverage', 'Fuel & Power', 'Marketing', 'Other']) {
      store.db.run(`INSERT OR IGNORE INTO expense_categories(id,name,is_active,created_at,updated_at,version,device_id) VALUES (?,?,1,?,?,1,'seed')`,
        `ec-${n.toLowerCase().replace(/[^a-z]+/g, '-')}`, n, EPOCH, EPOCH);
    }
    seedInventoryReference(store);
  });
}

/** Professional edition starter data: units, product categories, the central warehouse and the usual outlets. Same ids on every PC. */
export const SEED_UNITS: [string, string][] = [['Piece', 'pcs'], ['Carton', 'ctn'], ['Pack', 'pack'], ['Kilogram', 'kg'], ['Litre', 'L'], ['Bottle', 'btl'], ['Bag', 'bag'], ['Unit', 'unit']];
export const SEED_PRODUCT_CATEGORIES = ['Food Ingredients', 'Soft Drinks & Water', 'Alcoholic Drinks', 'Cleaning Supplies', 'Toiletries & Amenities', 'Linen & Laundry', 'Equipment & Utensils', 'Stationery & Office', 'Other'];
export const SEED_LOCATIONS: [string, 'warehouse' | 'outlet'][] = [['Central Warehouse', 'warehouse'], ['Restaurant Store', 'outlet'], ['Bar Store', 'outlet'], ['Kitchen Store', 'outlet'], ['Housekeeping Store', 'outlet'], ['Front Office', 'outlet'], ['General Store', 'outlet']];
const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const locationId = (name: string) => `loc-${slug(name)}`;
function seedInventoryReference(store: Store) {
  const add = (table: 'units' | 'product_categories' | 'locations', id: string, cols: Record<string, unknown>) => {
    const keys = Object.keys(cols);
    const r = store.db.run(`INSERT OR IGNORE INTO ${table}(id,${keys.join(',')},is_active,created_at,updated_at,version,device_id) VALUES (?,${keys.map(() => '?').join(',')},1,?,?,1,'seed')`, id, ...keys.map((k) => cols[k]), EPOCH, EPOCH);
  };
  for (const [n, a] of SEED_UNITS) add('units', `unit-${slug(n)}`, { name: n, abbr: a });
  for (const n of SEED_PRODUCT_CATEGORIES) add('product_categories', `pc-${slug(n)}`, { name: n });
  for (const [n, k] of SEED_LOCATIONS) add('locations', locationId(n), { name: n, kind: k });
}

export function toSessionUser(r: any): SessionUser {
  return { id: r.id, username: r.username, full_name: r.full_name, role: r.role, avatar: r.avatar ?? null, must_change_password: !!r.must_change_password };
}
export function permsFor(store: Store, role: Role): Set<Permission> {
  const rows = store.db.all<{ permission: Permission }>('SELECT permission FROM role_permissions WHERE role=? AND allowed=1', role);
  const set = new Set(rows.map((r) => r.permission));
  if (role === 'manager') for (const p of MANAGER_FORBIDDEN) set.delete(p); // a manager is never above the owner
  if (role === 'auditor') for (const p of [...set]) if (!AUDITOR_ALLOWED.includes(p)) set.delete(p); // an auditor only watches, never above a manager
  return set;
}
export function buildCtx(store: Store, userId: string): Ctx {
  const u = store.db.get('SELECT * FROM users WHERE id=? AND is_active=1', userId);
  if (!u) throw new AppError('SESSION', 'Session is no longer valid. Please sign in again.');
  return { store, user: toSessionUser(u), perms: permsFor(store, u.role) };
}

export function needsSetup(store: Store): boolean {
  return !store.db.get("SELECT 1 x FROM users WHERE role='owner' LIMIT 1");
}

export function setupOwner(store: Store, input: unknown) {
  const d = parse(z.object({ full_name: z.string().trim().min(2).max(80), username: UsernameSchema, password: PasswordSchema, hotel_name: z.string().trim().min(1).max(120) }), input);
  if (!needsSetup(store)) throw new AppError('CONFLICT', 'An owner account already exists.');
  return store.db.tx(() => {
    const u = store.insert('users', { username: d.username.toLowerCase(), full_name: d.full_name, role: 'owner', password_hash: hashPassword(d.password), is_active: 1, must_change_password: 0 });
    const hn = store.db.get('SELECT id FROM settings WHERE key=?', 'hotel_name');
    if (hn) store.update('settings', hn.id, { value: d.hotel_name }); else store.insert('settings', { key: 'hotel_name', value: d.hotel_name });
    audit({ store, user: toSessionUser(u) }, 'owner.setup', 'users', u.id);
    return toSessionUser(u);
  });
}

// --- brute-force throttle (in memory, per username) ---
const fails = new Map<string, { n: number; until: number }>();
const MAX_FAILS = 5, LOCK_MS = 60_000;
export function resetThrottle() { fails.clear(); }
function checkThrottle(name: string) {
  const f = fails.get(name);
  if (f && f.until > Date.now()) throw new AppError('LOCKED', `Too many failed attempts. Try again in ${Math.ceil((f.until - Date.now()) / 1000)}s.`);
}
function noteFail(name: string) {
  const f = fails.get(name) ?? { n: 0, until: 0 };
  f.n++; if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.n = 0; }
  fails.set(name, f);
}

export function login(store: Store, input: unknown) {
  const d = parse(z.object({ username: z.string().trim().min(1), password: z.string().min(1) }), input);
  const name = d.username.toLowerCase();
  checkThrottle(name);
  const u = store.db.get('SELECT * FROM users WHERE username=?', name);
  const ok = u ? bcrypt.compareSync(d.password, u.password_hash) : (bcrypt.compareSync(d.password, '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi'), false);
  if (!u || !ok) { noteFail(name); audit({ store, user: null }, 'login.failed', 'users', u?.id, { username: name }); throw new AppError('BAD_CREDENTIALS', 'Incorrect username or password.'); }
  if (!u.is_active) throw new AppError('INACTIVE', 'This account has been deactivated. Contact the owner.');
  fails.delete(name);
  store.db.run('UPDATE users SET last_login_at=? WHERE id=?', new Date().toISOString(), u.id); // local-only, not versioned
  const ctx = buildCtx(store, u.id);
  audit(ctx, 'login', 'users', u.id);
  return ctx;
}

/** Verify credentials of someone who holds `perm` (used for owner overrides). */
export function verifyUserCredentials(store: Store, username: string, password: string, perm: Permission) {
  const name = username.toLowerCase();
  checkThrottle(name);
  const u = store.db.get('SELECT * FROM users WHERE username=? AND is_active=1', name);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) { noteFail(name); throw new AppError('BAD_CREDENTIALS', 'Authorisation failed: incorrect credentials.'); }
  if (!AUTHORISING_ROLES.includes(u.role) || !permsFor(store, u.role).has(perm)) throw new AppError('FORBIDDEN', 'That account is not allowed to authorise this action.');
  fails.delete(name);
  return u as { id: string; username: string };
}

export function changePassword(ctx: Ctx, input: unknown) {
  const d = parse(z.object({ current: z.string().min(1), next: PasswordSchema }), input);
  const u = ctx.store.db.get('SELECT * FROM users WHERE id=?', ctx.user.id)!;
  if (!bcrypt.compareSync(d.current, u.password_hash)) throw new AppError('BAD_CREDENTIALS', 'Current password is incorrect.');
  if (d.current === d.next) throw new AppError('VALIDATION', 'New password must be different.');
  ctx.store.update('users', u.id, { password_hash: hashPassword(d.next), must_change_password: 0 });
  audit(ctx, 'password.change', 'users', u.id);
  return { ok: true };
}
export const newRequestId = uuid;
