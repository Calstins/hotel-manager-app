import { useState } from 'react';
import { Download, FileDown, FileUp, FileSpreadsheet } from 'lucide-react';
import { api } from '@/lib/api';
import { saveFile, pickSheet } from '@/lib/files';
import { useAction, useAuth, useToast } from '@/lib/providers';

/** The permission a role needs to import into each list (same rule as the server). */
const IMPORT_PERM: Record<string, string> = { guests: 'guests.manage', rooms: 'rooms.manage', menu: 'pos.menu_manage', products: 'products.manage', suppliers: 'suppliers.manage', expenses: 'expenses.manage' };
import { Badge, Button, DataTable, Modal } from '@/components/ui';

type Result = { dry: boolean; total: number; created: number; skipped: number; failed: number; issues: { row: number; status: string; message: string }[]; ignored_columns: string[] };

/** Import (roles that may add that kind of record) and Export (owner only) for one spreadsheet-able list. */
export function SheetTools({ entity, label, onDone, importOnly, size = 'md' }: { entity: string; label: string; onDone?: () => void; importOnly?: boolean; size?: 'sm' | 'md' }) {
  const { session } = useAuth(); const owner = session?.user.role === 'owner'; const canImport = !!session?.perms.includes(IMPORT_PERM[entity] ?? ''); const { run, busy } = useAction(); const toast = useToast(); const [open, setOpen] = useState(false);
  const exp = async (fmt: 'xlsx' | 'csv') => { const f = await run(() => api('sheet.export', entity, fmt)); if (f && (await saveFile(f))) toast.ok(`${label} exported.`); };
  return (<>
    {canImport && <Button size={size} variant="secondary" onClick={() => setOpen(true)} title={`Add many ${label.toLowerCase()} at once from Excel`}><FileUp className="h-4 w-4" />Import</Button>}
    {owner && !importOnly && <Button size={size} variant="secondary" loading={busy} onClick={() => exp('xlsx')} title="Download everything in this list as an Excel file (owner only)"><FileDown className="h-4 w-4" />Export</Button>}
    {open && <ImportDialog entity={entity} label={label} onClose={() => setOpen(false)} onDone={() => { onDone?.(); window.dispatchEvent(new Event('data-imported')); }} />}</>);
}

export function ImportDialog({ entity, label, onClose, onDone }: { entity: string; label: string; onClose: () => void; onDone: () => void }) {
  const { run, busy } = useAction(); const toast = useToast(); const [file, setFile] = useState<{ name: string; data: string } | null>(null); const [res, setRes] = useState<Result | null>(null); const [done, setDone] = useState<Result | null>(null);
  const template = async (fmt: 'xlsx' | 'csv') => { const f = await run(() => api('sheet.template', entity, fmt)); if (f && (await saveFile(f))) toast.ok('Template saved. Fill it in, then choose it here.'); };
  const choose = async () => { const f = await pickSheet(); if (!f) return; setFile(f); setDone(null); setRes(null); const r = await run(() => api('sheet.import', entity, f, { dry: true })); if (r) setRes(r); };
  const go = async () => { const r = await run(() => api('sheet.import', entity, file, { dry: false })); if (r) { setDone(r); setRes(null); onDone(); } };
  const shown = done ?? res; const nothing = shown && shown.created === 0;
  return (<Modal open onClose={onClose} width="max-w-2xl" title={`Import ${label.toLowerCase()} from a spreadsheet`} description="Existing records are never changed. Rows already in the app are skipped." footer={<><Button variant="secondary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</Button>
      {!done && <Button loading={busy} disabled={!res || !!nothing} onClick={go}>{res ? `Import ${res.created} new ${res.created === 1 ? 'row' : 'rows'}` : 'Import'}</Button>}</>}>
    <div className="space-y-4">
      <div className="rounded-lg border border-ink-200 bg-ink-50 p-3"><div className="mb-2 text-sm font-medium">1. Download the template</div><p className="mb-2 text-xs text-ink-500">It has the right column headings, an example row and an Instructions sheet. Delete the example row, then add your records.</p>
        <div className="flex gap-2"><Button size="sm" variant="secondary" onClick={() => template('xlsx')}><Download className="h-4 w-4" />Excel template</Button><Button size="sm" variant="ghost" onClick={() => template('csv')}><FileSpreadsheet className="h-4 w-4" />CSV template</Button></div></div>
      <div className="rounded-lg border border-ink-200 p-3"><div className="mb-2 text-sm font-medium">2. Choose your filled-in file</div><div className="flex items-center gap-3"><Button loading={busy && !res && !done} onClick={choose}><FileUp className="h-4 w-4" />{file ? 'Choose another file' : 'Choose file…'}</Button>{file && <span className="truncate text-sm text-ink-600">{file.name}</span>}</div>
        <p className="mt-1 text-xs text-ink-400">Excel (.xlsx) or CSV. You will see a check of every row before anything is saved.</p></div>
      {shown && <div className="rounded-lg border border-ink-200 p-3"><div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium">{done ? '3. Done' : '3. Check'}<Badge tone="active">{shown.created} {done ? 'added' : 'will be added'}</Badge>{shown.skipped > 0 && <Badge tone="pending">{shown.skipped} skipped</Badge>}{shown.failed > 0 && <Badge tone="failed">{shown.failed} with problems</Badge>}</div>
        {shown.ignored_columns.length > 0 && <p className="mb-2 text-xs text-ink-500">Columns not recognised and ignored: {shown.ignored_columns.join(', ')}.</p>}
        {!!shown.issues.length && <div className="max-h-56 overflow-y-auto"><DataTable dense rows={shown.issues} rowKey={(i: any) => `${i.row}-${i.message}`} columns={[{ key: 'r', header: 'Row', cell: (i: any) => i.row }, { key: 's', header: '', cell: (i: any) => <Badge tone={i.status === 'failed' ? 'failed' : 'pending'}>{i.status === 'failed' ? 'Problem' : 'Skipped'}</Badge> }, { key: 'm', header: 'Why', cell: (i: any) => i.message }]} /></div>}
        {!done && shown.failed > 0 && shown.created > 0 && <p className="mt-2 text-xs text-ink-500">Rows with problems are left out. Fix them in your file and import again; rows already added will be skipped.</p>}
        {!done && nothing && <p className="mt-2 text-xs text-orange-700">Nothing new to add from this file.</p>}</div>}
    </div></Modal>);
}
