// Offline shell: network first for pages, cache first for hashed assets.
const CACHE = 'limit-break-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './manifest.webmanifest']).catch(() => {}))); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // a new version came in: files only older ones used are dropped (fonts and the PDF reader keep their names, so they stay)
  const tidy = async (res) => {
    const html = await res.text(), c = await caches.open(CACHE);
    for (const k of await c.keys()) { const f = new URL(k.url).pathname; if (/\/assets\/(?!pdf).*\.(js|css|woff)$/.test(f) && !html.includes(f.split('/').pop())) await c.delete(k); }
  };
  const put = (res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; };
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => { if (res.ok) e.waitUntil(tidy(res.clone()).catch(() => {})); return put(res); }).catch(() => caches.match(req).then((r) => r || caches.match('./'))));
  } else {
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then(put)));
  }
});
