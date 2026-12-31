import { formatNaira, formatNairaCompact, nairaToKobo } from '@shared/money';
export { formatNaira, formatNairaCompact, nairaToKobo };
export const naira = (k: number | null | undefined) => formatNaira(k ?? 0);
export const nairaShort = (k: number | null | undefined) => formatNairaCompact(k ?? 0);
export const parseNaira = (v: string): number | null => { try { const k = nairaToKobo(v); return k; } catch { return null; } };
export const koboToInput = (k: number | null | undefined) => (k == null ? '' : (k / 100).toFixed(2));
export const dt = (iso?: string | null) => { if (!iso) return '—'; const d = new Date(iso); return isNaN(+d) ? iso : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
export const dOnly = (s?: string | null) => { if (!s) return '—'; const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); };
export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
export const METHOD_LABEL: Record<string, string> = { cash: 'Cash', transfer: 'Bank transfer', pos: 'POS', other: 'Other' };
/** thousandths → "1.5" (no trailing zeros) */
export const qty = (m: number | null | undefined) => { const v = (m ?? 0) / 1000; return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000); };
export const STATUS_TONE: Record<string, string> = { draft: 'draft', pending_approval: 'pending', approved: 'active', partially_approved: 'pending', rejected: 'void', issued: 'active', partially_received: 'pending', received: 'completed', fully_received: 'completed', completed: 'completed', cancelled: 'void', sent: 'active', posted: 'completed', open: 'active', closed: 'completed' };
