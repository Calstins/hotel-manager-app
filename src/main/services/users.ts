import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { ImageSchema } from '../core/image';
import { hashPassword, PasswordSchema } from './auth';
import { actionLabel, SENSITIVE_ACTIONS } from '@shared/actions';
import { ALL_PERMISSIONS, AUDITOR_ALLOWED, MANAGER_FORBIDDEN, OWNER_LOCKED, ROLE_KEYS, ROLES, type Permission, type Role } from '@shared/permissions';

const safe = (u: any) => { const { password_hash, ...rest } = u; return rest; };
const Username = z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, . _ - only');

/** Owner and manager accounts can only be created, changed, reset or deactivated by the owner. */
const TOP_ROLES: string[] = ['owner', 'manager'];
function requireOwnerFor(ctx: Ctx, ...roles: (string | undefined)[]) {
  if (ctx.user.role !== 'owner' && roles.some((r) => r && TOP_ROLES.includes(r))) throw new AppError('FORBIDDEN', 'Only the owner can create or change owner and manager accounts.');
}

export function listStaff(ctx: Ctx) {
  requirePerm(ctx, 'staff.view');
  return ctx.store.db.all('SELECT * FROM users ORDER BY is_active DESC, full_name COLLATE NOCASE').map(safe);
}
export function createStaff(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'staff.manage');
  const d = parse(z.object({ username: Username, full_name: z.string().trim().min(2).max(80), role: z.enum(ROLE_KEYS as [Role, ...Role[]]), email: z.string().max(120).optional().nullable(), phone: z.string().max(30).optional().nullable(), job_title: z.string().max(60).optional().nullable(), department: z.string().max(60).optional().nullable(), address: z.string().max(200).optional().nullable(), emergency_name: z.string().max(80).optional().nullable(), emergency_phone: z.string().max(30).optional().nullable(), hire_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), password: PasswordSchema }), input);
  requireOwnerFor(ctx, d.role);
  if (ctx.store.db.get('SELECT 1 x FROM users WHERE username=?', d.username.toLowerCase())) throw new AppError('CONFLICT', 'That username is taken.');
  const u = ctx.store.insert('users', { username: d.username.toLowerCase(), full_name: d.full_name, role: d.role, email: d.email ?? null, phone: d.phone ?? null, password_hash: hashPassword(d.password), is_active: 1, must_change_password: 1, job_title: d.job_title || null, department: d.department || null, address: d.address || null, emergency_name: d.emergency_name || null, emergency_phone: d.emergency_phone || null, hire_date: d.hire_date || null });
  audit(ctx, 'staff.create', 'users', u.id, { username: u.username, role: d.role });
  return safe(u);
}
export function updateStaff(ctx: Ctx, id: string, input: unknown) {
  requirePerm(ctx, 'staff.manage');
  const d = parse(z.object({ full_name: z.string().trim().min(2).max(80), role: z.enum(ROLE_KEYS as [Role, ...Role[]]), email: z.string().max(120).optional().nullable(), phone: z.string().max(30).optional().nullable(), job_title: z.string().max(60).optional().nullable(), department: z.string().max(60).optional().nullable(), address: z.string().max(200).optional().nullable(), emergency_name: z.string().max(80).optional().nullable(), emergency_phone: z.string().max(30).optional().nullable(), hire_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable() }), input);
  const cur = ctx.store.find('users', id);
  if (!cur) throw new AppError('NOT_FOUND', 'Staff member not found.');
  requireOwnerFor(ctx, cur.role, d.role);
  if (cur.role === 'owner' && d.role !== 'owner' && ctx.store.db.get<{ n: number }>("SELECT COUNT(*) n FROM users WHERE role='owner' AND is_active=1")!.n <= 1) throw new AppError('CONFLICT', 'There must always be one active owner.');
  const u = ctx.store.update('users', id, { full_name: d.full_name, role: d.role, email: d.email ?? null, phone: d.phone ?? null, job_title: d.job_title || null, department: d.department || null, address: d.address || null, emergency_name: d.emergency_name || null, emergency_phone: d.emergency_phone || null, hire_date: d.hire_date || null });
  audit(ctx, 'staff.update', 'users', id, { role: d.role, was: cur.role });
  return safe(u);
}
export function setActive(ctx: Ctx, id: string, active: boolean) {
  requirePerm(ctx, 'staff.manage');
  const cur = ctx.store.find('users', id);
  if (!cur) throw new AppError('NOT_FOUND', 'Staff member not found.');
  requireOwnerFor(ctx, cur.role);
  if (!active && id === ctx.user.id) throw new AppError('CONFLICT', 'You cannot deactivate your own account.');
  if (!active && cur.role === 'owner' && ctx.store.db.get<{ n: number }>("SELECT COUNT(*) n FROM users WHERE role='owner' AND is_active=1")!.n <= 1) throw new AppError('CONFLICT', 'There must always be one active owner.');
  const u = ctx.store.update('users', id, { is_active: active ? 1 : 0 });
  audit(ctx, active ? 'staff.activate' : 'staff.deactivate', 'users', id, { username: cur.username });
  return safe(u);
}
export function resetPassword(ctx: Ctx, id: string, password: string) {
  requirePerm(ctx, 'staff.manage');
  parse(PasswordSchema, password);
  const cur = ctx.store.find('users', id);
  if (!cur) throw new AppError('NOT_FOUND', 'Staff member not found.');
  if (id !== ctx.user.id) requireOwnerFor(ctx, cur.role);
  ctx.store.update('users', id, { password_hash: hashPassword(password), must_change_password: id === ctx.user.id ? 0 : 1 });
  audit(ctx, 'staff.password_reset', 'users', id, { username: cur.username });
  return { ok: true };
}
export function activity(ctx: Ctx, f: { user_id?: string; from?: string; to?: string; q?: string; limit?: number } = {}) {
  requirePerm(ctx, 'audit.view');
  const q = f.q?.toLowerCase();
  return ctx.store.db.all('SELECT * FROM audit_logs ORDER BY at DESC, rowid DESC LIMIT 5000')
    .filter((a) => (!f.user_id || a.user_id === f.user_id) && (!f.from || a.at.slice(0, 10) >= f.from) && (!f.to || a.at.slice(0, 10) <= f.to) && (!q || a.action.toLowerCase().includes(q) || actionLabel(a.action).toLowerCase().includes(q) || (a.details ?? '').toLowerCase().includes(q)))
    .slice(0, f.limit ?? 300).map((a) => ({ ...a, label: actionLabel(a.action), sensitive: SENSITIVE_ACTIONS.has(a.action) }));
}

