const VERSION = 'pacer-pwa-v8';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './leaflet/leaflet.css',
  './leaflet/leaflet.js',
  './leaflet/maplibre-gl.css',
  './leaflet/maplibre-gl.js',
  './leaflet/leaflet-maplibre-gl.js',
  './pacer-dark-style.json',
  './icons.js',
  './route-engine.js',
  './tracker.js',
  './maps.js',
  './app.js',
  './app.webmanifest',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    for (const asset of ASSETS) {
      try {
        const res = await fetch(asset, { cache: 'reload' });
        if (res.ok) await cache.put(asset, res);
      } catch (_) {}
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('pacer-pwa-') && key !== VERSION) {
        await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
