import { z } from 'zod';
import type { Ctx } from '../core/context';
import { requirePerm, parse } from '../core/guard';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { MAX_AMOUNT_KOBO } from '@shared/money';
import { localDate } from '@shared/dates';

export function listCategories(ctx: Ctx) { requirePerm(ctx, 'expenses.view'); return ctx.store.db.all('SELECT * FROM expense_categories WHERE is_active=1 ORDER BY name'); }
export function saveCategory(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'expenses.manage');
  const d = parse(z.object({ name: z.string().trim().min(2).max(50) }), input);
  if (ctx.store.db.get('SELECT 1 x FROM expense_categories WHERE lower(name)=lower(?)', d.name)) throw new AppError('CONFLICT', 'Category already exists.');
  const r = ctx.store.insert('expense_categories', { name: d.name, is_active: 1 });
  audit(ctx, 'expense.category_create', 'expense_categories', r.id, d);
  return r;
}
export function recordExpense(ctx: Ctx, input: unknown) {
  requirePerm(ctx, 'expenses.manage');
  const d = parse(z.object({ category_id: z.string(), description: z.string().trim().min(2).max(200), amount_kobo: z.number().int().positive().max(MAX_AMOUNT_KOBO), method: z.enum(['cash', 'transfer', 'pos', 'other']), expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => localDate()), notes: z.string().max(400).optional().nullable() }), input);
  if (!ctx.store.find('expense_categories', d.category_id)) throw new AppError('NOT_FOUND', 'Category not found.');
  if (d.expense_date > localDate()) throw new AppError('VALIDATION', 'Expense date cannot be in the future.');
  const r = ctx.store.insert('expenses', { ...d, notes: d.notes ?? null, recorded_by: ctx.user.id, status: 'active' });
  audit(ctx, 'expense.record', 'expenses', r.id, { amount: d.amount_kobo, description: d.description });
  return r;
}
export function voidExpense(ctx: Ctx, id: string, reason: string) {
  requirePerm(ctx, 'expenses.manage');
  if (!reason || reason.trim().length < 3) throw new AppError('VALIDATION', 'A reason is required.');
  const e = ctx.store.find('expenses', id);
  if (!e || e.status === 'void') throw new AppError('NOT_FOUND', 'Expense not found.');
  const r = ctx.store.update('expenses', id, { status: 'void', void_reason: reason.trim() });
  audit(ctx, 'expense.void', 'expenses', id, { amount: e.amount_kobo, reason });
  return r;
}
export function listExpenses(ctx: Ctx, f: { from?: string; to?: string; category_id?: string; q?: string } = {}) {
  requirePerm(ctx, 'expenses.view');
  const q = f.q?.toLowerCase();
  return ctx.store.db.all(`SELECT e.*, c.name AS category_name, u.full_name AS staff_name FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.recorded_by ORDER BY e.expense_date DESC, e.created_at DESC`)
    .filter((e) => (!f.from || e.expense_date >= f.from) && (!f.to || e.expense_date <= f.to) && (!f.category_id || e.category_id === f.category_id) && (!q || e.description.toLowerCase().includes(q)));
}
