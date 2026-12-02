// Anchor service worker: cache the app shell so the QR-code demo opens
// instantly on a phone. Never caches /api/breakdown responses.
// Versioned cache name — bump on every deploy so stale caches are evicted.
const CACHE = 'anchor-v2';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // LLM proxy: never cache, never store (stateless rule).
  if (url.pathname.startsWith('/api/')) return;

  // 4.3: navigations use network-first so phones pick up new deploys
  // immediately; the cache only serves offline. index.html is not hashed,
  // so cache-first navigations would keep stale builds after redeploy.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          // Cache only successful same-origin responses, never errors.
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Static assets (immutable hashed builds): cache-first.
  if (event.request.method === 'GET') {
    event.respondWith(
      caches.match(event.request).then(
        (hit) =>
          hit ??
          fetch(event.request).then((res) => {
            // Cache only successful same-origin responses, never errors or
            // opaque cross-origin bodies.
            if (res.ok && res.type === 'basic') {
              const copy = res.clone();
              caches.open(CACHE).then((cache) => cache.put(event.request, copy));
            }
            return res;
          }),
      ),
    );
  }
});
