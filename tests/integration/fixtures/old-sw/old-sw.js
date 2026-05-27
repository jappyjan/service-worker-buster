/* A stand-in for any legacy service worker. It caches a hardcoded response
 * for `/cached-marker` so the test can verify the buster wipes it. */
self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open("old-sw-cache-v1").then(function (cache) {
      return cache.put(
        new Request("/cached-marker"),
        new Response("OLD CACHED CONTENT", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        })
      );
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);
  if (url.pathname === "/cached-marker") {
    event.respondWith(
      caches.match(event.request).then(function (response) {
        return response || new Response("MISS", { status: 404 });
      })
    );
  }
  // Otherwise let the network handle it.
});
