// Repair Safari's rejection of redirected cached document responses.
// Activate immediately without reloading editors or touching IndexedDB.
// Bei JEDER Änderung hochzählen, zusammen mit BUILD in core.js (gleiche Nummer, Datum der Änderung).
const CACHE = 'ausmass-shell-v30';
const scope = new URL(self.registration.scope);
const indexURL = new URL('./index.html', scope).href;
const ASSETS = ['./styles.css', './app.js', './core.js', './db.js', './zip.js',
  './photo-viewer.js', './panorama.js', './android-screens.js', './organisation.js', './theta.js', './plans.js', './server-export.js', './manifest.webmanifest',
  './lib/pdfjs-4.10.38/pdf.min.mjs', './lib/pdfjs-4.10.38/pdf.worker.min.mjs', './lib/pdf-lib-1.17.1/pdf-lib.esm.min.js',
  './icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];
const assetURLs = new Set(ASSETS.map(path => new URL(path, scope).href));

function responseWithoutRedirects(response, body = response.body) {
  const headers = new Headers(response.headers);
  headers.delete('content-encoding'); headers.delete('content-length'); headers.delete('transfer-encoding');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Hosts may redirect index.html to root. Fetch canonical root and copy its body.
      const response = await fetch(new Request(scope.href, { cache: 'reload', credentials: 'same-origin' }));
      if (!response.ok || new URL(response.url).origin !== scope.origin) throw new Error('App shell unavailable');
      const html = await response.text();
      if (!html.includes('name="ausmass-app" content="offline-shell"')) throw new Error('Sign-in required before offline preparation');
      await cache.put(indexURL, responseWithoutRedirects(response, html));
      await Promise.all(ASSETS.map(async path => {
        const url = new URL(path, scope).href;
        const asset = await fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' }));
        if (!asset.ok || new URL(asset.url).origin !== scope.origin) throw new Error('Offline asset unavailable');
        if ((path.endsWith('.js') || path.endsWith('.css')) && /text\/html/i.test(asset.headers.get('content-type') || '')) throw new Error('Unexpected sign-in response');
        await cache.put(url, responseWithoutRedirects(asset));
      }));
      // Broken Safari pages cannot reach the old Update button.
      await self.skipWaiting();
    } catch (error) { await caches.delete(CACHE); throw error; }
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('ausmass-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== scope.origin || !url.href.startsWith(scope.href)) return;
  if (event.request.mode === 'navigate') {
    // Let login/callback routes reach the server; only app documents have an offline fallback.
    if (url.pathname !== scope.pathname && url.href.split('?')[0] !== indexURL) return;
    event.respondWith((async () => {
      const cached = await (await caches.open(CACHE)).match(indexURL);
      return cached ? responseWithoutRedirects(cached) : fetch(event.request);
    })());
    return;
  }
  if (assetURLs.has(url.href)) event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(cached => cached || fetch(event.request)));
});
