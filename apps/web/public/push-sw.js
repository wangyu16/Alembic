/*
 * Alembic's helper in the browser (one per site):
 *
 * 1. Notifications (web push for Needs you; docs/specs/v3/web-push-v3.md): shows a notification and opens its page
 *    when tapped.
 * 2. Offline courses (Door F stage 2; docs/specs/v3/offline-v3.md): keeps the offline page (/offline) with its own
 *    files and the editor's pinned script, and sends a workspace page to /offline ONLY when the network fails.
 *    Online it never answers from what it keeps. The courses themselves are kept by the pages (IndexedDB), not here.
 *
 * A static file (a browser loads it directly), so plain JavaScript.
 */
/* eslint-disable no-restricted-globals */

const OFFLINE_CACHE = "alembic-offline-v1";
const OFFLINE_URL = "/offline";
const META_URL = "/__alembic-offline-meta";
/*
 * The editor's pinned script (CodeMirror, loaded by the orz editors from jsDelivr with this integrity). Kept so the
 * editor is the same offline. push-sw.test.ts checks these against the installed editor packages.
 */
const EDITOR_SCRIPTS = [
  { url: "https://cdn.jsdelivr.net/npm/orz-markdown@2.10.0/vendor/codemirror6.js", integrity: "sha384-eDuFlngbiYwsCj2Z5MIds+967YVG/Ktti5gKYGlNS7Zvgo1FPAt2mLL5f9UQ1W1x" },
  // orz-mdhtml-browser 1.5.0 embeds orz-markdown 2.11.0 (the same bytes, checked against the CDN 2026-12-05); the slides
  // and print editors still load 2.10.0's.
  { url: "https://cdn.jsdelivr.net/npm/orz-markdown@2.11.0/vendor/codemirror6.js", integrity: "sha384-eDuFlngbiYwsCj2Z5MIds+967YVG/Ktti5gKYGlNS7Zvgo1FPAt2mLL5f9UQ1W1x" },
];
const EDITOR_URLS = new Set(EDITOR_SCRIPTS.map((s) => s.url));

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // Best effort: notifications never wait on (or fail because of) the offline page.
  if (event && typeof event.waitUntil === "function") event.waitUntil(keepOnce().catch(() => undefined));
});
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

/* ---------- Offline courses ---------- */

