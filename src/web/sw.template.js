/* Hotel Manager offline shell. The data itself lives in the app's local database; this only keeps the app files available without a connection. */
const VERSION = '__VERSION__';
const CACHE = `hotel-manager-${VERSION}`;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('hotel-manager-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url); if (url.origin !== self.location.origin) return; // the cloud gateway is never cached
  if (req.mode === 'navigate') {
    // open instantly from the saved copy; refresh the saved copy in the background when online
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = (await c.match('./index.html')) || (await c.match('./'));
      const net = fetch(req).then((r) => { if (r.ok) c.put('./index.html', r.clone()); return r; }).catch(() => null);
      return hit || (await net) || new Response('Offline', { status: 503 });
    }));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return r; })));
});
