// App shell cache so the app opens instantly and offline. API calls always go to the network.
const CACHE = "openbaya-shell-v137";
// PDF and photo readers (~7 MB): cached on first use, kept across app updates.
const READERS = "openbaya-readers-v1";
const SHELL = [
  "/",
  "/app.css",
  "/themes.css",
  "/fonts/bodoni-moda.woff2",
  "/theme.js",
  "/reader.js",
  "/receipt-worker.js",
  "/app.js",
  "/money.js",
  "/money-hide.js",
  "/money-more.js",
  "/money-import.js",
  "/money-weekly.js",
  "/money-data.js",
  "/money-plan.js",
  "/money-reports.js",
  "/money-family.js",
  "/money-home.js",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/favicon-32.png",
  "/brand/logo-forest.svg",
  "/brand/logo-ocean.svg",
  "/brand/logo-sunset.svg",
  "/brand/logo-midnight.svg",
  "/brand/logo-blossom.svg",
  "/brand/logo-meadow.svg",
  "/brand/logo-emerald.svg",
  "/brand/logo-money.svg",
  "/brand/logo-graphite.svg",
  "/brand/logo-editorial.svg",
  "/brand/logo-editorial-night.svg",
  "/vendor/capture.js",
  "/vendor/qr/qrcode.js",
  "/tv",
  "/tv.css",
  "/tv.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    // The readers' cache is kept between versions, so take out the models no longer used.
    caches
      .open(READERS)
      .then((c) =>
        c
          .keys()
          .then((all) =>
            Promise.all(all.filter((r) => /PP-OCRv5|ppocrv5/.test(r.url)).map((r) => c.delete(r))),
          ),
      )
      .catch(() => {})
      .then(() => caches.keys())
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE && k !== READERS && k !== "openbaya-share")
            .map((k) => caches.delete(k)),
        ),
      ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "POST" && url.pathname === "/share") {
    event.respondWith(receiveShare(event.request));
    return;
  }
  if (event.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/library/")) return;
  if (/^\/vendor\/(pdf|ocr|paddle)\//.test(url.pathname)) {
    event.respondWith(
      caches.open(READERS).then((c) =>
        c.match(event.request).then(
          (hit) =>
            hit ||
            fetch(event.request).then((res) => {
              if (res.ok) c.put(event.request, res.clone());
              return res;
            }),
        ),
      ),
    );
    return;
  }
  // Network first so updates land; fall back to the cached shell offline.
  event.respondWith(
    fetch(event.request, { cache: "no-cache" }) // always revalidate, so new versions land on next open
      .then((res) => {
        if (res.ok && SHELL.includes(url.pathname)) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(event.request, { ignoreSearch: event.request.mode === "navigate" }).then(
          // Offline, any page opens the app; a missing script or picture is an error, never HTML.
          (hit) =>
            hit || (event.request.mode === "navigate" ? caches.match("/") : Response.error()),
        ),
      ),
  );
});

// Android "Share to OpenBaya" (issue #56). The shared message or file stays on the
// phone: it is parked in a cache for the app to open, never sent to the hub.
async function receiveShare(request) {
  try {
    const form = await request.formData();
    let file = form.get("file");
    file = file && file.size ? file : null;
    let text = [form.get("title"), form.get("text"), form.get("url")]
      .filter((v) => typeof v === "string" && v.trim())
      .join("\n");
    // WhatsApp exports and some mail apps share a .txt file instead of text.
    if (file && (file.type === "text/plain" || /\.txt$/i.test(file.name))) {
      text = [text, await file.text()].filter(Boolean).join("\n");
      file = null;
    }
    const cache = await caches.open("openbaya-share");
    await cache.put(
      "/share/meta",
      new Response(JSON.stringify({ text, file: file && { name: file.name, type: file.type } })),
    );
    if (file) await cache.put("/share/file", new Response(file));
  } catch {
    // Fall through: the app opens without anything shared.
  }
  return Response.redirect("/?shared", 303);
}

const waitWords = (mins) => (mins % 60 ? `${mins} min` : `${mins / 60} h`);

/** Paid or Snooze pressed on a payment's notification. If the hub can't be reached, it says so. */
async function payButton(what, data) {
  try {
    const res = await fetch(`${data.pay.act}&do=${what}`, { method: "POST" });
    if (!res.ok && res.status !== 404) throw new Error(res.status);
    for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage("payments");
  } catch {
    await self.registration.showNotification(data.title, {
      body: "That wasn't saved: no connection. Try again.",
      tag: data.tag,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data,
      requireInteraction: true,
      actions: [
        { action: "paid", title: "Paid" },
        { action: "snooze", title: `Snooze ${waitWords(data.pay.snooze)}` },
      ],
    });
  }
}

// Web Push (issue #17). The hub sends an encrypted JSON payload: { title, body, url, tag }.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Older payload-less pushes still show something.
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "OpenBaya", {
      body: data.body || "",
      tag: data.tag,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: {
        url: data.url || "/",
        ack: data.ack,
        pay: data.pay,
        title: data.title,
        tag: data.tag,
      },
      // Critical: stays until tapped, buzzes again on every repeat, with a Got it button.
      ...(data.critical
        ? {
            requireInteraction: true,
            renotify: Boolean(data.tag),
            vibrate: [600, 200, 600, 200, 600],
            actions: [{ action: "ack", title: "Got it" }],
          }
        : {}),
      // A payment: stays until dealt with. iPhones show no buttons, so tapping opens the choices.
      ...(data.pay
        ? {
            requireInteraction: true,
            renotify: Boolean(data.tag),
            actions: [
              { action: "paid", title: "Paid" },
              { action: "snooze", title: `Snooze ${waitWords(data.pay.snooze)}` },
            ],
          }
        : {}),
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { pay } = event.notification.data || {};
  if (pay && (event.action === "paid" || event.action === "snooze")) {
    event.waitUntil(payButton(event.action, event.notification.data));
    return;
  }
  // Tapping a critical notification, or its Got it, stops the repeats for everyone.
  const ack = event.notification.data?.ack;
  const acked = ack ? fetch(ack, { method: "POST" }).catch(() => {}) : Promise.resolve();
  if (event.action === "ack") {
    event.waitUntil(acked);
    return;
  }
  const target = new URL(event.notification.data?.url || "/", location.origin).href;
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        const open = list.find((c) => new URL(c.url).origin === location.origin);
        if (open) return open.navigate(target).then((c) => (c || open).focus());
        return self.clients.openWindow(target);
      })
      .then((r) => acked.then(() => r)),
  );
});
