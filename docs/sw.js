/* 水滴集點卡 Service Worker v6 — 確保 iOS PWA 自動抓取最新版 HTML 與靜態資源 */
const CACHE_NAME = "water-drop-card-v29";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=29",
  "./local-backend.js?v=29",
  "./app.js?v=29",
  "./manifest.json?v=29",
  "./favicon-64.png?v=29",
  "./apple-touch-icon.png?v=29",
  "./icon-192.png?v=29",
  "./icon-512.png?v=29"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.includes("/api/")) return;

  // HTML 頁面一律繞過 HTTP 舊快取（no-store），避免 iPhone PWA 卡在舊版介面
  const isNav = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith(".html");
  event.respondWith(
    fetch(req, isNav ? { cache: "no-store" } : undefined)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow("./");
    })
  );
});
