"use strict";
// Shows a notification and opens its deal. Keeps nothing, reads nothing, and never touches the page's own requests.
self.addEventListener("push", e => {
  let m = {};
  try { m = e.data.json(); } catch { /* an empty one still has to be shown */ }
  e.waitUntil(self.registration.showNotification(m.title || "Anu’s Hot Deals", { body: m.text || "", data: { url: m.url || "./" }, tag: (m.title || "").slice(0, 60) }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = e.notification.data?.url || "./";
  e.waitUntil(self.clients.openWindow(/^https:\/\//.test(url) ? url : "./"));
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
