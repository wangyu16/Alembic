/**
 * Alembic's helper in the browser (public/push-sw.js): notifications (shows, opens on tap) and offline courses (Door
 * F stage 2: keeps /offline and the editor's pinned script; sends a workspace page there only when the network fails).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(resolve(__dirname, "../../public/push-sw.js"), "utf8");
const ORIGIN = "https://alembic.example";

/** A fake CacheStorage: string keys, with a record of every read. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const reads: string[] = [];
  const key = (k: string | Request) => { const u = new URL(typeof k === "string" ? k : k.url, ORIGIN); return u.origin === ORIGIN ? u.pathname + u.search : u.href; };
  const open = async (name: string) => {
    let m = stores.get(name);
    if (!m) { m = new Map(); stores.set(name, m); }
    const s = m;
    return {
      match: async (k: string | Request) => { reads.push(key(k)); const r = s.get(key(k)); return r ? r.clone() : undefined; },
      put: async (k: string | Request, r: Response) => { s.set(key(k), r); },
      keys: async () => [...s.keys()].map((k) => new Request(new URL(k, ORIGIN))),
      delete: async (k: string | Request) => s.delete(key(k)),
    };
  };
  return { api: { open, delete: async (n: string) => stores.delete(n) }, stores, reads };
}

function load(o: { fetch?: (req: Request | string, init?: RequestInit) => Promise<Response>; clients?: Record<string, string>; onLine?: boolean } = {}) {
  const listeners = new Map<string, (e: unknown) => void>();
  const shown: Array<[string, Record<string, unknown>]> = [];
  const opened: string[] = [];
  const waits: Promise<unknown>[] = [];
  const caches = fakeCaches();
  const fetch = vi.fn(o.fetch ?? (async () => { throw new TypeError("Failed to fetch"); }));
  const self = {
    location: { origin: ORIGIN },
    ...(o.onLine === undefined ? {} : { navigator: { onLine: o.onLine } }),
    addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn),
    skipWaiting: () => undefined,
    clients: {
      claim: async () => undefined,
      openWindow: async (u: string) => { opened.push(u); return null; },
      get: async (id: string) => (o.clients?.[id] ? { url: o.clients[id] } : undefined),
    },
    registration: { showNotification: async (t: string, x: Record<string, unknown>) => { shown.push([t, x]); } },
  };
  runInNewContext(SOURCE, { self, URL, URLSearchParams, Response, Request, fetch, caches: caches.api, Date, JSON, Promise, Set, Error, TypeError });
  const fire = (type: string, e: Record<string, unknown>) => listeners.get(type)!({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  /** A request through the fetch handler: what it answered with, or null when it let the browser handle it. */
  const request = async (url: string, init: { mode?: string; method?: string; clientId?: string } = {}) => {
    let answer: Promise<Response> | null = null;
    const req = { url, method: init.method ?? "GET", mode: init.mode ?? "no-cors" };
    listeners.get("fetch")!({ request: req, clientId: init.clientId ?? "", respondWith: (p: Promise<Response>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    return answer ? await (answer as Promise<Response>) : null;
  };
  return { listeners, shown, opened, fire, request, caches, fetch, settle: () => Promise.all(waits) };
}

const push = (data: unknown) => ({ data: { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });
const OFFLINE_HTML = `<!doctype html><script src="/_next/static/chunks/main-abc.js" nonce="n"></script><link rel="stylesheet" href="/_next/static/css/app-1.css"><script>self.__next_f.push([1,"\\"/_next/static/chunks/page-9.js\\""])</script>`;
/** The editor scripts the worker keeps (their pinned addresses; checked against the installed editors below). */
const CMS = [...SOURCE.matchAll(/url: "([^"]+)", integrity: "([^"]+)"/g)].map((x) => ({ url: x[1]!, integrity: x[2]! }));
const CM = CMS[0]!.url;

/** A site that answers: the offline page, its files, and the editor's script. */
const online = async (req: Request | string, init?: RequestInit) => {
  const url = typeof req === "string" ? req : req.url;
  if (url === "/offline") return new Response(OFFLINE_HTML, { headers: { "content-type": "text/html", "content-security-policy": "script-src 'nonce-n'" } });
  if (CMS.some((c) => c.url === url)) { expect(init).toMatchObject({ mode: "cors", integrity: expect.stringMatching(/^sha384-/) }); return new Response("cm"); }
  // The page's main script loads an editor on demand: its chunk is named inside it.
  if (url === "/_next/static/chunks/main-abc.js") return new Response(`load("static/chunks/editor-kit.js")`);
  return new Response(`file ${url}`);
};

async function withKeptPage() {
  const sw = load({ fetch: online });
  sw.fire("install", {});
  await sw.settle();
  return sw;
}

describe("push-sw.js: notifications", () => {
  it("listens for notifications, and for page requests only for offline courses", () => {
    const { listeners } = load();
    expect([...listeners.keys()].sort()).toEqual(["activate", "fetch", "install", "message", "notificationclick", "push"]);
  });

  it("shows the notification it is sent", async () => {
    const sw = load();
    sw.fire("push", push({ title: "General Chemistry", body: "a question from the assistant", url: "/workspace/gc/course#panel=needs-you", tag: "course:gc" }));
    await sw.settle();
    expect(sw.shown).toEqual([["General Chemistry", { body: "a question from the assistant", tag: "course:gc", renotify: true, data: { url: "/workspace/gc/course#panel=needs-you" } }]]);
  });

  it("opens its page on tap, and only pages of this site's workspace", async () => {
    for (const [given, want] of [
      ["/workspace/gc/course#panel=assistant", "/workspace/gc/course#panel=assistant"],
      ["https://evil.example/x", "/workspace"], ["//evil.example/x", "/workspace"], ["/workspace\\..\\x", "/workspace"],
      ["javascript:alert(1)", "/workspace"], [undefined, "/workspace"],
    ] as const) {
      const sw = load();
      sw.fire("push", push({ title: "T", body: "B", url: given }));
      await sw.settle();
      const closed: boolean[] = [];
      sw.fire("notificationclick", { notification: { data: sw.shown[0]![1]["data"], close: () => closed.push(true) } });
      await sw.settle();
      expect(sw.opened).toEqual([want]);
      expect(closed).toEqual([true]);
    }
  });

  it("an unreadable message still shows something plain", async () => {
    const sw = load();
    sw.fire("push", { data: { json: () => { throw new Error("not json"); } } });
    await sw.settle();
    expect(sw.shown[0]![0]).toBe("Alembic");
    expect(sw.shown[0]![1]["body"]).toBe("Something needs you");
  });

  it("installs even when the offline page can't be kept (notifications never depend on it)", async () => {
    const sw = load(); // every request fails
    sw.fire("install", {});
    await expect(sw.settle()).resolves.toBeDefined();
    sw.fire("push", push({ title: "T", body: "B" }));
    await sw.settle();
    expect(sw.shown).toHaveLength(1);
  });
});

describe("push-sw.js: offline courses (Door F stage 2)", () => {
  it("keeps /offline, the build files its page names, and the editor's pinned script fetched with its integrity", async () => {
    const sw = await withKeptPage();
    const kept = [...sw.caches.stores.get("alembic-offline-v1")!.keys()].sort();
    expect(kept).toEqual(["/__alembic-offline-meta", "/_next/static/chunks/editor-kit.js", "/_next/static/chunks/main-abc.js", "/_next/static/chunks/page-9.js", "/_next/static/css/app-1.css", "/offline", ...CMS.map((c) => c.url)].sort());
    // The kept page keeps its own security headers (its script policy and nonce).
    const page = await (await sw.caches.api.open("alembic-offline-v1")).match("/offline");
    expect(page!.headers.get("content-security-policy")).toBe("script-src 'nonce-n'");
  });

  it("[blind F1] keeps the editors' chunks at install, followed from the page's own scripts (no visit to a page needed)", async () => {
    const sw = await withKeptPage();
    expect(sw.caches.stores.get("alembic-offline-v1")!.has("/_next/static/chunks/editor-kit.js")).toBe(true);
    // A later visit with the same build only renews the page: nothing else is fetched again.
    sw.fetch.mockClear();
    sw.fire("message", { data: { type: "offline-keep" }, ports: [] });
    await sw.settle();
    expect(sw.fetch.mock.calls.map((c) => (typeof c[0] === "string" ? c[0] : (c[0] as Request).url))).toEqual(["/offline"]);
  });

  it("[blind F2] a workspace page asked for while the browser says it is offline goes straight to /offline; online the network is asked with no saved copy", async () => {
    const off = load({ fetch: online, onLine: false });
    off.fire("install", {});
    await off.settle();
    off.fetch.mockClear();
    const r = await off.request(`${ORIGIN}/workspace/gc/needs-you`, { mode: "navigate" });
    expect(r!.headers.get("location")).toBe(`${ORIGIN}/offline?c=gc&n=needs-you`);
    expect(off.fetch).not.toHaveBeenCalled();
    const on = await withKeptPage();
    on.fetch.mockClear();
    on.fetch.mockImplementation(async () => new Response("live"));
    await on.request(`${ORIGIN}/workspace/gc/needs-you`, { mode: "navigate" });
    expect(on.fetch.mock.calls[0]![1]).toMatchObject({ cache: "no-store", credentials: "include", redirect: "manual" });
  });

  it("[claim] never answers online: a workspace page, a build file and the editor's script come from the network", async () => {
    const sw = await withKeptPage();
    sw.caches.reads.length = 0;
    sw.fetch.mockImplementation(async (req) => new Response(`network ${typeof req === "string" ? req : req.url}`));
    for (const [url, mode] of [[`${ORIGIN}/`, "navigate"], [`${ORIGIN}/guide`, "navigate"], [`${ORIGIN}/workspace/gc/doc/a.md`, "navigate"], [`${ORIGIN}/workspace`, "navigate"], [`${ORIGIN}/offline`, "navigate"], [`${ORIGIN}/_next/static/chunks/main-abc.js`, "no-cors"], [CM, "cors"]] as const) {
      const r = await sw.request(url, { mode });
      expect(await r!.text()).toBe(`network ${url}`);
    }
    expect(sw.caches.reads).toEqual([]);
  });

  it("[claim] a studio page offline opens the kept course: sent to /offline with the course and the page", async () => {
    const sw = await withKeptPage();
    sw.fetch.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
    for (const [from, to] of [
      ["/workspace/gc/doc/units/gases/study%20guide.md", "/offline?c=gc&p=units%2Fgases%2Fstudy+guide.md"],
      ["/workspace/gc/course", "/offline?c=gc"],
      ["/workspace/gc/assistant?from=units%2Fa.md", "/offline?c=gc&p=units%2Fa.md&n=assistant"],
      ["/workspace/gc/history/a.md", "/offline?c=gc&p=a.md&n=history"],
      ["/workspace/gc/publish", "/offline?c=gc&n=publish"],
      // Any other page of the site whose network fails: the list of kept courses (blind re-check F2).
      ["/", "/offline"],
      ["/guide/start", "/offline"],
      ["/workspace", "/offline"],
    ]) {
      const r = await sw.request(`${ORIGIN}${from}`, { mode: "navigate" });
      expect(r!.status, from).toBe(302);
      expect(r!.headers.get("location"), from).toBe(`${ORIGIN}${to}`);
    }
    // /offline itself, offline: the kept page.
    const page = await sw.request(`${ORIGIN}/offline?c=gc&p=a.md`, { mode: "navigate" });
    expect(await page!.text()).toBe(OFFLINE_HTML);
  });

  it("without a kept offline page, a failed page stays the browser's own error", async () => {
    const sw = load();
    const r = await sw.request(`${ORIGIN}/workspace/gc/course`, { mode: "navigate" });
    expect(r!.type).toBe("error");
  });

  it("leaves everything else alone: other pages, other sites, sending (POST), the sync", async () => {
    const sw = await withKeptPage();
    expect(await sw.request(`${ORIGIN}/auth/signout`, { mode: "navigate", method: "POST" })).toBeNull();
    expect(await sw.request(`${ORIGIN}/workspace/gc/present`, { mode: "navigate", method: "POST" })).toBeNull();
    expect(await sw.request(`${ORIGIN}/workspace/gc/sync`, { method: "POST" })).toBeNull();
    expect(await sw.request(`${ORIGIN}/workspace/gc/asset/a.png`)).toBeNull();
    expect(await sw.request("https://evil.example/workspace/gc/course", { mode: "navigate" })).toBeNull();
    expect(await sw.request("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js")).toBeNull();
  });

  it("keeps a build file only when the offline page loads it (the editors it opens), and serves it from there offline", async () => {
    const sw = load({ fetch: async (req) => new Response(`file ${typeof req === "string" ? req : req.url}`), clients: { o: `${ORIGIN}/offline?warm=1`, s: `${ORIGIN}/workspace/gc/course` } });
    await sw.request(`${ORIGIN}/_next/static/chunks/studio-only.js`, { clientId: "s" });
    await sw.request(`${ORIGIN}/_next/static/chunks/editor-kit.js`, { clientId: "o" });
    await sw.settle();
    expect([...(sw.caches.stores.get("alembic-offline-v1")?.keys() ?? [])]).toEqual(["/_next/static/chunks/editor-kit.js"]);
    sw.fetch.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
    expect(await (await sw.request(`${ORIGIN}/_next/static/chunks/editor-kit.js`, { clientId: "o" }))!.text()).toBe(`file ${ORIGIN}/_next/static/chunks/editor-kit.js`);
    await expect(sw.request(`${ORIGIN}/_next/static/chunks/studio-only.js`, { clientId: "o" })).rejects.toThrow();
  });

  it("a new build replaces the previous build's kept files; a page can ask to keep it again", async () => {
    const sw = await withKeptPage();
    sw.fetch.mockImplementation(async (req, init) => {
      const url = typeof req === "string" ? req : req.url;
      if (url === "/offline") return new Response(`<script src="/_next/static/chunks/main-NEW.js"></script>`);
      return online(req, init);
    });
    const replies: unknown[] = [];
    sw.fire("message", { data: { type: "offline-keep" }, ports: [{ postMessage: (m: unknown) => replies.push(m) }] });
    await sw.settle();
    expect(replies).toEqual([{ ok: true, build: "/_next/static/chunks/main-NEW.js" }]);
    expect([...sw.caches.stores.get("alembic-offline-v1")!.keys()].sort()).toEqual(["/__alembic-offline-meta", "/_next/static/chunks/main-NEW.js", "/offline", ...CMS.map((c) => c.url)].sort());
    void replies;
  });

  it("[Door F audit 1] a new build stopped half-way never leaves a kept offline page without its files", async () => {
    const sw = await withKeptPage();
    const store = sw.caches.stores.get("alembic-offline-v1")!;
    const before = new Map(store);
    sw.fetch.mockImplementation(async (req, init) => {
      const url = typeof req === "string" ? req : req.url;
      if (url === "/offline") return new Response(`<script src="/_next/static/chunks/main-NEW.js"></script>`);
      return online(req, init);
    });
    // The helper is stopped just as it writes the new offline page (before this fix it had already emptied its store).
    const origSet = store.set.bind(store);
    store.set = (k: string, v: Response) => { if (k === "/offline") throw new Error("stopped"); return origSet(k, v); };
    const replies: unknown[] = [];
    sw.fire("message", { data: { type: "offline-keep" }, ports: [{ postMessage: (m: unknown) => replies.push(m) }] });
    await sw.settle();
    expect(replies).toEqual([{ ok: false }]);
    // The kept build is whole: its offline page and every file it names are still there.
    for (const k of before.keys()) expect(store.has(k), k).toBe(true);
    expect(await store.get("/offline")!.clone().text()).toBe(OFFLINE_HTML);
  });

  it("each installed orz editor's pinned script is one the worker keeps (address and integrity)", () => {
    const req = createRequire(import.meta.url);
    for (const pkg of ["orz-mdhtml-browser", "orz-slides-browser", "orz-paged-browser"]) {
      const dir = resolve(dirname(req.resolve(`${pkg}/package.json`)), "esm");
      const bundle = readFileSync(resolve(dir, readdirSync(dir).find((f) => f.endsWith(".mjs"))!), "utf8");
      const path = /CODEMIRROR6_PATH="([^"]+)"/.exec(bundle)![1];
      const integrity = /CODEMIRROR6_INTEGRITY="([^"]+)"/.exec(bundle)![1];
      // The address is orz-markdown@<its VERSION>/<path>; the bundle names that version as VERSION="x.y.z" next to the URL's module.
      expect(bundle, pkg).toContain("https://cdn.jsdelivr.net/npm/orz-markdown@${");
      const versions = [...bundle.matchAll(/VERSION="(\d+\.\d+\.\d+)"/g)].map((v) => v[1]);
      const kept = CMS.filter((c) => versions.includes(/orz-markdown@([^/]+)\//.exec(c.url)![1]));
      expect(kept.length, pkg).toBeGreaterThan(0);
      for (const c of kept) {
        expect(c.url, pkg).toBe(`https://cdn.jsdelivr.net/npm/orz-markdown@${/orz-markdown@([^/]+)\//.exec(c.url)![1]}/${path}`);
        expect(c.integrity, pkg).toBe(integrity);
      }
    }
  });

  it("[blind F2] the helper and the page agree on where each workspace address goes offline", async () => {
    const { offlineAddressFor } = await import("@/lib/offline/address");
    const ctx: Record<string, unknown> = { self: { location: { origin: ORIGIN }, addEventListener: () => {} }, URL, URLSearchParams, Response, Request, caches: {}, fetch: async () => new Response("") };
    runInNewContext(SOURCE, ctx);
    const sw = ctx["offlineAddress"] as (u: URL) => string | null;
    for (const p of ["/workspace", "/workspace/", "/workspace/gc", "/workspace/gc/course", "/workspace/gc/needs-you", "/workspace/gc/publish", "/workspace/gc/people",
      "/workspace/gc/sources", "/workspace/gc/assistant?from=units%2Fa.md", "/workspace/gc/doc/units/a%20b.md", "/workspace/gc/history/x.md", "/workspace/settings",
      "/workspace/offline-access", "/workspacex", "/portal", "/guide"]) {
      const u = new URL(p, ORIGIN);
      expect(offlineAddressFor(u), p).toBe(sw(u));
    }
    expect(offlineAddressFor(new URL("/workspace/gc/needs-you", ORIGIN))).toBe("/offline?c=gc&n=needs-you");
    expect(offlineAddressFor(new URL("/portal", ORIGIN))).toBeNull();
  });
});
