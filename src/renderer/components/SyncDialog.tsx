import { useEffect, useState } from 'react';
import { Cloud, CloudOff, Download, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Modal, Textarea } from '@/components/ui';
import { PasteButton } from '@/components/PasteButton';
import { useAuth, useToast } from '@/lib/providers';
import { SyncConflicts } from '@/components/SyncConflicts';

const ago = (iso?: string | null) => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/** Sync panel for every role: see how this computer stands, sync now, or re-download everything from the cloud. */
export function SyncDialog({ onClose, onStatus }: { onClose: () => void; onStatus?: (s: any) => void }) {
  const { can } = useAuth(); const toast = useToast(); const [s, setS] = useState<any>(null); const [busy, setBusy] = useState<'' | 'sync' | 'download' | 'connect'>(''); const [conn, setConn] = useState(''); const [review, setReview] = useState<any[]>([]);
  const load = async () => { try { const r = await api('sync.mini'); setS(r); onStatus?.(r); if (r.requires_review) { try { setReview(await api('sync.review')); } catch { setReview([]); } } else setReview([]); } catch (e: any) { toast.err(e.message); } };
  useEffect(() => { void load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, []);
  const act = async (kind: 'sync' | 'download' | 'connect', fn: () => Promise<any>, ok: string) => { setBusy(kind); try { const r = await fn(); const st = r?.counts ? r : await api('sync.mini'); setS(st); onStatus?.(st); (st.last_error && !st.online ? toast.err : toast.ok)(st.last_error && !st.online ? 'Could not reach the cloud — see the message in the panel.' : ok); } catch (e: any) { toast.err(e.message); } finally { setBusy(''); } };
  if (!s) return <Modal open onClose={onClose} title="Cloud sync"><p className="p-4 text-sm text-ink-500">Loading…</p></Modal>;
  const waiting = s.pending + s.failed + s.syncing; const connected = s.configured && s.has_connection; const canConnect = can('settings.manage');
  return (
    <Modal open onClose={onClose} title="Cloud sync" width="max-w-xl">
      <div className="space-y-3 text-sm">
        <div className={`flex items-center gap-2 rounded-lg p-3 ${connected && s.online ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{connected && s.online ? <Cloud className="h-5 w-5" /> : <CloudOff className="h-5 w-5" />}
          <div><div className="font-medium">{!connected ? 'Not connected to the cloud' : s.online ? 'Connected' : 'Offline or cannot reach the cloud'}</div><div className="text-xs">Last successful sync: {ago(s.last_sync_at)} · {waiting} change{waiting === 1 ? '' : 's'} waiting to upload{s.requires_review ? ` · ${s.requires_review} conflict(s) need the owner` : ''}</div></div></div>
        {review.length > 0 && <div className="max-h-80 overflow-y-auto"><SyncConflicts rows={review} canResolve={canConnect} onResolve={async (id, choice) => { try { await api('sync.resolve', id, choice); toast.ok('Done.'); await load(); } catch (e: any) { toast.err(e.message); } }} /></div>}
        {s.last_error && <div className="rounded-lg border border-orange-200 bg-orange-50 p-3 text-xs text-orange-900"><b>Last problem:</b> {s.last_error}</div>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={!connected || !!busy} loading={busy === 'sync'} onClick={() => act('sync', () => api('sync.now'), 'Sync finished.')}><RefreshCw className="h-4 w-4" />Sync now</Button>
          <Button variant="secondary" disabled={!connected || !!busy} loading={busy === 'download'} onClick={() => act('download', () => api('sync.download'), 'All data downloaded from the cloud.')}><Download className="h-4 w-4" />Download all data from cloud</Button></div>
        <p className="text-xs text-ink-500"><b>Sync now</b> sends this computer's work and fetches new changes. <b>Download all data</b> re-fetches everything the cloud holds (menu, pictures, staff, rooms, guests, history); nothing you have not yet uploaded is lost.</p>
        {!connected && (canConnect ? <div className="space-y-2 rounded-lg border border-ink-200 p-3"><div className="font-medium">Connect this computer</div><p className="text-xs text-ink-500">The connection is stored on each computer separately (it is never copied with the data). Paste the Neon connection string once.</p>
          <Textarea value={conn} onChange={(e: any) => setConn(e.target.value)} placeholder="postgresql://user:password@host/db?sslmode=require" /><div className="flex gap-2"><PasteButton onText={setConn} /><Button disabled={!conn.trim() || !!busy} loading={busy === 'connect'} onClick={() => act('connect', async () => { await api('sync.configure', conn.trim()); setConn(''); return api('sync.download'); }, 'Connected and data downloaded.')}>Connect and download</Button></div></div>
          : <p className="rounded-lg border border-ink-200 p-3 text-xs">This computer is not connected yet. Ask the owner to open this panel while signed in and paste the connection string.</p>)}
        <div className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600"><div className="mb-1 font-medium text-ink-700">Data on this computer (compare with another computer to check they match)</div>
          <div className="grid grid-cols-2 gap-x-6 sm:grid-cols-4">{Object.entries(s.counts).map(([k, v]) => <div key={k} className="flex justify-between"><span>{k.replace('_', ' ')}</span><b>{String(v)}</b></div>)}</div></div>
        <div className="flex justify-end"><Button variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Modal>
  );
}
