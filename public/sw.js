const CACHE_NAME = 'orgos-pwa-shell-v4-__BUILD_HASH__';
const FONT_CACHE_NAME = 'orgos-pwa-fonts-v1';
const RUNTIME_CACHE_NAME = 'orgos-pwa-runtime-v1';

const CORE_PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/assets/aistudio/small_logo_3a03b7a5.png',
  '/assets/aistudio/CS_BLOCK__2__df0dbb68.png',
];

async function precacheAppBundle() {
  const cache = await caches.open(CACHE_NAME);
  const urlsToCache = new Set(CORE_PRECACHE_URLS);

  try {
    const manifestRes = await fetch('/precache-manifest.json', { cache: 'no-store' });
    if (manifestRes && manifestRes.ok) {
      const payload = await manifestRes.json();
      if (payload && Array.isArray(payload.urls)) {
        for (const u of payload.urls) {
          if (typeof u === 'string' && u.startsWith('/')) {
            urlsToCache.add(u);
          }
        }
      }
    }
  } catch {
    // Dev server or offline install: fall back cleanly to CORE_PRECACHE_URLS
  }

  await Promise.allSettled(
    Array.from(urlsToCache).map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res && res.ok) {
          await cache.put(url, res);
        }
      } catch {
        // Ignore individual non-critical asset fetch misses
      }
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppBundle().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) => k !== CACHE_NAME && k !== FONT_CACHE_NAME && k !== RUNTIME_CACHE_NAME
            )
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (!event.data || typeof event.data !== 'object') return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'PRECACHE_NOW') {
    event.waitUntil(precacheAppBundle());
  } else if (event.data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .then(() => precacheAppBundle())
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // CacheFirst for Google Fonts so typography remains crisp offline
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && (res.status === 200 || res.type === 'opaque')) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch {
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // Never intercept third-party APIs, auth endpoints, or /api/ routes
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  // SPA navigation (including ?form=, ?query=, ?student=1, ?verify=):
  // network-first with instant cached app shell fallback for full offline mode
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => {
                cache.put('/', copy).catch(() => {});
              })
              .catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cachedRoot = await caches.match('/');
          if (cachedRoot) return cachedRoot;
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          return (await caches.match(req)) || Response.error();
        })
    );
    return;
  }

  // Static app bundles, lazy chunks, CSS, logos, and icons: Stale-While-Revalidate for instant offline boot
  const isStaticAsset =
    /\.(?:js|mjs|css|png|jpg|jpeg|webp|svg|ico|woff2?|json)$/i.test(url.pathname) ||
    url.pathname.startsWith('/assets/');

  if (isStaticAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              const copy = res.clone();
              caches
                .open(url.pathname.startsWith('/assets/') ? CACHE_NAME : RUNTIME_CACHE_NAME)
                .then((cache) => cache.put(req, copy))
                .catch(() => {});
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});
