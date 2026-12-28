import { api } from './api';

export interface FileOut { filename: string; mime: string; base64: string }
/** Saves a generated file: a Save-as box in the desktop app, a normal browser download otherwise. Returns false if the user cancelled. */
export async function saveFile(file: FileOut): Promise<boolean> {
  try { const r = await api('file.save', file); return !!r?.ok; }
  catch (e: any) {
    if (e?.code !== 'UNKNOWN_CHANNEL' && e?.code !== 'NOT_FOUND' && !/unknown|no handler/i.test(String(e?.message))) throw e;
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0)); const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
    const a = document.createElement('a'); a.href = url; a.download = file.filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); return true;
  }
}
/** Lets the user choose a spreadsheet; returns its bytes (base64) for the app to check. Null if cancelled. */
export function pickSheet(): Promise<{ name: string; data: string } | null> {
  return new Promise(async (resolve) => {
    try { const r = await api('file.openSheet'); if (r !== undefined) return resolve(r ?? null); } catch (e: any) { if (!/unknown|no handler|not found/i.test(String(e?.message)) && e?.code !== 'UNKNOWN_CHANNEL') throw e; }
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.xlsx,.csv,.txt';
    i.onchange = () => { const f = i.files?.[0]; if (!f) return resolve(null); const rd = new FileReader(); rd.onload = () => resolve({ name: f.name, data: String(rd.result).split(',')[1] ?? '' }); rd.readAsDataURL(f); };
    i.addEventListener('cancel', () => resolve(null)); i.click();
  });
}
