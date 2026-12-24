// Keeps the site working offline, and isolates the page so voices may use several cores.
// "credentialless" lets web pages shown inside Aloud keep their pictures and styles. Safari ignores it,
// so voices there use one core, and everything else works the same.
const CACHE = "aloud-site-905629b8a242";

const FILES = ["./","app.js","chunks/browser-FWCEYYQ2.js","chunks/chunk-AMNRAVVD.js","chunks/chunk-HDJXJYGR.js","chunks/lamejs-K62CLVEI.js","chunks/mammoth.browser-QDWFLZP3.js","chunks/ort.webgpu.bundle.min-QNRBKYZT.js","chunks/pdf-PDBUXMY7.js","chunks/readability-G4VMUPW4.js","chunks/tinyld.light.node-KCUFEQ4N.js","fonts/hanken-latin-ext.woff2","fonts/hanken-latin.woff2","fonts/literata-latin-ext.woff2","fonts/literata-latin.woff2","fonts/young.woff2","icon.svg","style.css","worker.js"]; // the build adds the rest, apart from the large voice engine

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith("aloud-site-") && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));

function isolated(response) {
  if (response.status === 0 || response.status === 304) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.includes("/voices/")) return; // the voices have a store of their own
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = request.mode === "navigate" ? url.pathname : request;
    // The big engine file never changes within a build, so it is not worth asking for twice.
    const saved = url.pathname.endsWith(".wasm") && await cache.match(key);
    if (saved) return isolated(saved);
    try {
      const response = await fetch(request);
      if (response.ok) event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
      return isolated(response);
    } catch (error) {
      const offline = await cache.match(key);
      if (offline) return isolated(offline);
      throw error;
    }
  })());
});
