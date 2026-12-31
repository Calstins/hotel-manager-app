import type { Store } from '../db/store';
import { SYNC_TABLES, type SyncTable } from '../db/schema';
import type { Cloud, Row } from './cloud';
import { audit } from '../services/audit';
import { negativeBalances, fromMilli } from '../services/inventory';

const EPOCH = '1970-01-01T00:00:00.000Z';
const PAGE = 500;
const BATCH = 40;

export interface SyncStatus { configured: boolean; online: boolean; running: boolean; last_sync_at: string | null; last_error: string | null; pending: number; syncing: number; failed: number; requires_review: number; synced: number; pull_errors: number }

export class SyncEngine {
  private running = false;
  online = false;
  /** Number of rows saved from other devices since the app started. The screen compares it before and after a sync to know whether to refresh. */
  changeCount = 0;
  constructor(private store: Store, private getCloud: () => Promise<Cloud | null>) {}

  status(): SyncStatus {
    const c = (s: string) => this.store.db.get<{ n: number }>('SELECT COUNT(*) n FROM sync_queue WHERE status=?', s)!.n;
    return {
      configured: !!this.store.getState('cloud_configured'), online: this.online, running: this.running, last_sync_at: this.store.getState('last_sync_at'), last_error: this.store.getState('last_error'),
      pending: c('pending'), syncing: c('syncing'), failed: c('failed'), requires_review: c('requires_review'), synced: c('synced'), pull_errors: Number(this.store.getState('pull_errors') ?? 0),
    };
  }

  /** Push everything outstanding, then pull (unless `pushOnly`). Safe to call repeatedly: pushes are idempotent. */
  async run(opts: { pushOnly?: boolean } = {}): Promise<SyncStatus> {
    if (this.running) return this.status();
    const db = this.store.db;
    // push-only with nothing waiting: no network call at all
    if (opts.pushOnly && !db.get("SELECT 1 x FROM sync_queue WHERE status IN ('pending','failed') LIMIT 1")) return this.status();
    this.running = true;
    try {
      // anything left "syncing" by a crash goes back to pending
      db.run("UPDATE sync_queue SET status='pending' WHERE status='syncing'");
      const cloud = await this.getCloud();
      if (!cloud) { this.online = false; if (this.store.getState('cloud_configured')) this.store.setState('last_error', 'This computer has no saved cloud connection (it is not copied between computers). The owner must connect it once: open the sync panel and paste the Neon connection string.'); return this.status(); }
      await cloud.ping();
      this.online = true;
      this.queueSeedsOnce();
      const jobs = db.all("SELECT * FROM sync_queue WHERE status IN ('pending','failed') ORDER BY created_at, rowid");
      jobs.sort((a, b) => SYNC_TABLES.indexOf(a.table_name) - SYNC_TABLES.indexOf(b.table_name) || a.created_at.localeCompare(b.created_at));
      if (cloud.pushMany) {
        for (let i = 0; i < jobs.length; i += BATCH) {
          const chunk = jobs.slice(i, i + BATCH);
          for (const job of chunk) db.run("UPDATE sync_queue SET status='syncing', attempts=attempts+1 WHERE id=?", job.id);
          const items = chunk.map((job) => ({ job, row: db.get(`SELECT * FROM ${job.table_name} WHERE id=?`, job.record_id) ?? JSON.parse(job.payload) }));
          let results: any[];
          try {
            results = await cloud.pushMany(items.map(({ job, row }) => ({ table: job.table_name, id: job.record_id, base_version: job.base_version, row, force: !!job.conflict && job.status === 'pending' && JSON.parse(job.conflict).resolved === 'keep_local' })));
          } catch (e: any) {
            for (const job of chunk) db.run("UPDATE sync_queue SET status='failed', last_error=? WHERE id=?", String(e?.message ?? e), job.id);
            throw e;
          }
          let stop: string | null = null;
          items.forEach(({ job, row }, k) => {
            const res = results[k];
            if (!res) { db.run("UPDATE sync_queue SET status='pending' WHERE id=?", job.id); return; }
            if (res.status === 'error') { db.run("UPDATE sync_queue SET status='failed', last_error=? WHERE id=?", res.message, job.id); stop = stop ?? res.message; return; }
            this.applyPushResult(job, row, res);
          });
          if (stop) throw new Error(stop); // a record the cloud could not store: keep the rest queued, nothing is lost
        }
      } else {
        for (const job of jobs) {
          db.run("UPDATE sync_queue SET status='syncing', attempts=attempts+1 WHERE id=?", job.id);
          try {
            const row = db.get(`SELECT * FROM ${job.table_name} WHERE id=?`, job.record_id) ?? JSON.parse(job.payload);
            const res = await cloud.push({ table: job.table_name, id: job.record_id, base_version: job.base_version, row, force: !!job.conflict && job.status === 'pending' && JSON.parse(job.conflict).resolved === 'keep_local' });
            this.applyPushResult(job, row, res);
          } catch (e: any) {
            db.run("UPDATE sync_queue SET status='failed', last_error=? WHERE id=?", String(e?.message ?? e), job.id);
            throw e; // network/cloud failure: stop, keep the rest queued, nothing is lost
          }
        }
      }
      if (opts.pushOnly) { this.store.setState('last_error', null); return this.status(); }
      await this.pullAll(cloud);
      this.flagInventoryConflicts();
      this.store.setState('last_sync_at', new Date().toISOString());
      this.store.setState('last_error', null);
    } catch (e: any) {
      this.online = !/ECONN|ENOTFOUND|unreachable|timeout|EAI_AGAIN/i.test(String(e?.message)) && this.online;
      this.store.setState('last_error', String(e?.message ?? e));
    } finally { this.running = false; }
    return this.status();
  }

