// App-shell service worker: makes the app installable, load offline, and handle Web Push notifications.
// API calls and update metadata always go to the network (never served from cache).
const CACHE = "a1-shell-__BUILD_ID__";
// Vite's hashed /assets/* files are cached as they load (see fetch below).
const SHELL = ["/", "/icon.svg", "/manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (
    e.request.method !== "GET" ||
    url.origin !== location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/mcp" ||
    url.pathname === "/version.json" ||
    url.pathname === "/sw.js"
  ) {
    return;
  }
  // Network first so deploys show up immediately; fall back to cache offline.
  const page = e.request.mode === "navigate";
  // Every page is the same app: offline, a page not visited yet opens from the cached "/".
  const cached = () => caches.match(e.request).then((r) => r ?? (page ? caches.match("/") : undefined));
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // A 502 while a deploy restarts the app must not replace the app that works offline, and the
        // cached page needs its cached scripts and styles too.
        if (!res.ok) return res.status >= 500 ? cached().then((r) => r ?? res) : res;
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => cached().then((r) => r ?? Response.error())),
  );
});

self.addEventListener("push", (e) => {
  let data = { title: "A1 Todo", body: "A shared project was updated", projectId: null, icon: null };
  try {
    if (e.data) data = { ...data, ...e.data.json() };
  } catch {
    if (e.data) data.body = e.data.text();
  }
  e.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      // The server sends the actor's photo when they have one.
      icon: data.icon || "/icon.svg",
      badge: "/icon.svg",
      tag: data.projectId ? `a1-project-${data.projectId}` : "a1-todo",
      data: { url: data.projectId ? `/projects/${data.projectId}` : "/" },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const targetUrl = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
