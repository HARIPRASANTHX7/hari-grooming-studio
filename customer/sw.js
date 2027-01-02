/* Mudizo customer app shell service worker.
   Cache ONLY the static shell for fast/offline open.
   Live data (Supabase API/auth, any cross-origin) is never cached. */
const CACHE = 'hg-customer-v89';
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

/* ---- Web Push (free VAPID, no paid service) ----
   Inert until Hari completes supabase/PUSH-SETUP.md (VAPID keys,
   push_subscriptions rows, send-push Edge Function). Payload from
   that function is JSON: { title, body, url, tag }. */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    try { data = { body: event.data.text() }; } catch (_) { data = {}; }
  }
  if (!data || typeof data !== 'object') data = {};
  const title = data.title || 'Mudizo';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: data.tag || 'mudizo',
      renotify: !!data.tag,
      data: { url: data.url || './' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || './';
  let target;
  try {
    target = new URL(raw, self.registration.scope);
    /* Never open an off-site URL from a push payload. */
    if (target.origin !== self.location.origin) {
      target = new URL('./', self.registration.scope);
    }
  } catch (e) {
    target = new URL('./', self.registration.scope);
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        const scopePath = new URL(self.registration.scope).pathname;
        for (const client of clients) {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === target.origin &&
              clientUrl.pathname.startsWith(scopePath)) {
            if ('navigate' in client && client.url !== target.href) {
              return client.navigate(target.href)
                .then((c) => (c || client).focus())
                .catch(() => client.focus());
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(target.href);
      })
  );
});

/* deploy trigger */

/* deploy trigger */