  private applyPushResult(job: any, row: Row, res: { status: string; cloud_row?: Row; reason?: string }) {
    const db = this.store.db;
    if (res.status === 'conflict') {
      db.run("UPDATE sync_queue SET status='requires_review', conflict=?, last_error=? WHERE id=?", JSON.stringify({ cloud_row: res.cloud_row, local_row: row, reason: res.reason }), res.reason, job.id);
      audit({ store: this.store, user: null }, 'sync.conflict', job.table_name, job.record_id, { reason: res.reason });
    } else db.run("UPDATE sync_queue SET status='synced', synced_at=?, last_error=NULL WHERE id=?", new Date().toISOString(), job.id);
  }

  /** Starter reference data (units, locations, product categories) is identical on every PC; send it to the cloud once so reports and the owner web app can name things. */
  /** Two offline computers can each issue the same stock. Movements are never merged or edited: after sync a negative balance is flagged for a person to resolve with an adjustment. */
  private flagInventoryConflicts() {
    const seen = new Set<string>();
    for (const n of negativeBalances(this.store) as any[]) {
      const k = `inv_conflict:${n.product_id}:${n.location_id}`; seen.add(k);
      if (this.store.getState(k) === String(n.qty_milli)) continue;
      this.store.setState(k, String(n.qty_milli));
      audit({ store: this.store, user: null }, 'inventory.conflict', 'stock_movements', n.product_id, { product: n.product_name, location: n.location_name, balance: fromMilli(n.qty_milli), unit: n.unit_abbr, hint: 'Stock went below zero after sync (two computers issued the same stock). Review the movements and post an adjustment.' });
    }
  }
  private queueSeedsOnce() {
    if (this.store.getState('seeds_queued') === '1') return;
    for (const t of ['units', 'product_categories', 'locations'] as const) for (const r of this.store.db.all<{ id: string }>(`SELECT id FROM ${t} WHERE device_id='seed'`)) this.store.queueExisting(t, r.id);
    this.store.setState('seeds_queued', '1');
  }

  private async pullAll(cloud: Cloud) {
    const db = this.store.db;
    let page = cloud.pageSize ?? PAGE;
    let cursor = this.store.getState('pull_cursor') ?? EPOCH;
    let pullErrors = Number(this.store.getState('pull_errors') ?? 0);
    // The cloud sends rows in the order they were last changed, not the order they were created. A booking can therefore arrive before the room
    // it points at (the room was edited later). Such a row cannot be saved yet, so it is set aside and tried again once the rest has arrived.
    let waiting: { table: SyncTable; row: Row }[] = [];
    const isParentMissing = (e: any) => /FOREIGN KEY/i.test(String(e?.message ?? e));
    for (let guard = 0; guard < 1000; guard++) {
      const rows = await cloud.pull(cursor, page);
      // Parent tables first (guests and rooms before bookings), then the whole page in ONE transaction: a big first download is many times faster
      // than one save per record, which matters on older computers. If anything in the page cannot be saved, the page is redone record by record.
      const mine = rows.filter((pr) => pr.row.device_id !== this.store.deviceId)
        .sort((a, b) => SYNC_TABLES.indexOf(a.table) - SYNC_TABLES.indexOf(b.table));
      let pageDone = false;
      if (mine.length > 1) { try { db.tx(() => { for (const pr of mine) this.applyRemote(pr.table, pr.row); }); pageDone = true; } catch { pageDone = false; } }
      if (!pageDone) for (const pr of mine) {
        try { db.tx(() => this.applyRemote(pr.table, pr.row)); }
        catch (e: any) {
          if (isParentMissing(e)) { waiting.push({ table: pr.table, row: pr.row }); continue; }
          pullErrors++; this.store.setState('last_error', `Could not apply ${pr.table} ${pr.row.id}: ${e?.message}`);
        }
      }
      const next = rows.length ? rows[rows.length - 1].received_at : cursor;
      const advanced = next > cursor;
      // A full page whose last record has the same timestamp as the cursor: too many records share one moment. Ask for a bigger page instead of stopping silently.
      if (!advanced && rows.length >= page) {
        if (page < 3000) { page = Math.min(page * 2, 3000); continue; }
        this.store.setState('last_error', 'The download could not move past a large batch of records saved at the same moment. Please contact support.'); pullErrors++;
      }
      cursor = next;
      this.store.setState('pull_cursor', cursor);
      if (rows.length < page || !advanced) break;
    }
    // Retry the set-aside rows until a full pass saves nothing new (a chain such as guest, booking, invoice may need several passes).
    for (let pass = 0; waiting.length && pass < 20; pass++) {
      const still: typeof waiting = [];
      for (const w of waiting) { try { db.tx(() => this.applyRemote(w.table, w.row)); } catch (e: any) { if (isParentMissing(e)) still.push(w); else { pullErrors++; this.store.setState('last_error', `Could not apply ${w.table} ${w.row.id}: ${e?.message}`); } } }
      if (still.length === waiting.length) break;
      waiting = still;
    }
    for (const w of waiting) { pullErrors++; this.store.setState('last_error', `Could not apply ${w.table} ${w.row.id}: the record it belongs to was not found in the cloud.`); }
    this.store.setState('pull_errors', String(pullErrors));
  }

