// Offline support. This file is a template: the build fills in the version and the list of files.
// Each build is saved whole under its own cache, so offline always has a complete, matching copy.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = 'throwcalc-' + VERSION;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('throwcalc-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The page asks for this when the user presses Reload on the "new version" notice.
self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

const timeout = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // Short links (/s/…) redirect on the server, the share API is not part of the app's files,
  // and Vercel's analytics script (/_vercel/…) must always come from the network.
  if (/^\/(s|api|_vercel)\//.test(url.pathname)) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      if (req.mode === 'navigate') {
        // Always this version's page, so it matches the files saved with it.
        return (await cache.match('./index.html')) || (await cache.match('./')) || fetch(req);
      }
      const cached = await cache.match(req);
      if (cached) return cached;
      const res = await Promise.race([fetch(req), timeout(15000)]);
      if (!res) return Response.error();
      if (res.ok) cache.put(req, res.clone());
      return res;
    }),
  );
});
