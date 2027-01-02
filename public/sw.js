/* MotoComm service worker — PWA-lite app-shell cache.
 *
 * Strategy:
 *   - Navigations (index.html) and config.json: network-first, falling back to the cached
 *     shell when the server is restarting or briefly unreachable mid-ride.
 *   - Same-origin statics (css, fonts, icons, manifest): cache-first,
 *     filled on first use.
 *
 * Bump CACHE_VERSION whenever shipped static assets change (styles.css,
 * fonts, icons) so riders pick them up on their next load. index.html is
 * always revalidated network-first, so it never goes stale here.
 *
 * NOTE: Chrome refuses service worker registration on a self-signed origin
 * reached via "proceed anyway" — registration fails quietly there. It works
 * once the cert is trusted on the phone, and always on the online server.
 */
const CACHE_VERSION = 'motocomm-v2.1.0';
const APP_SHELL = [
  '/',
  '/css/styles.css',
  '/js/qrcode.js',
  '/js/pcm-worklet.js',
  '/js/account.js',
  '/config.json',
  '/media/night-ride.jpg',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-maskable.svg',
  '/icons/icon-192.png',
  '/fonts/poppins-400.woff2',
  '/fonts/poppins-600.woff2',
  '/fonts/poppins-800.woff2',
  '/fonts/phosphor-regular.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/socket.io/')) return; // signaling — never cache

  if (url.pathname.endsWith('.mp4')) return; // phones fetch video in parts, which the cache can't hold

  if (req.mode === 'navigate' || url.pathname === '/config.json') {
    const key = req.mode === 'navigate' ? '/' : '/config.json';
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(key, copy));
          return res;
        })
        .catch(() => caches.match(key))
    );
    return;
  }

  // Cache-first statics.
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
      }
      return res;
    }))
  );
});