  /** Cloud → local. Local unsynced work always wins until it has been pushed or reviewed. */
  private applyRemote(table: SyncTable, row: Row) {
    const db = this.store.db;
    db.exec('PRAGMA defer_foreign_keys = ON');
    const local = db.get(`SELECT version, device_id FROM ${table} WHERE id=?`, row.id);
    if (local && local.version >= row.version) return;
    const open = "status IN ('pending','failed','syncing','requires_review')";
    const dirty = db.get(`SELECT 1 x FROM sync_queue WHERE table_name=? AND record_id=? AND ${open}`, table, row.id);
    // An untouched starter record (units, categories, stores that every new device creates for itself) must give way to the cloud's copy, which may have been changed since.
    const pristineSeed = !!local && local.device_id === 'seed' && local.version === 1;
    if (dirty && !pristineSeed) return;
    if (dirty) db.run(`DELETE FROM sync_queue WHERE table_name=? AND record_id=? AND ${open}`, table, row.id);
    const cols = Object.keys(row);
    this.changeCount++;
    if (!local) db.run(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
    else db.run(`UPDATE ${table} SET ${cols.filter((c) => c !== 'id').map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.filter((c) => c !== 'id').map((c) => row[c]), row.id);
  }

  /** Fresh terminal: download everything the cloud holds. */
  async bootstrap(): Promise<SyncStatus> {
    this.store.setState('pull_cursor', EPOCH);
    return this.run();
  }

  listReview() {
    return this.store.db.all("SELECT * FROM sync_queue WHERE status='requires_review' ORDER BY created_at").map((q) => ({ ...q, conflict: q.conflict ? JSON.parse(q.conflict) : null, payload: undefined }));
  }
  listQueue(limit = 100) { return this.store.db.all("SELECT id, table_name, record_id, op, status, attempts, last_error, created_at, synced_at FROM sync_queue WHERE status<>'synced' ORDER BY created_at DESC LIMIT ?", limit); }

  /** Owner decision on a conflict. keep_local overwrites the cloud; use_cloud discards the local edit (kept in the audit trail). */
  resolve(queueId: string, choice: 'keep_local' | 'use_cloud', user: { id: string; username: string }) {
    const db = this.store.db;
    db.tx(() => {
      const q = db.get("SELECT * FROM sync_queue WHERE id=? AND status='requires_review'", queueId);
      if (!q) throw new Error('Conflict not found');
      const c = JSON.parse(q.conflict);
      if (choice === 'keep_local') {
        const newVersion = Math.max(c.cloud_row?.version ?? 0, c.local_row.version) + 1;
        db.run(`UPDATE ${q.table_name} SET version=? WHERE id=?`, newVersion, q.record_id);
        db.run("UPDATE sync_queue SET status='pending', base_version=?, conflict=?, last_error=NULL WHERE id=?", c.cloud_row?.version ?? 0, JSON.stringify({ ...c, resolved: 'keep_local' }), q.id);
      } else {
        const cols = Object.keys(c.cloud_row).filter((k) => k !== 'id');
        if (cols.length) db.run(`UPDATE ${q.table_name} SET ${cols.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...cols.map((k) => c.cloud_row[k]), q.record_id);
        db.run("UPDATE sync_queue SET status='synced', synced_at=?, conflict=? WHERE id=?", new Date().toISOString(), JSON.stringify({ ...c, resolved: 'use_cloud' }), q.id);
      }
      audit({ store: this.store, user: { id: user.id, username: user.username } as any }, 'sync.resolve', q.table_name, q.record_id, { choice });
    });
  }
}
