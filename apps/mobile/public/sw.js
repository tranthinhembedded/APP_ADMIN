/* CoreDesk Mobile Service Worker — xử lý Web Push (Android & iOS 16.4+) */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {
    title: "CoreDesk",
    body: "Bạn có thông báo mới",
    tag: "coredesk-msg",
    url: "/m/#notifs",
    unread: 1,
    meetUrl: "",
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    try {
      const text = event.data?.text();
      if (text) data.body = text;
    } catch {}
  }

  const opts = {
    body: data.body || "",
    icon: "/m/icons/icon-192.png",
    badge: "/m/icons/badge-72.png",
    tag: data.tag || "coredesk-msg",
    renotify: true,
    vibrate: [140, 70, 140],
    data: { url: data.url || "/m/#notifs", meetUrl: data.meetUrl || "" },
  };

  event.waitUntil((async () => {
    try {
      if (self.navigator && typeof self.navigator.setAppBadge === "function") {
        const n = Number(data.unread);
        if (Number.isFinite(n) && n > 0) await self.navigator.setAppBadge(n);
        else await self.navigator.clearAppBadge();
      }
    } catch {}
    await self.registration.showNotification(data.title || "CoreDesk", opts);
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/m/#notifs";
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of list) {
      if (client.url.includes("/m/")) {
        try { await client.focus(); } catch {}
        client.postMessage({ type: "coredesk:navigate", url: targetUrl });
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});
