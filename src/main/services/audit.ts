import type { Ctx } from '../core/context';
import type { Store } from '../db/store';

export function audit(ctx: Pick<Ctx, 'store' | 'user'> | { store: Store; user: null }, action: string, entity?: string, entityId?: string, details?: unknown) {
  ctx.store.insert('audit_logs', {
    user_id: ctx.user?.id ?? null, username: ctx.user?.username ?? null, action, entity: entity ?? null, entity_id: entityId ?? null,
    details: details === undefined ? null : JSON.stringify(details), at: new Date().toISOString(),
  });
}
