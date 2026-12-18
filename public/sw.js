const FONT_CACHE_NAME = 'deptos-fonts-v3';
const SHELL_CACHE_NAME = 'deptos-shell-v3-__BUILD_HASH__';
const ASSET_CACHE_NAME = 'deptos-static-v3-__BUILD_HASH__';
const MAX_ASSET_ENTRIES = 120;
const MAX_FONT_ENTRIES = 24;
const NAV_NETWORK_TIMEOUT_MS = 3500;

const SHELL_PRECACHE_URLS = [
  '/',
  '/manifest.json',
  '/pwa-192x192.png',
  '/apple-touch-icon.png',
];

const KEEP_CACHES = new Set([FONT_CACHE_NAME, SHELL_CACHE_NAME, ASSET_CACHE_NAME]);

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const toDelete = keys.slice(0, keys.length - maxEntries);
    await Promise.all(toDelete.map((req) => cache.delete(req)));
  } catch {
    // Non-blocking storage housekeeping
  }
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function warmShellCache() {
  try {
    // Respect user Save-Data preference on metered cellular links
    if (self.navigator && self.navigator.connection && self.navigator.connection.saveData) {
      return;
    }
    const cache = await caches.open(SHELL_CACHE_NAME);
    await Promise.allSettled(
      SHELL_PRECACHE_URLS.map(async (url) => {
        const res = await fetch(url, { cache: 'no-cache' });
        if (res && res.status === 200 && res.type === 'basic') {
          await cache.put(url, res.clone());
        }
      })
    );
  } catch {
    // Non-blocking warm-up
  }
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => !KEEP_CACHES.has(k)).map((k) => caches.delete(k))
      );
      if (self.registration && self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          // Unsupported in some WebViews
        }
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (!event.data || typeof event.data !== 'object') return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    );
  } else if (event.data.type === 'PRECACHE_NOW') {
    event.waitUntil(warmShellCache());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // Never cache authenticated requests carrying Authorization credentials
  if (req.headers.has('authorization')) return;

  const url = new URL(req.url);

  // Cache-first only for immutable Google Fonts stylesheets/glyphs
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetchWithTimeout(req, 5000);
          if (res && (res.status === 200 || res.type === 'opaque')) {
            cache.put(req, res.clone()).then(() => trimCache(FONT_CACHE_NAME, MAX_FONT_ENTRIES)).catch(() => {});
          }
          return res;
        } catch {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // Strictly bypass cross-origin, Firebase, OAuth, WebSockets, and /api/ endpoints
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  // Network-first SPA navigation with 3.5s timeout fallback to cached app shell (instant boot on drops)
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE_NAME);
        try {
          const preloadRes = await event.preloadResponse;
          if (preloadRes && preloadRes.status === 200 && preloadRes.type === 'basic') {
            shellCache.put('/', preloadRes.clone()).catch(() => {});
            return preloadRes;
          }
          const networkRes = await fetchWithTimeout(req, NAV_NETWORK_TIMEOUT_MS);
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            shellCache.put('/', networkRes.clone()).catch(() => {});
          }
          return networkRes;
        } catch {
          const cachedShell = (await shellCache.match('/')) || (await caches.match('/'));
          if (cachedShell) return cachedShell;
          return new Response(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — UETMEvents</title><style>body{font-family:system-ui,sans-serif;background:#F3F5F9;color:#0F172A;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:28px;max-width:380px;box-shadow:0 8px 30px rgba(15,23,42,.06)}button{margin-top:16px;background:#1B3B8C;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-weight:600;cursor:pointer}</style></head><body><div class="card"><h1>Connection Lost</h1><p>Campus Wi-Fi or mobile signal dropped before this page could load. Reconnect and try again.</p><button onclick="location.reload()">Retry Connection</button></div></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      })()
    );
    return;
  }

  // Cache-first for hashed immutable Vite JS/CSS/font bundles under /assets/
  if (
    url.pathname.startsWith('/assets/') &&
    !url.pathname.startsWith('/assets/aistudio/') &&
    /\.(?:js|css|woff2?)$/i.test(url.pathname)
  ) {
    event.respondWith(
      caches.open(ASSET_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res && res.status === 200 && res.type === 'basic') {
          cache.put(req, res.clone()).then(() => trimCache(ASSET_CACHE_NAME, MAX_ASSET_ENTRIES)).catch(() => {});
        }
        return res;
      })
    );
    return;
  }

  // Stale-while-revalidate for lightweight brand images, PWA icons, and manifest
  if (
    url.pathname === '/manifest.json' ||
    /^\/(?:pwa-|apple-touch-icon).*\.(?:png|webp|svg)$/i.test(url.pathname) ||
    (url.pathname.startsWith('/assets/') && /\.(?:png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname))
  ) {
    event.respondWith(
      caches.open(ASSET_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put(req, res.clone()).then(() => trimCache(ASSET_CACHE_NAME, MAX_ASSET_ENTRIES)).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (cached) return cached;
        const fresh = await networkPromise;
        return fresh || Response.error();
      })
    );
  }
});
