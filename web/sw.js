// Service worker: guarda a interface para abrir rápido; a API sempre vai direto ao servidor.
const CACHE = "agentes-v2";
const BASE = ["/", "/index.html", "/estilo.css", "/app.js", "/grafo.js", "/bichinhos.js", "/manifest.webmanifest", "/icones/icone.svg",
              "/icones/icone-192.png", "/icones/icone-512.png"];
self.addEventListener("install", ev => { ev.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE))); self.skipWaiting(); });
self.addEventListener("activate", ev => {
  ev.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", ev => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  // rede primeiro (o app é local e muda); se o servidor estiver fechado, usa a cópia guardada
  ev.respondWith(fetch(ev.request).then(r => {
    if (r.ok && url.origin === location.origin) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(ev.request, copia)); }
    return r;
  }).catch(() => caches.match(ev.request).then(r => r || caches.match("/"))));
});
