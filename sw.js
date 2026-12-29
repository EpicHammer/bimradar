/* BimRadar service worker — caches the app shell for instant, installable loads.
   Live data (/api/, basemap tiles, Photon) is never cached: it must stay fresh.
   Bump CACHE when index.html or the pinned MapLibre version changes. */
const CACHE = 'bimradar-v47';
const SHELL = [
  './', './index.html', './data/lines.json', './data/carto_hide.json', './manifest.json',
  './icons/icon-192.png?v=3', './icons/icon-512.png?v=3', './icons/icon-180.png?v=3', './icons/icon-32.png?v=4',
  './vendor/maplibre-gl.js?v=4.7.1', './vendor/maplibre-gl.css?v=4.7.1'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(SHELL.map(u => c.add(u))))  // one bad URL mustn't fail the install
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                 // a trip search or a reminder — leave it alone
  const url = new URL(req.url);

  // navigations: network-first, fall back to the cached shell when offline
  // (not for the pages in folders: the shell's relative paths would not hold there)
  if (req.mode === 'navigate') {
    if (/\/(app|privacy|support|licences)\/$/.test(url.pathname)) return;
    e.respondWith(fetch(req).catch(() => caches.match('./index.html')));
    return;
  }
  // live data must never come from cache
  if (url.pathname.includes('/api/')) return;
  // same-origin assets: cache-first, and refresh the cache in the background
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(resp => {
        if (resp.ok) { const cl = resp.clone(); caches.open(CACHE).then(c => c.put(req, cl)); }
        return resp;
      }).catch(() => hit))
    );
    return;
  }
  // everything else (tiles, Photon, fonts): straight to the network
});

// One-shot departure reminders. The push arrives EMPTY (no payload encryption
// on the server); the text lives in a per-subscription file keyed by the
// SHA-256 of our push endpoint.
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let msg = { title: 'BimRadar', body: 'Your Bim is about to leave.' };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
      const hex = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
      const r = await fetch('./api/pushmsg/' + hex + '.json', { cache: 'no-store' });
      if (r.ok) msg = await r.json();
    } catch (err) {}
    await self.registration.showNotification(msg.title, {
      body: msg.body, icon: './icons/icon-192.png?v=3', badge: './icons/badge-96.png', tag: 'bimradar-dep' });
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs[0] ? cs[0].focus() : self.clients.openWindow('./')));
});
