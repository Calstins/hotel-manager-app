import { Db, Row } from './connection';
import { uuid } from '../core/ids';
import { SYNC_TABLES, SyncTable } from './schema';

const SYNCED = new Set<string>(SYNC_TABLES);

/** Every write goes through here: ids, timestamps, versions and the sync queue are handled atomically. */
export class Store {
  private _deviceId: string | null = null;
  constructor(public db: Db) {}

  get deviceId(): string {
    if (this._deviceId) return this._deviceId;
    let r = this.db.get<{ value: string }>("SELECT value FROM sync_state WHERE key='device_id'");
    if (!r) { const v = uuid(); this.db.run("INSERT INTO sync_state(key,value) VALUES ('device_id', ?)", v); r = { value: v }; }
    return (this._deviceId = r.value);
  }
  getState(key: string): string | null { return this.db.get<{ value: string }>('SELECT value FROM sync_state WHERE key=?', key)?.value ?? null; }
  setState(key: string, value: string | null) {
    this.db.run('INSERT INTO sync_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value);
  }

  nextCounter(name: string): number {
    return this.db.tx(() => {
      this.db.run('INSERT INTO counters(name,value) VALUES (?,0) ON CONFLICT(name) DO NOTHING', name);
      this.db.run('UPDATE counters SET value = value + 1 WHERE name = ?', name);
      return this.db.get<{ value: number }>('SELECT value FROM counters WHERE name=?', name)!.value;
    });
  }

  private enqueue(table: string, id: string, op: 'insert' | 'update') {
    if (!SYNCED.has(table)) return;
    const row = this.db.get(`SELECT * FROM ${table} WHERE id=?`, id)!;
    // collapse: a still-pending entry for the same record is replaced by the newest snapshot
    const pending = this.db.get<{ id: string; op: string }>(
      "SELECT id, op FROM sync_queue WHERE table_name=? AND record_id=? AND status IN ('pending','failed')", table, id);
    const now = new Date().toISOString();
    if (pending) {
      this.db.run('UPDATE sync_queue SET payload=?, status=?, last_error=NULL, created_at=created_at WHERE id=?', JSON.stringify(row), 'pending', pending.id);
    } else {
      this.db.run(
        'INSERT INTO sync_queue(id,table_name,record_id,op,payload,base_version,status,created_at) VALUES (?,?,?,?,?,?,?,?)',
        uuid(), table, id, op, JSON.stringify(row), op === 'insert' ? 0 : (row.version as number) - 1, 'pending', now);
    }
  }

  /** Queue a row that already exists locally (seed reference data) so the cloud receives it too. Pushing the same seed from many PCs is harmless (identical device + version = duplicate). */
  queueExisting(table: SyncTable, id: string) { this.db.tx(() => this.enqueue(table, id, 'insert')); }

  insert(table: SyncTable, data: Row, opts: { id?: string; queue?: boolean } = {}): Row {
    return this.db.tx(() => {
      const now = new Date().toISOString();
      const row: Row = { ...data, id: opts.id ?? data.id ?? uuid(), created_at: now, updated_at: now, version: 1, device_id: this.deviceId };
      const cols = Object.keys(row);
      this.db.run(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
      if (opts.queue !== false) this.enqueue(table, row.id, 'insert');
      return this.db.get(`SELECT * FROM ${table} WHERE id=?`, row.id)!;
    });
  }

  update(table: SyncTable, id: string, patch: Row, opts: { queue?: boolean } = {}): Row {
    return this.db.tx(() => {
      const cols = Object.keys(patch);
      const now = new Date().toISOString();
      const sets = [...cols.map((c) => `${c}=?`), 'updated_at=?', 'version=version+1', 'device_id=?'];
      const r = this.db.run(`UPDATE ${table} SET ${sets.join(',')} WHERE id=?`, ...cols.map((c) => patch[c]), now, this.deviceId, id);
      if (r.changes === 0) throw new Error(`${table} ${id} not found`);
      if (opts.queue !== false) this.enqueue(table, id, 'update');
      return this.db.get(`SELECT * FROM ${table} WHERE id=?`, id)!;
    });
  }

  find(table: string, id: string): Row | undefined { return this.db.get(`SELECT * FROM ${table} WHERE id=?`, id); }
}
