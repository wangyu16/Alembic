/*
 * Alembic's notifications helper (web push for Needs you; docs/specs/v3/web-push-v3.md).
 * It shows a notification and opens its page when tapped. It caches nothing and handles
 * no page requests (working offline is a separate piece of work).
 *
 * A static file (a browser loads it directly), so plain JavaScript.
 */
/* eslint-disable no-restricted-globals */

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

/** Only addresses inside the workspace on this site; anything else opens the workspace. */
function safeUrl(u) {
  if (typeof u !== "string" || !u.startsWith("/workspace") || u.startsWith("//") || u.includes("\\")) return "/workspace";
  try {
    const url = new URL(u, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : "/workspace";
  } catch {
    return "/workspace";
  }
}

function text(v, fallback, max) {
  return typeof v === "string" && v.trim() ? v.slice(0, max) : fallback;
}

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = text(data.title, "Alembic", 120);
  const body = text(data.body, "Something needs you", 200);
  const tag = text(data.tag, "alembic", 200);
  event.waitUntil(self.registration.showNotification(title, { body, tag, renotify: true, data: { url: safeUrl(data.url) } }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = safeUrl(event.notification.data && event.notification.data.url);
  // A new window rather than taking over an open one: an open page may hold unsaved work.
  event.waitUntil(self.clients.openWindow(url));
});
