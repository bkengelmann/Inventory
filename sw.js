// Offline copy of the app itself. Your bins and photos live in the phone's own storage, not here.
const CACHE = 'rummage-1.0.2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// Network first so updates show up, but open the saved copy after 2.5 s on a weak signal, or right away with none.
// Once the network has fallen behind, the rest of that launch opens from the saved copy at once.
let slowAt = 0;
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(new Promise(resolve => {
    let done = false;
    const finish = (r, late) => { if (!done && r) { done = true; if (late) slowAt = Date.now(); resolve(r); } };
    const timer = setTimeout(() => caches.match(req, { ignoreSearch: true }).then(m => finish(m, true)), Date.now() - slowAt < 15000 ? 0 : 2500);
    fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      clearTimeout(timer); finish(r);
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(c => { clearTimeout(timer); finish(c || Response.error()); }));
  }));
});
