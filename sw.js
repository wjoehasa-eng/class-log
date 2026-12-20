/* 수업일지 — 앱 껍데기만 캐시한다. 시트 데이터(Apps Script /exec)는 가로채지 않는다. */
var CACHE = "class-log-v2";
var SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=1.1.0",
  "./app.js?v=1.1.0",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return c.add(new Request(u, { cache: "reload" })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  // 다른 출처(Apps Script /exec 등)는 서비스워커가 건드리지 않는다.
  if (url.origin !== self.location.origin) return;

  var isNav = req.mode === "navigate";
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.status === 200 && res.type === "basic") {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () {
        if (hit) return hit;
        if (isNav) return caches.match("./index.html");
        return new Response("", { status: 504, statusText: "offline" });
      });
      if (hit) return hit;      // Stale-While-Revalidate: 캐시 먼저 → 뒤에서 갱신
      return net;
    })
  );
});
