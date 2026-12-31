const CACHE_NAME = 'recipe-index-v16';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './cloud-sync.js',
  './firebase-applet-config.json',
  './manifest.json',
  './data/recipes.json',
  './icons/favicon-64.png?v=2',
  './icons/app-icon-180.png?v=2',
  './icons/app-icon-192.png?v=2',
  './icons/app-icon-512.png?v=2'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cache-first for immutable versioned Firebase SDK modules so offline persistence works in airplane mode
  if (url.origin === 'https://www.gstatic.com' && url.pathname.startsWith('/firebasejs/11.6.0/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Network-first for JSON & HTML so recipe edits appear right away when online
  if (
    request.mode === 'navigate' ||
    url.pathname.endsWith('.json') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css')
  ) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // Cache-first for optimized recipe photos and icons using clean same-origin URL
  event.respondWith(
    caches.match(request.url).then((cached) => {
      if (cached) return cached;
      return fetch(request.url).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request.url, copy));
        }
        return response;
      });
    })
  );
});
