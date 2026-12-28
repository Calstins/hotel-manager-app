/**
 * SQLite in the browser: the official SQLite WebAssembly build, kept on the device in the browser's private file storage (OPFS).
 * Same tiny interface as src/main/db/driver.ts so the whole desktop kernel runs unchanged.
 */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

export type RawParam = string | number | bigint | null | Uint8Array;
export interface RawStmt { all(...p: RawParam[]): any[]; get(...p: RawParam[]): any; run(...p: RawParam[]): { changes: number | bigint; lastInsertRowid: number | bigint } }
export interface RawDb { prepare(sql: string): RawStmt; exec(sql: string): void; close(): void }

let sqlite3: any = null; let pool: any = null;
export let persistent = false;
export class StorageLockedError extends Error { constructor() { super('Hotel Manager is already open in another tab or window of this browser.'); this.name = 'StorageLockedError'; } }

/** Must finish before the kernel is created (opening a database is synchronous afterwards). */
export async function initSqlite(opts: { allowMemory?: boolean } = {}) {
  sqlite3 = await sqlite3InitModule({ print: () => undefined, printErr: (...a: unknown[]) => console.warn('[sqlite]', ...a) });
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'hotel-manager', directory: '/hotel-manager', clearOnInit: false, initialCapacity: 6 });
    persistent = true;
  } catch (e: any) {
    if (/NoModificationAllowed|locked|Access Handle/i.test(String(e?.name) + String(e?.message))) throw new StorageLockedError();
    if (!opts.allowMemory) throw e;
    pool = null; persistent = false; // private browsing / very old browser: works, but nothing is kept on the device
  }
}

export function openDatabase(file: string, readOnly = false): RawDb {
  if (!sqlite3) throw new Error('SQLite is not initialised');
  const db = pool ? new pool.OpfsSAHPoolDb(file.startsWith('/') ? file : `/${file}`) : new sqlite3.oo1.DB(':memory:', 'c');
  if (readOnly) db.exec('PRAGMA query_only = 1');
  return {
    prepare(sql: string): RawStmt {
      const s = db.prepare(sql);
      return {
        all(...p) { try { if (p.length) s.bind(p); const out: any[] = []; while (s.step()) out.push(s.get({})); return out; } finally { s.reset(true); } },
        get(...p) { try { if (p.length) s.bind(p); return s.step() ? s.get({}) : undefined; } finally { s.reset(true); } },
        run(...p) { try { if (p.length) s.bind(p); while (s.step()) { /* run to completion */ } } finally { s.reset(true); } return { changes: db.changes(), lastInsertRowid: Number(sqlite3.capi.sqlite3_last_insert_rowid(db)) }; },
      };
    },
    exec(sql: string) { db.exec(sql); },
    close() { db.close(); },
  };
}
export async function backupDatabase(): Promise<void> { throw new Error('Backups are not used by the web version.'); }
export const DRIVER_NAME = 'sqlite-wasm';