/** The site's own build files the offline page's HTML names (scripts, styles, fonts). */
function staticUrls(html) {
  const out = new Set();
  for (const m of html.matchAll(/\/_next\/static\/[^"'\s<>()\\]+/g)) out.add(m[0]);
  return [...out].sort();
}

/** Build files a script names (the chunks it loads on demand, e.g. the editors), as site addresses. */
function chunkRefs(js) {
  const out = [];
  for (const m of js.matchAll(/static\/(?:chunks|media)\/[\w.~%-]+\.(?:js|css|woff2)/g)) out.push("/_next/" + m[0]);
  return out;
}

const MAX_FILES = 400;

/**
 * Every build file the offline page needs: those its HTML names, and, following each script's own references, the
 * chunks it loads later (the three editors among them). The build's own chunk graph, so nothing is guessed and
 * nothing waits for a page to have been opened once (blind check F1: a short first visit left the editors out).
 */
async function offlineFiles(html) {
  const files = [];
  const seen = new Set();
  const queue = staticUrls(html);
  while (queue.length) {
    const batch = queue.splice(0, 6).filter((u) => !seen.has(u));
    batch.forEach((u) => seen.add(u));
    const got = await Promise.all(batch.map(async (u) => {
      const r = await fetch(u, { credentials: "same-origin" });
      if (!r.ok) throw new Error("missing " + u);
      const refs = /\.js(\?|$)/.test(u) ? chunkRefs(await r.clone().text()) : [];
      return { u, r, refs };
    }));
    for (const g of got) {
      files.push([g.u, g.r]);
      for (const n of g.refs) if (!seen.has(n) && !queue.includes(n)) queue.push(n);
    }
    if (seen.size > MAX_FILES) throw new Error("too many files");
  }
  return files;
}

/**
 * Keep (or bring up to date) the offline page, its build files and the editor's pinned script. Returns the build's
 * key, so a page can tell whether the editors' own files still need to be kept (see /offline?warm=1).
 */
async function keepOfflinePage() {
  const res = await fetch(OFFLINE_URL, { cache: "no-store", credentials: "same-origin", redirect: "follow" });
  if (!res.ok || res.redirected) throw new Error("offline page not available");
  const html = await res.clone().text();
  const build = staticUrls(html).join("\n");
  const cache = await caches.open(OFFLINE_CACHE);
  const old = await cache.match(META_URL).then((m) => (m ? m.json() : null)).catch(() => null);
  // The same build, all kept already: only the page itself is renewed (cheap enough for every studio visit).
  if (old && old.build === build && old.complete === true) {
    await cache.put(OFFLINE_URL, res);
    return build;
  }
  const files = await offlineFiles(html);
  const scripts = await Promise.all(EDITOR_SCRIPTS.map(async (s) => {
    const r = await fetch(s.url, { mode: "cors", credentials: "omit", integrity: s.integrity });
    if (!r.ok) throw new Error("missing " + s.url);
    return [s.url, r];
  }));
  // Never a half-kept build (Door F audit 1): the new build's files go in first, beside the kept build's (build files
  // are named by their content, so they never overwrite another build's); then the offline page that needs them; then
  // its record; only then the previous build's files go. Stopped at any point (the helper closed, the network lost), the
  // kept offline page still has every file it needs: the old page with the old files, or the new page with the new.
  const keep = new Set([OFFLINE_URL, META_URL, ...files.map(([u]) => u), ...scripts.map(([u]) => u)]);
  /** The previous build's files: of no use once the new build is kept. */
  const dropOthers = async () => {
    for (const req of await cache.keys()) {
      const u = new URL(req.url);
      const k = u.origin === self.location.origin ? u.pathname + u.search : u.href;
      if (!keep.has(k)) await cache.delete(req);
    }
  };
  // Responses can be read once: copies for a second try.
  const copies = [...files, ...scripts].map(([u, r]) => [u, r.clone()]);
  const pageCopy = res.clone();
  const write = async (entries, page) => {
    for (const [u, r] of entries) await cache.put(u, r);
    await cache.put(OFFLINE_URL, page);
    await cache.put(META_URL, new Response(JSON.stringify({ build, at: Date.now(), complete: true, files: files.length }), { headers: { "content-type": "application/json" } }));
  };
  try {
    await write([...files, ...scripts], res);
  } catch (first) {
    // Any other failure: the kept build is still whole (the new one's files only sit beside it); stop there.
    if (!first || first.name !== "QuotaExceededError") throw first;
    // No room for both builds (audit 2 L1: the browser's quota): the previous build gives way, then one more try. If
    // that fails too, its page and record go as well, so the page says honestly it isn't ready rather than open broken.
    await dropOthers();
    try {
      await write(copies, pageCopy);
    } catch (e) {
      await cache.delete(OFFLINE_URL).catch(() => false);
      await cache.delete(META_URL).catch(() => false);
      throw e;
    }
  }
  if (!old || old.build !== build) await dropOthers();
  return build;
}

/** One keeping at a time: the install's and a page's request share it (blind re-check F1: start early, once). */
let keeping = null;
function keepOnce() {
  if (!keeping) keeping = keepOfflinePage().finally(() => { keeping = null; });
  return keeping;
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "offline-keep") return;
  const reply = (msg) => { const port = event.ports && event.ports[0]; if (port) port.postMessage(msg); };
  event.waitUntil(keepOnce().then((build) => reply({ ok: true, build }), () => reply({ ok: false })));
});

/** A workspace page the offline page stands in for, and where in it: /offline?c=<course>&p=<page>. */
function offlineAddress(url) {
  const m = /^\/workspace(?:\/([^/]+)(?:\/(.*))?)?\/?$/.exec(url.pathname);
  if (!m) return null;
  const course = m[1] ? safeDecode(m[1]) : null;
  const rest = m[2] || "";
  if (course === "offline-access" || course === "settings") return OFFLINE_URL;
  const q = new URLSearchParams();
  if (course) q.set("c", course);
  const doc = /^(?:doc|history)\/(.+)$/.exec(rest);
  const page = doc ? doc[1].split("/").map(safeDecode).join("/") : url.searchParams.get("from");
  if (course && page) q.set("p", page);
  // A section that needs a connection: the offline page names it on arrival.
  const section = /^(needs-you|publish|assistant|people|sources|history)(?:\/|$)/.exec(rest);
  if (course && section) q.set("n", section[1]);
  const s = q.toString();
  return s ? OFFLINE_URL + "?" + s : OFFLINE_URL;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Is this request from the offline page (its own build files are kept as it loads them)? */
async function fromOfflinePage(event) {
  if (!event.clientId) return false;
  const c = await self.clients.get(event.clientId).catch(() => null);
  if (!c) return false;
  try { return new URL(c.url).pathname === OFFLINE_URL; } catch { return false; }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  const same = url.origin === self.location.origin;

  if (same && req.mode === "navigate") {
    if (url.pathname === OFFLINE_URL) {
      event.respondWith(fetch(req).catch(() => caches.open(OFFLINE_CACHE).then((c) => c.match(OFFLINE_URL)).then((r) => r || Response.error())));
      return;
    }
    const target = offlineAddress(url);
    const standIn = async () => {
      const kept = await caches.open(OFFLINE_CACHE).then((c) => c.match(OFFLINE_URL));
      return kept ? Response.redirect(new URL(target || OFFLINE_URL, self.location.origin).href, 302) : Response.error();
    };
    // Any other page of this site (the home page, the guide, …): the network as usual; only if it fails, the offline
    // page's list of kept courses instead of the browser's own error page. Nothing of these pages is kept here.
    if (!target) { event.respondWith(fetch(req).catch(standIn)); return; }
    // The browser says it is offline: straight to the offline page (no saved copy of the online page, blind check F2).
    if (self.navigator && self.navigator.onLine === false) { event.respondWith(standIn()); return; }
    // The network first, always, never the browser's own saved copy (cache: no-store); only when it fails does the
    // kept offline page stand in.
    event.respondWith(fetch(req.url, { method: "GET", credentials: "include", redirect: "manual", cache: "no-store", headers: req.headers }).catch(standIn));
    return;
  }

  if (same && url.pathname.startsWith("/_next/static/")) {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        // The offline page's own files (also the editors it loads) are kept as it loads them online.
        if (res.ok && (await fromOfflinePage(event))) {
          const copy = res.clone();
          event.waitUntil(caches.open(OFFLINE_CACHE).then((c) => c.put(url.pathname + url.search, copy)).catch(() => undefined));
        }
        return res;
      } catch (e) {
        const kept = await caches.open(OFFLINE_CACHE).then((c) => c.match(url.pathname + url.search));
        if (kept) return kept;
        throw e;
      }
    })());
    return;
  }

  if (EDITOR_URLS.has(url.href)) {
    event.respondWith(fetch(req).catch(async (e) => {
      const kept = await caches.open(OFFLINE_CACHE).then((c) => c.match(url.href));
      if (kept) return kept;
      throw e;
    }));
  }
});
