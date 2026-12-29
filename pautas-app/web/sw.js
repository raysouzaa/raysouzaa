// Guarda os arquivos do app para abrir rápido e sem internet.
// Ao publicar uma versão nova, aumente o número abaixo.
const CACHE = "pautas-v3";
const FILES = ["./", "index.html", "styles.css", "app.js", "gravador.js", "deposito.js", "nuvem.js", "manifest.webmanifest", "icon-180.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Tenta a rede primeiro, para pegar atualizações. Com internet ruim, abre o que está guardado em até 3 segundos:
// na hora da reunião o app não pode ficar esperando.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/api/")) return;
  const guardado = () => caches.match(e.request, { ignoreSearch: true });
  const rede = fetch(e.request).then(async (res) => {
    if (res.ok) (await caches.open(CACHE)).put(e.request, res.clone());
    return res;
  });
  e.waitUntil(rede.catch(() => {}));
  e.respondWith((async () => {
    const lento = new Promise((r) => setTimeout(r, 3000));
    const primeira = await Promise.race([rede.catch(() => null), lento]);
    if (primeira?.ok) return primeira;
    return (await guardado()) || rede;
  })());
});
