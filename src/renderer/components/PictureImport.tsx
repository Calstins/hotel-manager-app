import { useMemo, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { api } from '@/lib/api';
import { shrinkImage } from '@/lib/image';
import { matchFiles, type Pair } from '@/lib/match';
import { Button, Modal, Select } from '@/components/ui';
import { useToast } from '@/lib/providers';

const IMG = /\.(jpe?g|png|webp)$/i;
/** Pick a folder of product photos; file names are matched to menu items and saved as their pictures. */
export function PictureImportDialog({ items, onClose, onDone }: { items: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const [pairs, setPairs] = useState<Pair[] | null>(null); const [replace, setReplace] = useState(false); const [busy, setBusy] = useState(false); const [progress, setProgress] = useState(0); const [skipped, setSkipped] = useState(0);
  const targets = useMemo(() => items.filter((m) => replace || !m.image), [items, replace]);
  const byId = useMemo(() => new Map(items.map((m: any) => [m.id, m])), [items]);
  function pick(list: FileList | null) {
    const all = Array.from(list ?? []); const imgs = all.filter((f) => IMG.test(f.name)); setSkipped(all.length - imgs.length);
    setPairs(matchFiles(imgs, items.map((m: any) => ({ id: m.id, name: m.name }))));
  }
  // When "replace" is off, pairs pointing at items that already have a picture are ignored on save.
  const effective = (pairs ?? []).filter((p) => p.itemId && (replace || !byId.get(p.itemId)?.image));
  async function apply() {
    setBusy(true); let ok = 0, fail = 0;
    for (const [i, p] of effective.entries()) {
      setProgress(i + 1);
      try { const m: any = byId.get(p.itemId!); const image = await shrinkImage(p.file);
        await api('pos.saveItem', { id: m.id, category_id: m.category_id, name: m.name, price_kobo: m.price_kobo, station: m.station, is_available: !!m.is_available, is_active: !!m.is_active, image }); ok++; } catch { fail++; }
    }
    setBusy(false); (fail ? toast.err : toast.ok)(`${ok} picture${ok === 1 ? '' : 's'} added${fail ? `, ${fail} failed` : ''}.`); onDone(); onClose();
  }
  return (
    <Modal open onClose={busy ? () => {} : onClose} title="Import item pictures" width="max-w-3xl">
      <div className="space-y-3 text-sm">
        <p className="text-ink-600">Choose the folder that contains your menu photos (you can pick the main folder with sub-folders). Each picture is matched to a menu item by its file name, e.g. <i>Goat Meat Pepper Soup.jpg</i> → <i>Goat Meat Pepper Soup</i>. You can review the matches before saving.</p>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-ink-300 bg-white px-3 py-2 font-medium hover:bg-ink-50"><FolderOpen className="h-4 w-4" />Choose folder…
          <input type="file" className="hidden" multiple accept="image/*" {...({ webkitdirectory: '', directory: '' } as any)} onChange={(e) => { pick(e.target.files); e.target.value = ''; }} /></label>
        <label className="ml-3 inline-flex items-center gap-2"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />Replace pictures that already exist</label>
        {pairs && <>
          <div className="flex gap-4 text-xs text-ink-500"><span>{pairs.length} pictures found{skipped ? ` (${skipped} non-picture files ignored)` : ''}</span><span className="text-emerald-700">{effective.length} will be saved</span><span>{pairs.filter((p) => !p.itemId).length} unmatched</span></div>
          <div className="max-h-80 overflow-y-auto rounded-lg border border-ink-200">
            <table className="w-full text-left"><thead className="sticky top-0 bg-ink-50 text-xs uppercase text-ink-500"><tr><th className="px-3 py-2">Picture file</th><th className="px-3 py-2">Menu item</th></tr></thead>
              <tbody className="divide-y divide-ink-100">{pairs.map((p, i) => (<tr key={i}><td className="px-3 py-1.5">{p.file.name}</td><td className="px-3 py-1.5">
                <Select value={p.itemId ?? ''} onChange={(e) => setPairs((cur) => cur!.map((x, j) => (j === i ? { ...x, itemId: e.target.value || null } : x)))}>
                  <option value="">— skip —</option>{(p.itemId && !targets.some((t: any) => t.id === p.itemId) ? [byId.get(p.itemId)!] : []).concat(targets).map((m: any) => <option key={m.id} value={m.id}>{m.name}{m.image ? ' (has picture)' : ''}</option>)}
                </Select></td></tr>))}</tbody></table></div></>}
        <div className="flex justify-end gap-2 pt-1"><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={apply} disabled={busy || !effective.length}>{busy ? `Saving ${progress}/${effective.length}…` : `Save ${effective.length} picture${effective.length === 1 ? '' : 's'}`}</Button></div>
      </div>
    </Modal>
  );
}
