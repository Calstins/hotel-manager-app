/**
 * Trial-period guard. Active only on the temporary address (hotel-manager-app.pages.dev and its preview
 * addresses). It shows a countdown bar on every page, and when the deadline passes it covers the whole
 * app with a payment notice and makes the app inert (nothing can be clicked or typed into).
 * The permanent address and localhost are never affected.
 */
export const TRIAL_HOST = 'hotel-manager-app.pages.dev';
/** End of 3 January 2027, Lagos time (that is, 12 midnight at the start of 4 January). */
export const TRIAL_DEADLINE = Date.parse('2027-01-04T00:00:00+01:00');
const PHONE = '07044140721', SITE = 'calstins.com', PERMANENT = 'https://deprof.ayohotel.com';

export const isTrialHost = (h: string) => h === TRIAL_HOST || h.endsWith('.' + TRIAL_HOST);

/** Colour stage: the nearer the deadline, the stronger the colour. */
export function stage(ms: number): { name: string; bg: string; pulse: boolean } {
  const H = 3600e3;
  if (ms <= 0) return { name: 'ended', bg: '#7f1d1d', pulse: false };
  if (ms <= H) return { name: 'final-hour', bg: '#7f1d1d', pulse: true };
  if (ms <= 6 * H) return { name: 'critical', bg: '#b91c1c', pulse: false };
  if (ms <= 24 * H) return { name: 'urgent', bg: '#b45309', pulse: false };
  if (ms <= 72 * H) return { name: 'warning', bg: '#8a5a00', pulse: false };
  return { name: 'calm', bg: '#0d5c63', pulse: false };
}
export function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}
const p2 = (n: number) => String(n).padStart(2, '0');

export function startTrialGuard() {
  const host = location.hostname;
  // Test hook for the developer only: works on localhost, never on a real address.
  const local = host === 'localhost' || host === '127.0.0.1';
  const raw = local ? new URLSearchParams(location.search).get('trialpreview') : null;
  const preview = raw !== null && raw !== '' ? Number(raw) : NaN;
  if (!isTrialHost(host) && !(local && Number.isFinite(preview))) return;

  // Time comes from the web server when possible, so changing the PC's clock does not extend the trial.
  let offset = 0; const LS = 'hm_trial_seen';
  const seen = () => { try { return Number(localStorage.getItem(LS)) || 0; } catch { return 0; } };
  const now = () => {
    if (Number.isFinite(preview)) return TRIAL_DEADLINE - preview * 1000 + (performance.now() - t0);
    const t = Math.max(Date.now() + offset, seen()); try { localStorage.setItem(LS, String(t)); } catch { /* ignore */ }
    return t;
  };
  const t0 = performance.now();
  const sync = async () => {
    try { const r = await fetch(`./manifest.webmanifest?t=${Date.now()}`, { method: 'HEAD', cache: 'no-store' }); const d = r.headers.get('date'); if (d) offset = Date.parse(d) - Date.now(); } catch { /* offline: device clock */ }
  };
  sync(); setInterval(sync, 10 * 60 * 1000);

  const css = document.createElement('style');
  css.textContent = `html,body{height:100%}body.trial-on{display:flex;flex-direction:column;margin:0}body.trial-on #root{flex:1 1 0;min-height:0;height:auto}
#trial-bar{flex:none;color:#fff;font:600 13px/1.35 system-ui,sans-serif;padding:7px 14px;display:flex;flex-wrap:wrap;gap:4px 16px;align-items:center;justify-content:center;text-align:center;transition:background .6s}
#trial-bar b.t{font-variant-numeric:tabular-nums;font-size:15px;letter-spacing:.02em;background:rgba(255,255,255,.18);padding:2px 9px;border-radius:6px}
#trial-bar.pulse{animation:trialpulse 1.2s ease-in-out infinite}@keyframes trialpulse{50%{filter:brightness(1.35)}}
#trial-end{position:fixed;inset:0;z-index:2147483647;background:#172532;display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto;font-family:system-ui,sans-serif}
#trial-end .c{max-width:560px;background:#fff;color:#172532;border-radius:14px;padding:30px 32px;box-shadow:0 20px 60px rgba(0,0,0,.45);border-top:6px solid #57A567}
#trial-end h1{margin:0 0 10px;font-size:22px}#trial-end p{margin:0 0 12px;font-size:15px;line-height:1.55}
#trial-end .k{background:#f0f6f5;border-radius:10px;padding:12px 16px;font-size:15px;line-height:1.7}#trial-end .s{font-size:12.5px;color:#55656f;margin-top:14px}
@media print{#trial-bar{display:none}}`;
  document.head.appendChild(css);
  document.body.classList.add('trial-on');
  const bar = document.createElement('div'); bar.id = 'trial-bar'; bar.setAttribute('role', 'status');
  document.body.insertBefore(bar, document.body.firstChild);
  let ended = false;

  const showEnd = () => {
    const root = document.getElementById('root'); if (root) { root.setAttribute('inert', ''); root.setAttribute('aria-hidden', 'true'); }
    if (document.getElementById('trial-end')) return;
    const o = document.createElement('div'); o.id = 'trial-end'; o.setAttribute('role', 'alertdialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-labelledby', 'trial-h');
    o.innerHTML = `<div class="c"><h1 id="trial-h">Your trial period has ended</h1>
<p>Thank you for taking the time to test Hotel Manager. The seven-day trial ended at midnight on 3 January 2027, and the application is now paused.</p>
<p>To continue, please settle the outstanding balance with Calstins Ltd. Once payment is confirmed, your hotel will move to its permanent address on our managed AyoHotel platform:</p>
<div class="k"><b>${PERMANENT.replace('https://', '')}</b></div>
<p style="margin-top:14px">We would be glad to help with any question about payment or the transition.</p>
<div class="k"><b>Calstins Ltd</b>, Abuja<br>Phone: <a href="tel:${PHONE}" style="color:#0d5c63;font-weight:700">${PHONE}</a><br>Website: ${SITE}</div>
<div class="s">Your hotel's records have not been deleted. Access resumes once the balance is settled.</div></div>`;
    document.body.appendChild(o);
  };

  const tick = () => {
    const ms = TRIAL_DEADLINE - now(), st = stage(ms);
    bar.style.background = st.bg; bar.classList.toggle('pulse', st.pulse); bar.dataset.stage = st.name;
    if (ms <= 0) {
      bar.innerHTML = '<b>Trial period ended.</b> <span>Please contact Calstins Ltd to settle the balance.</span>';
      ended = true; showEnd(); return;
    }
    const q = parts(ms);
    const left = `${q.d > 0 ? q.d + (q.d === 1 ? ' day ' : ' days ') : ''}${p2(q.h)}:${p2(q.m)}:${p2(q.s)}`;
    bar.innerHTML = `<span>Trial period ends in</span><b class="t">${left}</b><span>on 3 January 2027, midnight. Kindly settle the outstanding balance to avoid interruption: Calstins Ltd, ${PHONE}</span>`;
  };
  tick(); setInterval(tick, 1000);
  // If the notice is removed from the page, put it back.
  new MutationObserver(() => { if (ended) showEnd(); if (!document.getElementById('trial-bar')) document.body.insertBefore(bar, document.body.firstChild); }).observe(document.body, { childList: true });
  new MutationObserver(() => { const r = document.getElementById('root'); if (ended && r && !r.hasAttribute('inert')) r.setAttribute('inert', ''); }).observe(document.getElementById('root')!, { attributes: true });
}
