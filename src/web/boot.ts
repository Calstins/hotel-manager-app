import './web.css';
import { call, startWorker, wireNetwork } from './bridge';
import { startTrialGuard } from './trial';

const root = () => document.getElementById('root')!;
startTrialGuard();
function problem(title: string, text: string, retry = true) {
  root().innerHTML = `<div style="min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,sans-serif;background:#11191f;color:#e8eef1"><div style="max-width:420px;text-align:center"><h1 style="font-size:20px;margin:0 0 8px">${title}</h1><p style="color:#b0bec7;line-height:1.5">${text}</p>${retry ? '<button id="retry" style="margin-top:16px;padding:10px 22px;border-radius:8px;border:0;background:#0d6f73;color:#fff;font-size:15px">Try again</button>' : ''}</div></div>`;
  document.getElementById('retry')?.addEventListener('click', () => location.reload());
}

(async () => {
  root().innerHTML = '<div style="min-height:100%;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;color:#5b6b76">Starting Hotel Manager...</div>';
  if (!window.isSecureContext && location.hostname !== 'localhost') return problem('Secure connection needed', 'Open this app through its https:// address so the browser can keep your data on this device.', false);
  let info;
  try { info = await startWorker(); }
  catch (e: any) {
    if (e?.code === 'LOCKED') return problem('Already open', 'Hotel Manager is already open in another tab or window of this browser. Close the other one, then try again.');
    return problem('This browser cannot run Hotel Manager', `${String(e?.message ?? e)}. Use a recent Chrome, Edge, Firefox or Safari.`);
  }
  (window as any).hotel = { call };
  (window as any).hotelWeb = { persistent: info.persistent, api: info.api };
  wireNetwork();
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  await import('@/main');
})();
