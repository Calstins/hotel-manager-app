export class AppError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); this.name = 'AppError'; }
}
export const fail = (code: string, message: string, details?: unknown): never => { throw new AppError(code, message, details); };
export function assert(cond: unknown, code: string, message: string, details?: unknown): asserts cond {
  if (!cond) throw new AppError(code, message, details);
}
