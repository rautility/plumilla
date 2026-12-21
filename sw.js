/* Keeps Plumilla working offline. Plumilla's own files come from the network first, so a new version shows
   at once; the libraries and fonts sit at addresses that never change, so the kept copy is used. */

const CACHE = "plumilla-1";
const OWN = ["./", "app.js", "styles.css", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
const LIBRARIES = ["https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com", "https://fonts.gstatic.com"];

const isLibrary = (url) => LIBRARIES.includes(new URL(url).origin);
const kept = (request) => caches.match(request, { ignoreVary: true });

async function fetchAndKeep(request) {
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    const cache = await caches.open(CACHE);
    await cache.put(request, copy);
  }
  return response;
}

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(OWN)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  const old = (names) => names.filter((n) => n.startsWith("plumilla-") && n !== CACHE);
  e.waitUntil(caches.keys().then((names) => Promise.all(old(names).map((n) => caches.delete(n)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  if (isLibrary(request.url)) e.respondWith(kept(request).then((hit) => hit || fetchAndKeep(request)));
  else if (new URL(request.url).origin === location.origin) {
    e.respondWith(fetchAndKeep(request).catch(async () => (await kept(request)) || (request.mode === "navigate" && (await kept("./"))) || Response.error()));
  }
});

// The page names the libraries it loaded before this worker was running.
self.addEventListener("message", (e) => {
  const missing = async (url) => { if (!(await kept(url))) await fetchAndKeep(new Request(url, { mode: "cors", credentials: "omit" })); };
  e.waitUntil(Promise.allSettled((e.data?.keep || []).filter(isLibrary).map(missing)));
});
