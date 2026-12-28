/** Matches picture file names to menu item names ("Goat Meat Pepper Soup.jpg" → "Goat Meat Pepper Soup"). */
const STOP = new Set(['and', 'with', 'the', 'of', 'in', 'a', 'on', 'for', 'x', 'copy', 'img', 'image', 'photo', 'pic']);
export const baseName = (file: string) => file.replace(/\.[a-z0-9]+$/i, '');
export function tokens(s: string): string[] {
  return baseName(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ')
    .filter((t) => t && !STOP.has(t) && !/^\d{1,2}$/.test(t)).map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));
}
export function score(a: string, b: string): number {
  const A = new Set(tokens(a)), B = new Set(tokens(b)); if (!A.size || !B.size) return 0;
  const inter = [...A].filter((t) => B.has(t)).length; if (!inter) return 0;
  const jac = inter / new Set([...A, ...B]).size; const subset = inter === A.size || inter === B.size;
  return jac === 1 ? 1 : Math.min(0.99, jac + (subset ? 0.15 : 0));
}
export interface Pair { file: File; itemId: string | null; score: number }
/** Best item for each file; an item is given to only one file (the best match), the rest stay unmatched. */
export function matchFiles(files: File[], items: { id: string; name: string }[], threshold = 0.6): Pair[] {
  const cand = files.map((file) => { let best: { id: string; s: number } | null = null; for (const it of items) { const s = score(file.name, it.name); if (s >= threshold && (!best || s > best.s)) best = { id: it.id, s }; } return { file, best }; });
  const taken = new Map<string, number>();
  for (const [i, c] of cand.entries()) if (c.best) { const cur = taken.get(c.best.id); if (cur === undefined || c.best.s > (cand[cur].best?.s ?? 0)) taken.set(c.best.id, i); }
  return cand.map((c, i) => (c.best && taken.get(c.best.id) === i ? { file: c.file, itemId: c.best.id, score: c.best.s } : { file: c.file, itemId: null, score: 0 }));
}
