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
