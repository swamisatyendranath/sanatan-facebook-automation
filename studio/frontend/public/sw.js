const CACHE_NAME = "sanatan-studio-shell-v20";
const APP_BASE = new URL("./", self.location.href);
const APP_SHELL = [
  APP_BASE.href,
  new URL("manifest.webmanifest", APP_BASE).href,
  new URL("icon.svg", APP_BASE).href
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  // Always ask the live site for the latest app shell and hashed JS/CSS first.
  // Use the cache only when the device is offline.
  event.respondWith(
    fetch(request).then((response) => {
      if (response.ok && request.destination !== "document") {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    }).catch(() => caches.match(request).then((cached) => cached || caches.match(APP_BASE.href)))
  );
});
