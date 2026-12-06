// Centauri phone page: keeps a copy of the page on the phone so it opens even with the laptop off.
// Only covers the phone page (registered with scope "/phone"), never the laptop dashboard.
// API calls are not touched here: the page itself saves changes on the phone and sends them later.
'use strict';
const CACHE = 'centauri-phone-v3';
const SHELL = ['phone.html', 'phone.webmanifest', 'brand/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // API calls go straight to the laptop
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/audio/')) return;
  e.respondWith(networkFirst(req));
});

// Try the laptop first (so updates show up); if it doesn't answer within 4 seconds, use the saved copy.
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 4000)),
    ]);
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    return hit || Response.error();
  }
}
