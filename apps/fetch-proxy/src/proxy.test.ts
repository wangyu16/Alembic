/**
 * The fetch proxy (C6; agent-runtime-v3 §23) against real local HTTP servers. The test's DNS answers made-up public
 * addresses, and the connection to such an address goes (through the real pinned transport) to a local server, so
 * every check the proxy makes on addresses runs as in production.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assembleFetchPolicy, type FetchLimits } from "@alembic/package-contract/fetch-policy";
import { handleFetch, keyHash, proxyMemoryFromEnv, PROXY_MEMORY, READ_MEMORY_FACTOR, type Begun, type OpenRequest, type ProxyDeps, type ProxyMemory } from "./proxy";
import { cutText, HTML_INPUT_CAP, htmlToText, readHtml } from "./text";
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
    siteTypeKey: "oer-course@1", packageId: "p1", alembicHost: "https://alembic-test.orz.how", sourcePages: ["webbook.nist.gov/chemistry/"], limits,
  });
}

function deps(o: { limits?: Partial<FetchLimits>; dns?: Record<string, string[]>; begin?: Begun | null; resolve?: ProxyDeps["resolve"]; memory?: ProxyMemory } = {}) {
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
    ...(o.memory ? { memory: o.memory } : {}),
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

describe("C6 audit round 1", () => {
  const ADVERSARIAL: [string, string][] = [["<", "<"], ["<p", "<p"], ["<!--", "<!--"], ["<script", "<script"], ["<script ", "<script "], ["<title>", "<title>"],
    ["<p>", "<p>"], ["</", "</"], ["<a b='", "<a b='"], ["<!", "<!"], ["<?", "<?"], ["<style>x", "<style>x"], ["mixed", "<p<!--<script</title<"]];
  const FIVE_MB = 5 * 1024 * 1024;

  it("[C6.5] MEDIUM: 5 MB of adversarial markup (unclosed tags, comments, scripts) becomes text in well under a second, each", () => {
    for (const [name, unit] of ADVERSARIAL) {
      const html = unit.repeat(Math.ceil(FIVE_MB / unit.length));
      const t = performance.now();
      htmlToText(html);
      expect(performance.now() - t, name).toBeLessThan(1000);
    }
  });

  it("[C6.5] MEDIUM: the text is the same as before for ordinary pages", () => {
    expect(htmlToText("<p>a &amp; b &#x3b1;</p><style>p{}</style>")).toBe("a & b α");
    expect(htmlToText("<html><head><title>T &amp; U</title><meta charset=utf-8><script>x()</script></head><body><h1>Head</h1><p>One<br>two</p><!-- c --><div>3 &lt; 4</div></body></html>"))
      .toBe("T & U\n\nHead\n\nOne\ntwo\n\n3 < 4");
    expect(htmlToText("<title>A</title><p>body without a head closed</p>")).toBe("A\n\nbody without a head closed");
    expect(htmlToText("x < y and y > z <b>bold</b><SCRIPT type=x>alert(1)</SCRIPT >end<svg><text>no</text></svg>.")).toBe("x < y and y > z bold end .");
    expect(htmlToText("before<script>never closed")).toBe("before");
    expect(htmlToText("a<p")).toBe("a");
    expect(htmlToText("x".repeat(10) + "<p>".repeat(3))).toBe("x".repeat(10));
    expect(HTML_INPUT_CAP).toBeGreaterThanOrEqual(PROXY_MEMORY.budgetBytes / READ_MEMORY_FACTOR);
  });

  it("[C6.5] MEDIUM: given a time, reading stops there and the text so far comes back marked cut (no timer can fire meanwhile)", () => {
    const html = "<div>x</div>".repeat(Math.ceil(FIVE_MB / 12));
    const t = performance.now();
    const r = readHtml(html, t + 20);
    expect(performance.now() - t).toBeLessThan(250);
    expect(r.cut).toBe(true);
    expect(r.text.startsWith("x\n\nx")).toBe(true);
    expect(readHtml("<p>a</p>").cut).toBe(false);
    expect(readHtml("<p>" + "a".repeat(HTML_INPUT_CAP)).cut).toBe(true);
  });

  it("[C6.5] MEDIUM: through the proxy, 5 MB of '<' comes back within the deadline, and the deadline's timers still run", async () => {
    const body = "<".repeat(FIVE_MB);
    routes.set("/lt", (_q, s) => s.writeHead(200, { "content-type": "text/html" }).end(body));
    let ticks = 0;
    const iv = setInterval(() => ticks++, 100);
    const t = performance.now();
    const r = await get("http://en.wikipedia.org/lt", deps({ limits: { maxBytes: 6 * 1024 * 1024, timeoutMs: 3000 } }));
    const ms = performance.now() - t;
    clearInterval(iv);
    expect(r.status).toBe(200);
    expect(ms).toBeLessThan(3000);
    expect(ticks).toBeGreaterThanOrEqual(Math.floor(ms / 100) - 3); // the event loop never stalled for long
  });

  it("[C6.8] LOW-6: one memory budget and a cap on reads at once for the whole proxy; a job's byte limit lowered to what one read may hold", async () => {
    const release: (() => void)[] = [];
    routes.set("/hold6", (_q, s) => { release.push(() => s.writeHead(200, { "content-type": "text/plain" }).end("ok")); });
    // At most one read at once.
    const one = deps({ memory: { budgetBytes: 100 * 1024 * 1024, maxConcurrent: 1 } });
    const a = get("http://en.wikipedia.org/hold6", one);
    await vi.waitFor(() => expect(release).toHaveLength(1));
    const busy = await get("http://en.wikipedia.org/hold6", one);
    expect([busy.status, one.ends.at(-1)!.outcome]).toEqual([503, "proxy busy"]);
    release.shift()!();
    expect((await a).status).toBe(200);
    // Room in the budget for one read of 16 KB, not two.
    const lim = { maxBytes: 16 * 1024 };
    const budget = deps({ limits: lim, memory: { budgetBytes: 16 * 1024 * READ_MEMORY_FACTOR * 1.5, maxConcurrent: 4 } });
    const b = get("http://en.wikipedia.org/hold6", budget);
    await vi.waitFor(() => expect(release).toHaveLength(1));
    expect((await get("http://en.wikipedia.org/hold6", budget)).status).toBe(503);
    release.shift()!();
    expect((await b).status).toBe(200);
    // A job allowed 5 MB on a proxy whose budget holds 1 KB a read gets 1 KB.
    routes.set("/two-kb", (_q, s) => s.writeHead(200, { "content-type": "text/plain" }).end("x".repeat(2048)));
    expect((await get("http://en.wikipedia.org/two-kb", deps({ memory: { budgetBytes: 1024 * READ_MEMORY_FACTOR, maxConcurrent: 4 } }))).status).toBe(413);
    // The defaults: 120 MB for reads (a 256 MB container), the default 5 MB limit → 30 MB a read (audit round 2's
    // factor of 6) → four at once, the cap.
    expect(PROXY_MEMORY).toEqual({ budgetBytes: 120 * 1024 * 1024, maxConcurrent: 4 });
    expect(Math.floor(PROXY_MEMORY.budgetBytes / (5 * 1024 * 1024 * READ_MEMORY_FACTOR))).toBe(4);
    expect(proxyMemoryFromEnv({ FETCH_PROXY_MEMORY_MB: "64", FETCH_PROXY_MAX_READS: "2" })).toEqual({ budgetBytes: 64 * 1024 * 1024, maxConcurrent: 2 });
    expect(proxyMemoryFromEnv({ FETCH_PROXY_MEMORY_MB: "x" })).toEqual(PROXY_MEMORY);
  });

  it("[C6.4] MEDIUM: a course link is its page, not its host: another page of the same host, or the page with a query, is refused", async () => {
    expect((await get("https://webbook.nist.gov/chemistry/fluid/", deps())).status).toBe(200);
    for (const u of ["https://webbook.nist.gov/cgi/cbook.cgi?Name=x", "https://webbook.nist.gov/chemistry/?q=secret", "https://webbook.nist.gov/"]) {
      const d = deps();
      expect((await get(u, d)).status, u).toBe(403);
      expect(d.opened, u).toHaveLength(0);
    }
  });
});

describe("C6 audit round 2", () => {
  const FIVE_MB = 5 * 1024 * 1024;
  const TEXT_MAX = 512 * 1024;
  const utf8 = (s: string) => new TextEncoder().encode(s).length;

  it("[C6.8] MEDIUM-1: 5 MB adversarial pages become text in a 160 MB heap, each read's peak (heap and buffers) under 20 MB, the text at its limit", () => {
    // In its own Node, with the proxy container's heap: bytes → decoded → text → cut, as the proxy does them.
    const script = `
      const { readHtml, decodeBody, cutText } = await import(process.argv[1]);
      const N = ${FIVE_MB}, CAP = ${TEXT_MAX}, enc = new TextEncoder(), res = {};
      for (const unit of JSON.parse(process.argv[2])) {
        const u = enc.encode(unit.replace(/^WIDE/, "")), bytes = new Uint8Array(N);
        for (let i = 0; i < N; i += u.length) bytes.set(u.subarray(0, Math.min(u.length, N - i)), i);
        if (unit.startsWith("WIDE")) bytes.set(enc.encode("中"), 0); // the whole page a two-byte string
        globalThis.gc(); globalThis.gc();
        const m0 = process.memoryUsage(), base = m0.heapUsed + m0.external;
        let peak = 0;
        const iv = setInterval(() => { const m = process.memoryUsage(); peak = Math.max(peak, m.heapUsed + m.external); }, 1);
        await new Promise((r) => setTimeout(r, 5));
        const h = readHtml(decodeBody(bytes, "text/html"), performance.now() + 60000, CAP);
        const c = cutText(h.text, CAP);
        const m = process.memoryUsage(); peak = Math.max(peak, m.heapUsed + m.external); clearInterval(iv);
        res[unit] = { mb: (peak - base) / 1048576, bytes: enc.encode(c.text).length, cut: h.cut || c.truncated };
      }
      console.log(JSON.stringify(res));`;
    const units = ["&amp; ", "&amp;", "ab ", "ab<b>", "中文 ", "<", "a", "WIDEa", "&#x1F600;", "&nbsp;x"];
    const out = execFileSync(process.execPath, ["--max-old-space-size=160", "--expose-gc", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script,
      fileURLToPath(new URL("./text.ts", import.meta.url)), JSON.stringify(units)], { encoding: "utf8", timeout: 60000 });
    const res = JSON.parse(out) as Record<string, { mb: number; bytes: number; cut: boolean }>;
    for (const u of units) {
      expect(res[u]!.mb, u).toBeLessThan(20);
      expect(res[u]!.bytes, u).toBeLessThanOrEqual(TEXT_MAX);
      expect(res[u]!.bytes, u).toBeGreaterThan(TEXT_MAX - 8);
      expect(res[u]!.cut, u).toBe(true);
    }
  }, 60000);

  it("[C6.8] MEDIUM-1: through the proxy, 5 MB of '&amp; ' gzipped comes back as 512 KB of text, marked truncated", async () => {
    const page = "&amp; ".repeat(Math.floor((FIVE_MB - 1) / 6));
    routes.set("/amp-gz", (_q, s) => s.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(gzipSync(page)));
    const r = await get("http://en.wikipedia.org/amp-gz", deps());
    expect(r.status).toBe(200);
    const text = String(r.body["text"]);
    expect(r.body["truncated"]).toBe(true);
    expect(text.startsWith("& & & ")).toBe(true);
    expect(utf8(text)).toBeLessThanOrEqual(TEXT_MAX);
    expect(utf8(text)).toBeGreaterThan(TEXT_MAX - 4);
  });

  it("[C6.8] MEDIUM-1: the text stops at its limit as it is written: the same text as without a limit, cut there, and never more", () => {
    const html = "<title>T</title>" + "<p>a &amp; b &#x1F600; 中</p>".repeat(1000);
    const whole = readHtml(html);
    expect(whole.cut).toBe(false);
    for (const max of [1, 2, 7, 100, 1001, 4096]) {
      const r = readHtml(html, Infinity, max);
      expect(r.cut, String(max)).toBe(true);
      const body = r.text.startsWith("T\n\n") ? r.text.slice(3) : r.text;
      expect(utf8(body), String(max)).toBeLessThanOrEqual(max);
      expect(whole.text.slice(3).startsWith(body), String(max)).toBe(true);
    }
    expect(readHtml("<p>abc</p>  <p></p>", Infinity, 3)).toEqual({ text: "abc", cut: false });
    // cutText encodes no more than its limit's worth of a long text.
    expect(cutText("é".repeat(10), 5)).toEqual({ text: "éé", truncated: true });
    expect(cutText("a😀".repeat(4), 3)).toEqual({ text: "a", truncated: true });
    expect(cutText("ab", 2)).toEqual({ text: "ab", truncated: false });
  });

  it("[C6.5] LOW-1: 16 M characters of entities, words, tags or lone '<' stop at their time, every pass included", () => {
    const N = 16_000_000;
    const rep = (s: string) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
    // (Each made a flat string, as a decoded page is.)
    const flat = (s: string) => new TextDecoder().decode(new TextEncoder().encode(s));
    for (const html of [rep("&amp;"), rep("ab "), rep("<b>&amp;"), rep("<"), rep(" "), "<title>" + rep(" "), rep('<a title=">">x'),
      "<a " + rep("b=1 "), "<a " + rep("="), "<!--" + rep("-"), "<!DOCTYPE" + rep("x"), "<" + rep("a"), "<script>" + rep("</scrip")].map(flat)) {
      const unit = html.slice(0, 12);
      const t = performance.now();
      const r = readHtml(html, t + 100);
      const ms = performance.now() - t;
      expect(r.cut || ms < 100, unit).toBe(true); // (a native search may finish the page in time)
      expect(ms, unit).toBeLessThan(100 + 150); // measured overrun: under 15 ms
    }
  });

  it("[C6.5] a '>' inside a quoted attribute value doesn't end the tag", () => {
    expect(htmlToText('<a title=">no" href=\'x>no\'>yes</a>')).toBe("yes");
    expect(htmlToText('<a title = ">no">yes')).toBe("yes");
    expect(htmlToText('<a b"c>yes')).toBe("yes"); // a quote not after "=" is part of a name
    expect(htmlToText('<p>before<a title=">never closed')).toBe("before");
  });

  it("[C6.5] entities and spaces as before: unknown and unterminated entities stay, a name the prototype has is not an entity", () => {
    expect(htmlToText("a &amp b &foo; c &constructor; &#0; &#x110000; &#12345678; &shy;d &AMP; &#X3B1; &#x1F600;")).toBe("a &amp b &foo; c &constructor; &#12345678; d & α 😀");
    expect(htmlToText("a \t \n \n\n\n b&#10;&#10;&#10;c<br><br><br>d")).toBe("a\n\nb\n\nc\n\nd");
    expect(htmlToText("<title> A \n &amp;\tB </title>x")).toBe("A & B\n\nx");
    // A tag, a comment's end or a closing tag across the edge of a search's window (2^18 characters) is still found.
    for (let k = -10; k <= 3; k++) {
      const x = "x".repeat((1 << 18) + k);
      expect(htmlToText(x + "</p>y")).toBe(x + "\ny");
      expect(htmlToText("<!--" + x + "-->y")).toBe("y");
      expect(htmlToText("<script>" + x + "</script>y")).toBe("y");
      expect(htmlToText("<script>" + x + "</scriptx></script>y")).toBe("y");
      expect(htmlToText("<p " + x + ">y")).toBe("y");
    }
  });
});
