import { z } from 'zod';
import { AUTHORISING_ROLES, type Permission, type Role } from '@shared/permissions';
import type { Ctx } from './context';
import { AppError } from './errors';
import { verifyUserCredentials } from '../services/auth';
import { audit } from '../services/audit';

export function requirePerm(ctx: Ctx, perm: Permission) {
  if (!ctx.perms.has(perm)) throw new AppError('FORBIDDEN', 'You do not have permission to do this.', { perm });
}
export function requireAny(ctx: Ctx, perms: Permission[]) {
  if (!perms.some((p) => ctx.perms.has(p))) throw new AppError('FORBIDDEN', 'You do not have permission to do this.', { perms });
}

export const OverrideSchema = z.object({ username: z.string().min(1), password: z.string().min(1), reason: z.string().trim().max(300).optional() }).optional();
export type Override = z.infer<typeof OverrideSchema>;

/**
 * Sensitive action gate. If the signed-in user holds the permission, they authorise themselves.
 * Otherwise someone who holds it (normally the owner) must type their own credentials. Works offline.
 */
export function authorize(ctx: Ctx, perm: Permission, override?: Override): { id: string; username: string } {
  if (ctx.perms.has(perm) && AUTHORISING_ROLES.includes(ctx.user.role as Role)) return { id: ctx.user.id, username: ctx.user.username };
  if (!override) throw new AppError('AUTH_REQUIRED', 'Owner or manager approval is required for this action.', { perm });
  const u = verifyUserCredentials(ctx.store, override.username, override.password, perm);
  // every approval is recorded: who asked, who approved, for what, and why
  audit(ctx, 'approval.granted', 'approvals', undefined, { permission: perm, approved_by: u.username, approver_role: (u as any).role, requested_by: ctx.user.username, reason: override.reason ?? null });
  return { id: u.id, username: u.username };
}

export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ');
    throw new AppError('VALIDATION', msg, r.error.issues);
  }
  return r.data;
}
