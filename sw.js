// Service worker: guarda a casca do app para abrir sem internet. Dados de API não passam pelo cache aqui.
const CACHE = 'nimbus-v23';
const CASCA = ['./', 'index.html', 'styles.css', 'tema-claro.css','acabamento.css', 'js/app.js', 'js/regras.js', 'js/fontes.js', 'js/config.js', 'js/ceu.js', 'js/escoamento.js', 'js/escoamento3d.js', 'dados/terreno.json', 'icons/logo.svg', 'icons/logo-sem-fundo.svg', 'icons/logo-512.png', 'manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CASCA.map((u) => new Request(u, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/fixtures/')) return;
  // sempre pede a versão nova ao servidor (sem cache do navegador); o cache daqui só serve sem internet
  e.respondWith(fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