export function permissionMatrix(ctx: Ctx) {
  requirePerm(ctx, 'permissions.manage');
  const rows = ctx.store.db.all('SELECT role, permission, allowed FROM role_permissions');
  const matrix: Record<string, Record<string, boolean>> = {};
  for (const r of ROLE_KEYS) matrix[r] = {};
  for (const r of rows) if (matrix[r.role]) matrix[r.role][r.permission] = !!r.allowed;
  return { roles: ROLES, matrix, locked: OWNER_LOCKED, managerLocked: MANAGER_FORBIDDEN };
}
export function setRolePermission(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'permissions.manage');
  const d = parse(z.object({ role: z.enum(ROLE_KEYS as [Role, ...Role[]]), permission: z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]), allowed: z.boolean() }), input);
  if (d.role === 'owner' && !d.allowed && OWNER_LOCKED.includes(d.permission)) throw new AppError('CONFLICT', 'This permission cannot be removed from the owner.');
  if (d.role === 'auditor' && d.allowed && !AUDITOR_ALLOWED.includes(d.permission)) throw new AppError('CONFLICT', 'The auditor role is read-only: it can view, report and count stock, but cannot create, edit, approve or manage anything.');
  if (d.role === 'manager' && d.allowed && MANAGER_FORBIDDEN.includes(d.permission)) throw new AppError('CONFLICT', 'Only the owner can hold this permission.');
  const row = ctx.store.db.get('SELECT * FROM role_permissions WHERE role=? AND permission=?', d.role, d.permission);
  if (row) ctx.store.update('role_permissions', row.id, { allowed: d.allowed ? 1 : 0 });
  else ctx.store.insert('role_permissions', { role: d.role, permission: d.permission, allowed: d.allowed ? 1 : 0 });
  audit(ctx, 'permission.change', 'role_permissions', undefined, d);
  return { ok: true };
}

/** A person may change their own photo; changing someone else's needs staff.manage. null removes it. */
export function setAvatar(ctx: Ctx, id: string, avatar: unknown) {
  if (id !== ctx.user.id) requirePerm(ctx, 'staff.manage');
  const img = parse(ImageSchema.nullable(), avatar);
  const cur = ctx.store.find('users', id);
  if (!cur) throw new AppError('NOT_FOUND', 'Staff member not found.');
  if (id !== ctx.user.id) requireOwnerFor(ctx, cur.role);
  const u = ctx.store.update('users', id, { avatar: img });
  audit(ctx, 'staff.avatar', 'users', id, { removed: img === null });
  return safe(u);
}
