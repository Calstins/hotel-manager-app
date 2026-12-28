import { openDatabase, backupDatabase, type RawDb, type RawStmt } from './driver';
import fs from 'node:fs';
import path from 'node:path';

export type Row = Record<string, any>;
type Param = string | number | bigint | null | Uint8Array;

function clean(params: unknown[]): Param[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p as Param;
  });
}

/** Thin synchronous wrapper around the SQLite driver (./driver: node:sqlite in the modern build, better-sqlite3 in the legacy Windows 7/8 build). */
export class Db {
  raw: RawDb;
  private depth = 0;
  private stmtCache = new Map<string, RawStmt>();

  constructor(public file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.raw = openDatabase(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
  }
  private stmt(sql: string) {
    let s = this.stmtCache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.stmtCache.set(sql, s); }
    return s;
  }
  all<T = any>(sql: string, ...params: unknown[]): T[] { return this.stmt(sql).all(...clean(params)).map((r) => ({ ...(r as object) })) as T[]; }
  get<T = any>(sql: string, ...params: unknown[]): T | undefined { const r = this.stmt(sql).get(...clean(params)); return r ? ({ ...(r as object) } as T) : undefined; }
  run(sql: string, ...params: unknown[]) { const r = this.stmt(sql).run(...clean(params)); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; }
  exec(sql: string) { this.raw.exec(sql); }

  /** Run fn atomically. Nested calls become savepoints. Any thrown error rolls back. */
  tx<T>(fn: () => T): T {
    if (this.depth === 0) {
      this.raw.exec('BEGIN IMMEDIATE');
      this.depth++;
      try { const r = fn(); this.raw.exec('COMMIT'); return r; }
      catch (e) { try { this.raw.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
      finally { this.depth--; }
    }
    const sp = `sp_${this.depth}`;
    this.raw.exec(`SAVEPOINT ${sp}`);
    this.depth++;
    try { const r = fn(); this.raw.exec(`RELEASE ${sp}`); return r; }
    catch (e) { this.raw.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`); throw e; }
    finally { this.depth--; }
  }
  async backupTo(dest: string) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    await backupDatabase(this.raw, dest);
  }
  close() { this.stmtCache.clear(); this.raw.close(); }
}
