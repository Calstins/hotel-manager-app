import type { SyncTable } from '../db/schema';
import { SYNC_TABLES } from '../db/schema';
import { accessor } from './models';

export type Row = Record<string, any>;
export interface PushRecord { table: SyncTable; id: string; base_version: number; row: Row; force?: boolean }
export type PushResult = { status: 'ok' | 'duplicate' } | { status: 'conflict'; cloud_row: Row; reason: string };
export interface PullRow { table: SyncTable; row: Row; received_at: string }
export type PushManyResult = PushResult | { status: 'error'; message: string };
export interface Cloud {
  ping(): Promise<void>;
  push(rec: PushRecord): Promise<PushResult>;
  /** Optional: send many records in one round trip (the web version's gateway). Results come back in the same order. */
  pushMany?(recs: PushRecord[]): Promise<PushManyResult[]>;
  /** Optional: how many rows one pull request should ask for (default 500). */
  pageSize?: number;
  pull(since: string, limit: number): Promise<PullRow[]>;
  fetch(table: SyncTable, id: string): Promise<Row | null>;
  close?(): Promise<void>;
}

/** Shared decision rule so the in-memory cloud and the Prisma cloud behave identically. */
export function decidePush(existing: Row | null, rec: PushRecord): 'write' | 'duplicate' | 'conflict' {
  if (!existing) return 'write';
  if (rec.force) return 'write';
  if (existing.device_id === rec.row.device_id && existing.version >= rec.row.version) return 'duplicate';
  if (existing.version <= rec.base_version) return 'write';
  return 'conflict';
}

const noRecv = (r: Row) => { const { received_at, ...rest } = r; return rest; };

export class MemoryCloud implements Cloud {
  data = new Map<string, Map<string, Row>>();
  online = true;
  failNext = 0;
  private tick = 0;
  private t(table: string) { let m = this.data.get(table); if (!m) this.data.set(table, (m = new Map())); return m; }
  private gate() { if (!this.online) throw new Error('Network unreachable'); if (this.failNext > 0) { this.failNext--; throw new Error('Simulated cloud failure'); } }
  async ping() { this.gate(); }
  async push(rec: PushRecord): Promise<PushResult> {
    this.gate();
    const m = this.t(rec.table); const existing = m.get(rec.id) ?? null;
    const d = decidePush(existing, rec);
    if (d === 'duplicate') return { status: 'duplicate' };
    if (d === 'conflict') return { status: 'conflict', cloud_row: noRecv(existing!), reason: 'Changed on another device since this device last synced.' };
    m.set(rec.id, { ...rec.row, received_at: new Date(Date.now() + ++this.tick).toISOString() });
    return { status: 'ok' };
  }
  async pull(since: string, limit: number) {
    this.gate();
    const out: PullRow[] = [];
    for (const t of SYNC_TABLES) for (const row of this.t(t).values()) if (row.received_at >= since) out.push({ table: t, row: noRecv(row), received_at: row.received_at });
    out.sort((a, b) => a.received_at.localeCompare(b.received_at) || SYNC_TABLES.indexOf(a.table) - SYNC_TABLES.indexOf(b.table));
    return out.slice(0, limit);
  }
  async fetch(table: SyncTable, id: string) { this.gate(); const r = this.t(table).get(id); return r ? noRecv(r) : null; }
}

/** The web version never opens a database connection from the browser; the server does that. */
export async function createCloud(_connectionString?: string): Promise<Cloud> { throw new Error('Direct cloud connections are not used by the web version.'); }
