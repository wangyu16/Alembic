/**
 * The fetch proxy's core (C6; agent-runtime-v3 §2, §23). One request = one fetch for one job:
 *
 *  1. GET only; the job's fetch key (`x-fetch-key`), checked in the database: live, its job running; the job's
 *     per-minute and per-job counts (refused attempts included) under a lock (`fetch_begin`).
 *  2. The job's policy is the one stored with its key (assembled from data when the job started); malformed → refused.
 *  3. Every hop: the address against the policy (http(s), no credentials, no IP literals in any notation, Alembic's
 *     hosts denied, the allowed hosts, query length, no secrets), then DNS, then every resolved address against the
 *     forbidden ranges; the connection goes to the checked address itself (no second lookup: no DNS rebinding).
 *     Redirects are followed by hand, each one a new hop, up to the policy's limit.
 *  4. Limits: one deadline for the whole fetch, a longest silence between pieces, bytes read (before and after
 *     decompression), media types; the text handed back is cut at its own limit.
 *  5. Every attempt is logged (job, address, status, bytes, outcome), never the body; a refused address keeps only
 *     its host in the log.
 */
import { createHash } from "node:crypto";
import { Readable, pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { allowedContentType, checkJobFetchUrl, isForbiddenAddress, parseJobFetchPolicy, type JobFetchPolicy } from "@alembic/package-contract/fetch-policy";
import { cutText, decodeBody, readHtml } from "./text";

export interface Upstream {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  destroy(): void;
}

export interface OpenRequest {
  protocol: "http:" | "https:";
  /** The host name (TLS name and Host header); never looked up again. */
  host: string;
  /** The checked address the connection goes to. */
  ip: string;
  family: 4 | 6;
  port: number;
  path: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface Begun { logId: number | null; jobId: string; policy: unknown; refused: string | null }

export interface ProxyDeps {
  /** `fetch_begin`: null for a key that isn't live (or whose job isn't running). */
  begin(keyHash: string): Promise<Begun | null>;
  end(logId: number, r: { url: string | null; status: number | null; bytes: number; outcome: string }): Promise<void>;
  resolve(host: string): Promise<{ address: string; family: 4 | 6 }[]>;
  open(r: OpenRequest): Promise<Upstream>;
  log?(m: string): void;
  /** The proxy's memory for reads (default `PROXY_MEMORY`). */
  memory?: ProxyMemory;
}

/**
 * Memory (C6 audit rounds 1 and 2): every read reserves its worst case, `READ_MEMORY_FACTOR` × its byte limit, from one
 * budget for the whole proxy, and at most `maxConcurrent` reads run at once. A job's byte limit is lowered to what one
 * read may hold (budget ÷ factor). What a read holds: the pieces read and their joined copy (2×), the decoded text (1×,
 * 2× when one character needs two bytes), and the readable text, written into one buffer that stops at the text limit
 * (512 KB by default, a few MB at most with its copies), never a copy of the page. Measured (round 2, 5 MB pages of
 * `&amp; `, words, tags, lone "<", CJK and a two-byte page, plain and gzipped, through the proxy with the page's own
 * server in the same process): 15–34 MB at the peak for one read, under 70 MB for four at once; the text step alone
 * under 10 MB in a 160 MB heap. Hence 6. The container has 256 MB (deploy-testing.sh): a budget of 120 MB leaves the
 * rest to Node itself. With the default 5 MB limit: 30 MB a read, four at once (the cap); at the 20 MB ceiling: one.
 */
export interface ProxyMemory { budgetBytes: number; maxConcurrent: number }
export const READ_MEMORY_FACTOR = 6;
export const PROXY_MEMORY: ProxyMemory = { budgetBytes: 120 * 1024 * 1024, maxConcurrent: 4 };

/** The memory settings from the environment (`FETCH_PROXY_MEMORY_MB`, `FETCH_PROXY_MAX_READS`); defaults otherwise. */
export function proxyMemoryFromEnv(env: Record<string, string | undefined>): ProxyMemory {
  const num = (v: string | undefined, d: number, max: number) => {
    const n = Number(v);
    return v && Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : d;
  };
  return {
    budgetBytes: num(env["FETCH_PROXY_MEMORY_MB"], PROXY_MEMORY.budgetBytes / 1024 / 1024, 4096) * 1024 * 1024,
    maxConcurrent: num(env["FETCH_PROXY_MAX_READS"], PROXY_MEMORY.maxConcurrent, 64),
  };
}

let reserved = 0;
let inFlight = 0;

export type ProxyReply = { status: number; body: Record<string, unknown> };

export const keyHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const KEY_RE = /^afk_[A-Za-z0-9_-]{43}$/;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
/** At most this many fetches of one job at once (the database counts the rest). */
export const PER_JOB_CONCURRENCY = 2;
const UA = "AlembicFetch/1 (course assistant reader; +https://alembic.orz.how)";

class Refusal extends Error {
  constructor(readonly status: number, message: string, readonly outcome = message) { super(message); }
}

const active = new Map<string, number>();

/** The host alone, for logging an address that was refused (it may carry anything). */
function hostOnly(raw: string): string | null {
  try { return new URL(raw).host.slice(0, 260) || null; } catch { return null; }
}

export async function handleFetch(method: string, reqUrl: string, headers: Record<string, string | undefined>, deps: ProxyDeps): Promise<ProxyReply> {
  if (method !== "GET") return { status: 405, body: { error: "only GET" } };
  const q = new URL(reqUrl, "http://proxy").searchParams;
  const token = headers["x-fetch-key"] ?? "";
  if (!KEY_RE.test(token)) return { status: 401, body: { error: "no fetch key" } };
  const begun = await deps.begin(keyHash(token));
  if (!begun) return { status: 401, body: { error: "this key isn't valid (revoked, expired, or its job has ended)" } };
  if (begun.refused === "rate") return { status: 429, body: { error: "too many web reads this minute; wait a minute and try again" } };
  if (begun.refused || begun.logId === null) return { status: 429, body: { error: "this job has read as many web pages as it may" } };
  const logId = begun.logId;
  const target = q.get("url") ?? "";
  const policy = parseJobFetchPolicy(begun.policy);
  const finish = async (reply: ProxyReply, url: string | null, status: number | null, bytes: number, outcome: string) => {
    await deps.end(logId, { url, status, bytes, outcome: outcome.slice(0, 200) }).catch((e) => deps.log?.(`log write failed: ${(e as Error).message}`));
    deps.log?.(`job=${begun.jobId} host=${hostOnly(target) ?? "-"} status=${status ?? "-"} bytes=${bytes} ${outcome.slice(0, 80)}`);
    return reply;
  };
  if (!policy) return finish({ status: 503, body: { error: "this job's web reading rules can't be read" } }, null, null, 0, "policy unreadable");
  if (!target || target.length > 4096) return finish({ status: 400, body: { error: "give one web address (url)" } }, null, null, 0, "no url");
  const n = active.get(begun.jobId) ?? 0;
  if (n >= PER_JOB_CONCURRENCY) return finish({ status: 429, body: { error: "one web read at a time; wait for the last one" } }, hostOnly(target), null, 0, "busy");
  const mem = deps.memory ?? PROXY_MEMORY;
  const maxBytes = Math.max(1, Math.min(policy.limits.maxBytes, Math.floor(mem.budgetBytes / READ_MEMORY_FACTOR)));
  const need = maxBytes * READ_MEMORY_FACTOR;
  if (inFlight >= mem.maxConcurrent || reserved + need > mem.budgetBytes) {
    return finish({ status: 503, body: { error: "the web reader is busy; try again in a moment" } }, hostOnly(target), null, 0, "proxy busy");
  }
  active.set(begun.jobId, n + 1);
  inFlight++;
  reserved += need;
  try {
    const r = await fetchFollowing(target, { ...policy, limits: { ...policy.limits, maxBytes } }, q.get("raw") === "1", deps);
    return finish({ status: 200, body: r.body }, r.url, r.status, r.bytes, "ok");
  } catch (e) {
    if (e instanceof Refusal) {
      const allowed = checkJobFetchUrl(target, policy).ok;
      return finish({ status: e.status, body: { error: e.message } }, allowed ? target : hostOnly(target), null, 0, e.outcome);
    }
    deps.log?.(`fetch failed: ${(e as Error).message}`);
    return finish({ status: 502, body: { error: "the page couldn't be read" } }, hostOnly(target), null, 0, "upstream error");
  } finally {
    inFlight--;
    reserved -= need;
    const m = (active.get(begun.jobId) ?? 1) - 1;
    if (m <= 0) active.delete(begun.jobId); else active.set(begun.jobId, m);
  }
}

async function fetchFollowing(target: string, p: JobFetchPolicy, raw: boolean, deps: ProxyDeps) {
  const L = p.limits;
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Refusal(504, "the page took too long", "timeout")), L.timeoutMs);
  const deadline = <T>(work: Promise<T>): Promise<T> => new Promise<T>((res, rej) => {
    if (ctl.signal.aborted) return rej(ctl.signal.reason);
    const on = () => rej(ctl.signal.reason);
    ctl.signal.addEventListener("abort", on, { once: true });
    work.then((v) => { ctl.signal.removeEventListener("abort", on); res(v); }, (e) => { ctl.signal.removeEventListener("abort", on); rej(ctl.signal.aborted ? ctl.signal.reason : e); });
  });
  let up: Upstream | null = null;
  try {
    let cur = target;
    for (let hop = 0; ; hop++) {
      const d = checkJobFetchUrl(cur, p);
      if (!d.ok) throw new Refusal(403, hop ? `a redirect went somewhere not allowed: ${d.reason}` : d.reason, d.reason);
      const u = new URL(cur);
      const host = u.hostname.toLowerCase().replace(/\.$/, "");
      const addrs = await deadline(deps.resolve(host)).catch((e) => { if (e instanceof Refusal) throw e; throw new Refusal(502, `${host} couldn't be found`, "dns"); });
      if (!addrs.length) throw new Refusal(502, `${host} couldn't be found`, "dns");
      // Every address must be public: a name that also points inside is refused whole.
      if (addrs.some((a) => isForbiddenAddress(a.address))) throw new Refusal(403, `${host} points to an internal address`, "internal address");
      const a = addrs[0]!;
      up = await deadline(deps.open({
        protocol: u.protocol as "http:" | "https:", host, ip: a.address, family: a.family,
        port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80, path: `${u.pathname}${u.search}`,
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5", "accept-encoding": "gzip, deflate, br" },
        signal: ctl.signal,
      }));
      const loc = header(up.headers, "location");
      if (REDIRECT.has(up.status) && loc) {
        up.destroy();
        up = null;
        if (hop + 1 > L.maxRedirects) throw new Refusal(508, "too many redirects", "redirects");
        try { cur = new URL(loc, cur).href; } catch { throw new Refusal(502, "a redirect gave no usable address", "bad redirect"); }
        continue;
      }
      break;
    }
    const res = up!;
    const ctHeader = header(res.headers, "content-type");
    const type = allowedContentType(ctHeader, L);
    const ok = res.status >= 200 && res.status < 300;
    const meta = { url: target, finalUrl: cur, status: res.status, contentType: type ?? (ctHeader?.split(";")[0]?.trim() || null) };
    if (!type) {
      res.destroy();
      if (ok) throw new Refusal(415, `this kind of content (${meta.contentType ?? "unknown"}) isn't read; web pages, text and JSON are`, "content type");
      return { url: target, status: res.status, bytes: 0, body: { ...meta, text: "", truncated: false } };
    }
    const declared = Number(header(res.headers, "content-length") ?? "NaN");
    if (Number.isFinite(declared) && declared > L.maxBytes) { res.destroy(); throw new Refusal(413, `the page is larger than ${L.maxBytes} bytes`, "too large"); }
    const { bytes, wire } = await readLimited(res, header(res.headers, "content-encoding"), L.maxBytes, L.idleMs, ctl.signal);
    const decoded = decodeBody(bytes, ctHeader);
    if (ctl.signal.aborted || Date.now() - started > L.timeoutMs) throw new Refusal(504, "the page took too long", "timeout");
    // Linear in the page, and the page is bounded (C6 audit round 1); no timer fires while it runs, so it stops itself
    // at the deadline and the text so far comes back, marked cut.
    const html = !raw && (type === "text/html" || type === "application/xhtml+xml")
      ? readHtml(decoded, performance.now() + Math.max(0, L.timeoutMs - (Date.now() - started)), L.maxTextBytes)
      : { text: decoded, cut: false };
    const cut = cutText(html.text, L.maxTextBytes);
    return { url: target, status: res.status, bytes: wire, body: { ...meta, text: cut.text, truncated: cut.truncated || html.cut } };
  } catch (e) {
    up?.destroy();
    if (ctl.signal.aborted && !(e instanceof Refusal && e.status !== 504)) throw ctl.signal.reason;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function header(h: Upstream["headers"], name: string): string | null {
  const v = h[name];
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

/** The body, at most `max` bytes on the wire and after decompression, with no silence longer than `idleMs`. */
async function readLimited(res: Upstream, encoding: string | null, max: number, idleMs: number, signal: AbortSignal): Promise<{ bytes: Uint8Array; wire: number }> {
  let wire = 0;
  const it = res.body[Symbol.asyncIterator]();
  const nextPiece = () => new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
    const t = setTimeout(() => reject(new Refusal(504, "the page stopped sending", "idle")), idleMs);
    const on = () => { clearTimeout(t); reject(signal.reason); };
    if (signal.aborted) return on();
    signal.addEventListener("abort", on, { once: true });
    it.next().then((r) => { clearTimeout(t); signal.removeEventListener("abort", on); resolve(r); }, (e) => { clearTimeout(t); signal.removeEventListener("abort", on); reject(e); });
  });
  async function* counted() {
    for (;;) {
      const r = await nextPiece();
      if (r.done) return;
      wire += r.value.length;
      if (wire > max) throw new Refusal(413, `the page is larger than ${max} bytes`, "too large");
      yield r.value;
    }
  }
  const enc = (encoding ?? "identity").trim().toLowerCase();
  const decoder = enc === "gzip" || enc === "x-gzip" ? createGunzip() : enc === "deflate" ? createInflate() : enc === "br" ? createBrotliDecompress() : enc === "identity" || enc === "" ? null : undefined;
  if (decoder === undefined) throw new Refusal(415, `the page's encoding (${enc}) isn't read`, "encoding");
  const chunks: Uint8Array[] = [];
  let out = 0;
  // A failure on the wire side (too large, silence, the deadline) destroys the decoder with it, so the loop throws it.
  if (decoder) pipeline(Readable.from(counted()), decoder, () => {});
  const src: AsyncIterable<Uint8Array> = decoder ?? counted();
  try {
    for await (const c of src) {
      out += c.length;
      if (out > max) throw new Refusal(413, `the page is larger than ${max} bytes`, "too large");
      chunks.push(c);
    }
  } catch (e) {
    decoder?.destroy();
    throw e;
  }
  const all = new Uint8Array(out);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return { bytes: all, wire };
}
