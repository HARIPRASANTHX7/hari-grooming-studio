/* Mudizo customer app shell service worker.
   Cache ONLY the static shell for fast/offline open.
   Live data (Supabase API/auth, any cross-origin) is never cached. */
const CACHE = 'hg-customer-v54';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './splash-boot.js',
  './logo.png',
  './kural-data.js',
  './logo.svg',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  '../shared/config.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('hg-customer-') && k !== CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  /* Never touch Supabase API/auth or any cross-origin request. */
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    /* Network-first: fresh page when online, shell when offline. */
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html', { ignoreSearch: true }))
    );
    return;
  }

  /* Static shell assets: stale-while-revalidate. This also runtime-
     caches the on-demand kural meaning files (kural-hi/te/ml/kn.js)
     after first use, without bloating the install shell. */
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(request).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
