import { AppError } from '../core/errors';
const no = (): never => { throw new AppError('UNSUPPORTED', 'Backups are not needed on the web version: your data is saved on this device and in the cloud.'); };
export async function createBackup(): Promise<never> { return no(); }
export function listBackups() { return [] as any[]; }
export function pruneBackups() { /* nothing to prune */ }
export function validateBackup(): never { return no(); }
export function swapInDatabase(): never { return no(); }
