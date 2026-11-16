/**
 * The fetch proxy (C6; agent-runtime-v3 §23) against real local HTTP servers. The test's DNS answers made-up public
 * addresses, and the connection to such an address goes (through the real pinned transport) to a local server, so
 * every check the proxy makes on addresses runs as in production.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assembleFetchPolicy, type FetchLimits } from "@alembic/package-contract/fetch-policy";
import { handleFetch, keyHash, type Begun, type OpenRequest, type ProxyDeps } from "./proxy";
import { cutText, htmlToText } from "./text";
import { openPinned } from "./transport";

const KEY = "afk_" + "k".repeat(43);
const PUBLIC = "93.184.216.34"; // a public address the test's DNS hands out

let server: Server;
let port = 0;
const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => void>();
const seen: { host?: string; method?: string; path?: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ host: req.headers.host, method: req.method, path: req.url });
    const h = routes.get(req.url ?? "");
    if (h) h(req, res);
    else res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<html><head><title>Gas</title><script>alert(1)</script></head><body><h1>Ideal gas</h1><p>PV&nbsp;=&nbsp;nRT</p></body></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

function policy(limits: Partial<FetchLimits> = {}) {
  return assembleFetchPolicy({
    rules: [{ host: "wikipedia.org", rule: "allow", scope: "all" }, { host: "inside.example", rule: "allow", scope: "all" }, { host: "orz.how", rule: "deny", scope: "all" }],
    siteTypeKey: "oer-course@1", packageId: "p1", alembicHost: "https://alembic-test.orz.how", sourceHosts: ["webbook.nist.gov"], limits,
  });
}

function deps(o: { limits?: Partial<FetchLimits>; dns?: Record<string, string[]>; begin?: Begun | null; resolve?: ProxyDeps["resolve"] } = {}) {
  const ends: { url: string | null; status: number | null; bytes: number; outcome: string }[] = [];
  const opened: OpenRequest[] = [];
  const dns: Record<string, string[]> = { "en.wikipedia.org": [PUBLIC], "webbook.nist.gov": [PUBLIC], "inside.example": ["10.0.0.5"], ...o.dns };
  const d: ProxyDeps = {
    begin: vi.fn(async (h: string) => (h === keyHash(KEY) ? (o.begin === undefined ? { logId: 1, jobId: "aj-000000000001", policy: JSON.parse(JSON.stringify(policy(o.limits))), refused: null } : o.begin) : null)),
    end: vi.fn(async (_id, r) => { ends.push(r); }),
    resolve: o.resolve ?? (async (h) => (dns[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 as const : 4 as const }))),
    // The made-up public address is this test's local server; any other address would be a real connection.
    open: vi.fn(async (r: OpenRequest) => {
      opened.push(r);
      if (r.ip !== PUBLIC) throw new Error(`the test would have connected to ${r.ip}`);
      return openPinned({ ...r, protocol: "http:", ip: "127.0.0.1", port });
    }),
  };
  return Object.assign(d, { ends, opened });
}
const get = (url: string, d: ProxyDeps, extra = "") => handleFetch("GET", `/fetch?url=${encodeURIComponent(url)}${extra}`, { "x-fetch-key": KEY }, d);

describe("the fetch proxy (C6)", () => {
  it("[C6.1] reads an allowed page as text: GET upstream, the title and text without scripts; raw=1 keeps the HTML; logged without the body", async () => {
    const d = deps();
    const r = await get("http://en.wikipedia.org/wiki/Ideal_gas_law", d);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: "http://en.wikipedia.org/wiki/Ideal_gas_law", status: 200, contentType: "text/html", truncated: false });
    expect(r.body["text"]).toBe("Gas\n\nIdeal gas\n\nPV = nRT");
    expect(seen.at(-1)).toMatchObject({ method: "GET", host: `en.wikipedia.org:${port}`, path: "/wiki/Ideal_gas_law" });
    expect(d.ends).toEqual([{ url: "http://en.wikipedia.org/wiki/Ideal_gas_law", status: 200, bytes: expect.any(Number), outcome: "ok" }]);
    expect(JSON.stringify(d.ends)).not.toContain("nRT");
    expect(String((await get("http://en.wikipedia.org/wiki/X", deps(), "&raw=1")).body["text"])).toContain("<script>");
  });

  it("[C6.1] any method but GET is refused before anything else", async () => {
    for (const m of ["POST", "PUT", "DELETE", "HEAD", "PATCH", "OPTIONS", "CONNECT"]) {
      const d = deps();
      expect((await handleFetch(m, "/fetch?url=http%3A%2F%2Fen.wikipedia.org%2F", { "x-fetch-key": KEY }, d)).status, m).toBe(405);
      expect(d.begin).not.toHaveBeenCalled();
    }
  });

  it("[C6.2] no key, a malformed key, or a key the database doesn't accept (another job's ended job, revoked, expired) is refused", async () => {
    const d = deps();
    expect((await handleFetch("GET", "/fetch?url=x", {}, d)).status).toBe(401);
    expect((await handleFetch("GET", "/fetch?url=x", { "x-fetch-key": "agk_" + "k".repeat(43) }, d)).status).toBe(401);
    expect((await handleFetch("GET", "/fetch?url=x", { "x-fetch-key": "afk_" + "z".repeat(43) }, d)).status).toBe(401);
    expect(d.open).not.toHaveBeenCalled();
  });

  it("[C6.6] over the job's rate or quota is refused (429); a policy that can't be read fails closed", async () => {
    expect((await get("http://en.wikipedia.org/", deps({ begin: { logId: null, jobId: "j", policy: {}, refused: "rate" } }))).status).toBe(429);
    expect((await get("http://en.wikipedia.org/", deps({ begin: { logId: null, jobId: "j", policy: {}, refused: "quota" } }))).status).toBe(429);
    const bad = deps({ begin: { logId: 7, jobId: "j", policy: { allow: ["10.0.0.1"] }, refused: null } });
    expect((await get("http://en.wikipedia.org/", bad)).status).toBe(503);
    expect(bad.open).not.toHaveBeenCalled();
  });

  it("[C6.3] internal addresses in every notation are refused without a lookup or a connection; the log keeps only the host", async () => {
    for (const u of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/iam/", "http://[::1]/", "http://2130706433/", "http://0177.0.0.1/",
      "http://0x7f000001/", "http://127.1/", "http://[::ffff:169.254.169.254]/", "http://localhost/", "http://metadata.google.internal/", "file:///etc/passwd",
      "https://alembic-test.orz.how/api/agent/changes", "https://en.wikipedia.org.evil.example/", "http://user:pw@en.wikipedia.org/"]) {
      const d = deps();
      const r = await get(u, d);
      expect(r.status, u).toBe(403);
      expect(d.opened, u).toHaveLength(0);
      expect(d.ends[0]!.outcome, u).not.toBe("ok");
    }
    const d = deps();
    await get("https://en.wikipedia.org/w?q=ibsec_64405db0626f01004f92e481", d);
    expect(d.ends[0]!.url).toBe("en.wikipedia.org"); // a refused address carries anything: only its host is logged
  });

  it("[C6.3] an allowed name that resolves to an internal address (or to any internal one among several) is refused", async () => {
    for (const ips of [["10.0.0.5"], [PUBLIC, "127.0.0.1"], ["169.254.169.254"], ["::1"], ["fd12::1"], ["::ffff:10.0.0.1"]]) {
      const d = deps({ dns: { "en.wikipedia.org": ips } });
      const r = await get("http://en.wikipedia.org/", d);
      expect(r.status, ips.join()).toBe(403);
      expect(d.opened).toHaveLength(0);
    }
  });

  it("[C6.3] DNS rebinding: the name is resolved once per hop and the connection goes to the checked address", async () => {
    let n = 0;
    const d = deps({ resolve: async () => [{ address: n++ === 0 ? PUBLIC : "127.0.0.1", family: 4 }] });
    const r = await get("http://en.wikipedia.org/wiki/Gas", d);
    expect(r.status).toBe(200);
    expect(n).toBe(1);
    expect(d.opened.map((o) => o.ip)).toEqual([PUBLIC]);
  });

  it("[C6.3] the pinned transport connects to the given address and never looks the name up", async () => {
    const res = await openPinned({ protocol: "http:", host: "no-such-host.invalid", ip: "127.0.0.1", family: 4, port, path: "/", headers: {}, signal: new AbortController().signal });
    expect(res.status).toBe(200);
    res.destroy();
    expect(seen.at(-1)!.host).toBe(`no-such-host.invalid:${port}`);
  });

  it("[C6.3] every redirect is checked again: to an internal address, a host that resolves inside, a host not allowed, Alembic's own host, another port; too many redirects", async () => {
    const to = (loc: string) => (_q: IncomingMessage, s: ServerResponse) => s.writeHead(302, { location: loc }).end();
    routes.set("/r-meta", to("http://169.254.169.254/latest/meta-data/"));
    routes.set("/r-v6", to("http://[::1]:8080/"));
    routes.set("/r-port", to("http://en.wikipedia.org:6379/"));
    routes.set("/r-inside", to("http://inside.example/"));
    routes.set("/r-other", to("https://evil.example/"));
    routes.set("/r-own", to("https://alembic-test.orz.how/api/agent/changes"));
    routes.set("/r-loop", to("/r-loop"));
    for (const p of ["/r-meta", "/r-v6", "/r-port", "/r-inside", "/r-other", "/r-own"]) {
      const d = deps();
      const r = await get(`http://en.wikipedia.org${p}`, d);
      expect(r.status, p).toBe(403);
      expect(String(r.body["error"]), p).toMatch(/^a redirect went somewhere not allowed|points to an internal address/);
      expect(d.opened, p).toHaveLength(1);
    }
    const loop = deps({ limits: { maxRedirects: 3 } });
    expect((await get("http://en.wikipedia.org/r-loop", loop)).status).toBe(508);
    expect(loop.opened).toHaveLength(4);
    routes.set("/r-ok", to("http://webbook.nist.gov/chemistry/"));
    const ok = deps();
    const r = await get("http://en.wikipedia.org/r-ok", ok);
    expect([r.status, r.body["finalUrl"]]).toEqual([200, "http://webbook.nist.gov/chemistry/"]);
  });

  it("[C6.5] too large: by its declared length, by what arrives, and after decompression (a gzip bomb)", async () => {
    routes.set("/big-declared", (_q, s) => { s.writeHead(200, { "content-type": "text/plain", "content-length": String(10_000_000) }); s.end(); });
    routes.set("/big-stream", (_q, s) => { s.writeHead(200, { "content-type": "text/plain" }); for (let i = 0; i < 40; i++) s.write("x".repeat(1024)); s.end(); });
    const bomb = gzipSync(Buffer.alloc(5_000_000, 0x61));
    routes.set("/bomb", (_q, s) => { s.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": String(bomb.length) }); s.end(bomb); });
    for (const p of ["/big-declared", "/big-stream", "/bomb"]) {
      const d = deps({ limits: { maxBytes: 16 * 1024 } });
      const r = await get(`http://en.wikipedia.org${p}`, d);
      expect(r.status, p).toBe(413);
      expect(d.ends[0]!.outcome).toBe("too large");
    }
    const small = gzipSync(Buffer.from("hello gas"));
    routes.set("/gz", (_q, s) => s.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }).end(small));
    expect((await get("http://en.wikipedia.org/gz", deps())).body["text"]).toBe("hello gas");
  });

  it("[C6.5] slow-loris: a page that trickles forever, one that stops sending, and one that never answers all end at their limits", async () => {
    const timers: NodeJS.Timeout[] = [];
    routes.set("/trickle", (_q, s) => { s.writeHead(200, { "content-type": "text/plain" }); timers.push(setInterval(() => s.write("x"), 50)); });
    routes.set("/stall", (_q, s) => { s.writeHead(200, { "content-type": "text/plain" }); s.write("x"); });
    routes.set("/silent", () => { /* never answers */ });
    const t0 = Date.now();
    const trickle = await get("http://en.wikipedia.org/trickle", deps({ limits: { timeoutMs: 600, idleMs: 400 } }));
    expect([trickle.status, Date.now() - t0 < 2000]).toEqual([504, true]);
    expect((await get("http://en.wikipedia.org/stall", deps({ limits: { timeoutMs: 5000, idleMs: 300 } }))).body["error"]).toBe("the page stopped sending");
    const t1 = Date.now();
    const silent = await get("http://en.wikipedia.org/silent", deps({ limits: { timeoutMs: 500 } }));
    expect([silent.status, Date.now() - t1 < 2000]).toEqual([504, true]);
    timers.forEach(clearInterval);
  });

  it("[C6.5] only the listed content types are read; another type of a successful answer is refused; an error page comes back empty", async () => {
    routes.set("/pdf", (_q, s) => s.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.7"));
    routes.set("/png", (_q, s) => s.writeHead(200, { "content-type": "image/png" }).end("x"));
    routes.set("/missing", (_q, s) => s.writeHead(404, { "content-type": "image/png" }).end("x"));
    routes.set("/json", (_q, s) => s.writeHead(200, { "content-type": "application/json" }).end('{"a":1}'));
    expect((await get("http://en.wikipedia.org/pdf", deps())).status).toBe(415);
    expect((await get("http://en.wikipedia.org/png", deps())).status).toBe(415);
    expect((await get("http://en.wikipedia.org/missing", deps())).body).toMatchObject({ status: 404, text: "" });
    expect((await get("http://en.wikipedia.org/json", deps())).body).toMatchObject({ status: 200, contentType: "application/json", text: '{"a":1}' });
  });

  it("[C6.5] the text handed back is cut at its limit, never inside a character", async () => {
    routes.set("/long", (_q, s) => s.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("é".repeat(1000)));
    const r = await get("http://en.wikipedia.org/long", deps({ limits: { maxTextBytes: 101 } }));
    expect(r.body).toMatchObject({ text: "é".repeat(50), truncated: true });
    expect(cutText("abc", 10)).toEqual({ text: "abc", truncated: false });
    expect(htmlToText("<p>a &amp; b &#x3b1;</p><style>p{}</style>")).toBe("a & b α");
  });

  it("[C6.6] at most two reads of one job at once", async () => {
    const release: (() => void)[] = [];
    routes.set("/hold", (_q, s) => { release.push(() => s.writeHead(200, { "content-type": "text/plain" }).end("ok")); });
    const d = deps();
    const a = get("http://en.wikipedia.org/hold", d), b = get("http://en.wikipedia.org/hold", d);
    await vi.waitFor(() => expect(release).toHaveLength(2));
    expect((await get("http://en.wikipedia.org/hold", d)).status).toBe(429);
    release.forEach((f) => f());
    expect([(await a).status, (await b).status]).toEqual([200, 200]);
    expect((await get("http://en.wikipedia.org/", d)).status).toBe(200);
  });
});
