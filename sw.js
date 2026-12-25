// Guarda la aplicación para usarla sin internet. Cambiar el número al publicar una versión nueva.
const CACHE = 'botonera-1.1.0';
const FILES = ['./', 'index.html', 'app.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('botonera-') && n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  // Android: "Compartir" un audio desde otra aplicación hacia la botonera
  if (e.request.method === 'POST' && u.origin === location.origin && u.pathname.endsWith('/compartir')) {
    e.respondWith((async () => {
      const c = await caches.open('compartido'); let i = 0;
      for (const f of (await e.request.formData()).getAll('archivo')) if (f && f.size) await c.put('./compartido/' + i++, new Response(f, { headers: { 'X-Nombre': encodeURIComponent(f.name || 'audio') } }));
      return Response.redirect('./?compartido=' + i, 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
