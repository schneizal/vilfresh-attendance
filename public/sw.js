// VilFresh PWA Service Worker — Offline Kiosk App Shell + Self-Hosted AI Models + Safe Push Notifications
const CACHE_NAME = "vilfresh-app-shell-v7";
const MODEL_CACHE = "vilfresh-face-models-v1";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/vilfresh-logo.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
];

function sanitizeTargetUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "/logbook";
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/logbook";
  }
  return trimmed;
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== MODEL_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Cache-first for self-hosted face recognition models (huge offline win for rural hubs)
  if (url.pathname.startsWith("/models/")) {
    event.respondWith(
      caches.open(MODEL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const response = await fetch(event.request);
        if (response.ok) {
          cache.put(event.request, response.clone());
        }
        return response;
      })
    );
    return;
  }

  // Cache-first for immutable Next.js static JS/CSS/font chunks
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const response = await fetch(event.request);
        if (response.ok) {
          cache.put(event.request, response.clone());
        }
        return response;
      })
    );
    return;
  }

  // Network-first with cache fallback ONLY for /kiosk navigation so paired kiosks boot offline
  // (Never caches /login or OAuth redirects)
  if (event.request.mode === "navigate") {
    if (url.pathname === "/kiosk") {
      event.respondWith(
        fetch(event.request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put("/kiosk", copy));
            }
            return response;
          })
          .catch(async () => {
            const cached = await caches.match("/kiosk");
            return cached || Response.error();
          })
      );
    }
    return;
  }

  // Network-first with cache fallback for same-origin icons & manifest
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});

// Receive real background Web Push notifications (works even when app is closed)
self.addEventListener("push", (event) => {
  let payload = {
    title: "VilFresh Attendance",
    body: "You have a new attendance notification.",
    url: "/logbook",
    tag: "vilfresh-alert",
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text();
    }
  }

  const safeUrl = sanitizeTargetUrl(payload.url);

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag,
      renotify: true,
      vibrate: [200, 100, 200],
      data: { url: safeUrl },
    })
  );
});

// Open only verified same-origin VilFresh routes when user taps notification
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = sanitizeTargetUrl(
    event.notification.data && event.notification.data.url
  );

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ("focus" in client) {
            client.navigate(targetUrl);
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
