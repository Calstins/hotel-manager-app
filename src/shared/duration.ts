export const lenText = (m: number) => { const h = Math.floor(m / 60), r = m % 60; return r ? `${h} hr ${r} min` : `${h} hr${h > 1 ? 's' : ''}`; };
/** Local clock time (HH:MM) of an ISO instant. */
export const clock = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
