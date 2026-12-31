/** All money is stored and calculated as integer kobo (1 NGN = 100 kobo). Never floats. */
export const MAX_AMOUNT_KOBO = 2_000_000_000; // N20,000,000 per single amount (fits 32-bit Int in the cloud schema)

export function nairaToKobo(input: string | number): number {
  const s = String(input).trim().replace(/[₦,\s]/g, '');
  if (!/^-?\d+(\.\d{0,2})?$/.test(s)) throw new Error(`Invalid amount: "${input}"`);
  const neg = s.startsWith('-');
  const [w, f = ''] = s.replace('-', '').split('.');
  const kobo = parseInt(w, 10) * 100 + parseInt((f + '00').slice(0, 2), 10);
  return neg ? -kobo : kobo;
}

export function formatNaira(kobo: number | null | undefined, opts: { symbol?: boolean } = {}): string {
  const k = Math.round(kobo ?? 0);
  const neg = k < 0;
  const abs = Math.abs(k);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 100).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${opts.symbol === false ? '' : '₦'}${whole}.${frac}`;
}

/** basis-point percentage of an integer amount, rounded half-up. */
export function percentOf(kobo: number, bps: number): number {
  return Math.round((kobo * bps) / 10000);
}

/**
 * Short form for big headline figures so they fit a dashboard card: N898K, N1.25M, N2.4B.
 * Amounts under N100,000 keep their full form (with kobo). Always paired with the full amount as a tooltip where shown.
 */
export function formatNairaCompact(kobo: number | null | undefined, opts: { threshold?: number } = {}): string {
  const k = Math.round(kobo ?? 0);
  const n = Math.abs(k) / 100;
  if (n < (opts.threshold ?? 100_000)) return formatNaira(k);
  const units: [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  let i = units.findIndex(([v]) => n >= v);
  const trim = (x: number) => String(Math.round(x * 100) / 100);
  let out = trim(n / units[i][0]);
  if (Number(out) >= 1000 && i > 0) { i -= 1; out = trim(n / units[i][0]); } // 999,999.9K -> 1M
  return `${k < 0 ? '-' : ''}₦${out}${units[i][1]}`;
}
