// Shine Thit Shop Management service worker. Plain, dependency-free: no Workbox,
// no Vite assets. APP_VERSION must change on every release so the
// browser detects a new worker by byte comparison.
var APP_VERSION = 'v3.2';
var CACHE_NAME = 'st-pos-v3.2';

var PRECACHE_URLS = [
  '/',
  '/pos',
  '/inventory',
  '/vouchers',
  '/returns',
  '/assets',
  '/suppliers',
  '/cash',
  '/credits',
  '/expenses',
  '/customers',
  '/analysis',
  '/settings',
  '/quotations',
  '/fees',
  '/courses',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/logo.svg'
];

self.addEventListener('install', function (event) {
  // Never skip waiting on install: a new worker takes over only
  // after an explicit SKIP_WAITING message from the page.
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(PRECACHE_URLS);
    }).catch(function (err) {
      try { caches.delete(CACHE_NAME); } catch (e) {}
      throw err;
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.filter(function (name) {
        return name !== CACHE_NAME;
      }).map(function (name) {
        return caches.delete(name);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // version.json must always reach the network: never serve a
  // cached copy, or the update check would read a stale version.
  if (url.pathname === '/version.json') return;

  // API routes (including /api/manifest): network-first, no caching.
  if (url.pathname.indexOf('/api/') === 0) {
    event.respondWith(
      fetch(request).catch(function () {
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      })
    );
    return;
  }

  // Navigations: network-first, cached shell fallback offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(function (response) {
        return response;
      }).catch(function () {
        return caches.match(request).then(function (cached) {
          if (cached) return cached;
          return caches.match('/').then(function (shell) {
            if (shell) return shell;
            return new Response('Offline - app shell not cached yet', { status: 408, headers: { 'Content-Type': 'text/plain' } });
          });
        });
      })
    );
    return;
  }

  var isStatic = url.pathname.indexOf('/_next/static/') === 0
    || url.pathname.indexOf('/icons/') === 0
    || url.pathname.indexOf('/fonts/') === 0
    || url.pathname.slice(-4) === '.png'
    || url.pathname.slice(-4) === '.svg'
    || url.pathname.slice(-4) === '.ico'
    || url.pathname.slice(-6) === '.woff2'
    || url.pathname.slice(-4) === '.ttf';
  var isGoogleFonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';

  // Static assets and Google Fonts: stale-while-revalidate.
  if (isStatic || isGoogleFonts) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        var network = fetch(request).then(function (response) {
          if (response && response.status === 200) {
            var clone = response.clone();
            caches.open(CACHE_NAME).then(function (cache) {
              cache.put(request, clone);
            }).catch(function () {});
          }
          return response;
        }).catch(function () { return cached; });
        return cached || network;
      })
    );
    return;
  }

  // Everything else: network-first, no caching.
  event.respondWith(
    fetch(request).catch(function () {
      return caches.match(request).then(function (cached) {
        if (cached) return cached;
        return new Response('Offline resource not available', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      });
    })
  );
});
