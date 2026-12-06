/**
 * The fetch proxy's policy (workspace v3, module C6; agent-runtime §2): what
 * the agent (and try mode) may fetch from the web. Pure — the proxy resolves
 * DNS itself and asks this module about the URL and every resolved address,
 * again on every redirect.
 */

export interface FetchPolicy {
  /** Host suffixes the agent may reach (e.g. "wikipedia.org", "doi.org"). */
  allow: readonly string[];
  /** Alembic's own hosts: never reachable through the proxy. */
  deny: readonly string[];
  maxQueryBytes?: number;
}

export type FetchDecision = { ok: true } | { ok: false; reason: string };

/**
 * Prefixes of secrets that must never leave in a URL (JWTs, instabox placeholders and keys, GitHub and API tokens,
 * Alembic's own fetch and gateway keys). Checked on the address as given and after up to `DECODE_ROUNDS` rounds of
 * percent-decoding (so `%2565yJ…`, a double-encoded JWT, is caught too).
 */
const SECRET_MARKERS = [/eyJ[A-Za-z0-9_-]{10,}/, /ibsec_[a-f0-9]{8,}/i, /ibk_[A-Za-z0-9]{8,}/, /gh[pousr]_[A-Za-z0-9]{20,}/, /sk-[A-Za-z0-9]{20,}/, /a[fg]k_[A-Za-z0-9_-]{16,}/];
const DECODE_ROUNDS = 5;

/**
 * Every form of an address an encoder could hide something in: the address itself and each round of percent-decoding
 * (byte by byte, never failing on a malformed escape), up to `rounds` rounds or until nothing changes.
 */
export function decodedForms(s: string, rounds = DECODE_ROUNDS): string[] {
  const out = [s];
  let cur = s;
  for (let i = 0; i < rounds; i++) {
    const next = cur.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    if (next === cur) break;
    out.push(next);
    cur = next;
  }
  return out;
}

/** Any stretch of this many characters of a credential, in any case, counts as carrying it. */
const CREDENTIAL_WINDOW = 12;

/**
 * Does the address carry one of the sandbox's own credentials (its key, the job's secret), as given or after rounds
 * of percent-decoding, in any case, whole or any `CREDENTIAL_WINDOW`-character stretch of it? (C6 audit round 1: the marker list
 * can't know these values; the web route, which has them, asks.)
 */
export function carriesCredential(url: string, credentials: readonly string[]): boolean {
  const forms = decodedForms(url).map((f) => f.toLowerCase());
  for (const c of credentials) {
    const v = c.toLowerCase();
    if (v.length < CREDENTIAL_WINDOW) continue;
    for (let k = 0; k + CREDENTIAL_WINDOW <= v.length; k++) {
      const piece = v.slice(k, k + CREDENTIAL_WINDOW);
      if (forms.some((f) => f.includes(piece))) return true;
    }
  }
  return false;
}

const hostMatches = (host: string, suffix: string) => host === suffix || host.endsWith(`.${suffix}`);

export function checkFetchUrl(raw: string, policy: FetchPolicy): FetchDecision {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "only http(s)" };
  if (u.username || u.password) return { ok: false, reason: "credentials in URL" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host.endsWith(".internal") || host === "localhost" || host.endsWith(".local")) return { ok: false, reason: "internal host" };
  if (isIpLiteral(host)) return { ok: false, reason: "IP addresses are not allowed; use a host name" };
  if (policy.deny.some((d) => hostMatches(host, d.toLowerCase()))) return { ok: false, reason: "Alembic's own hosts are not reachable" };
  if (!policy.allow.some((a) => hostMatches(host, a.toLowerCase()))) return { ok: false, reason: `host ${host} is not on the allowlist` };
  if (new TextEncoder().encode(u.search).length > (policy.maxQueryBytes ?? 512)) return { ok: false, reason: "query too long" };
  const forms = decodedForms(u.href);
  if (SECRET_MARKERS.some((re) => forms.some((f) => re.test(f)))) return { ok: false, reason: "looks like it carries a secret" };
  return { ok: true };
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.includes(":") || /^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host);
}

/** An IPv4 address in dotted-decimal form (as a resolver answers) as its four bytes, or null. */
function v4Bytes(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const b = m.slice(1, 5).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** An IPv6 address (any textual form: `::`, a dotted IPv4 tail, a zone) as its sixteen bytes, or null. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!/^[0-9a-f:.]+$/.test(s) || s.length > 45) return null;
  const tail: number[] = [];
  const dot = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dot) {
    const v4 = v4Bytes(dot[1]!);
    if (!v4) return null;
    tail.push(...v4);
    s = s.slice(0, dot.index + 1) + "0:0"; // two placeholder groups, replaced by the IPv4 bytes below
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (x: string) => (x === "" ? [] : x.split(":"));
  const head = groups(halves[0]!), rest = halves.length === 2 ? groups(halves[1]!) : [];
  if (head.concat(rest).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((g) => parseInt(g, 16));
  const bytes = all.flatMap((g) => [g >> 8, g & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

/** Forbidden IPv4 ranges (as bytes): this network, private, CGNAT, loopback, link-local and metadata, protocol and
 *  documentation ranges, 6to4 relay, benchmarking, multicast, reserved and broadcast. */
function v4Forbidden([a, b, c]: number[]): boolean {
  return (
    a === 0 || a === 10 || a === 127 || a! >= 224 ||
    (a === 100 && b! >= 64 && b! <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // 192.0.0.0/24 protocol, 192.0.2.0/24 documentation (and the rest of 192.0/16)
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) // documentation
  );
}

const zeros = (b: number[], from: number, to: number) => b.slice(from, to).every((x) => x === 0);

/**
 * Is a resolved address one the proxy must never connect to? (checked after DNS, on every hop.) Parsed to bytes and
 * judged by range, never by spelling; anything that doesn't parse is forbidden (fails closed). IPv6: unspecified,
 * loopback and the whole IPv4-compatible ::/96; IPv4-mapped ::ffff:0:0/96 and ::ffff:0:0:0/96 (SIIT); NAT64
 * 64:ff9b::/96 and 64:ff9b:1::/48; discard 100::/64; Teredo 2001::/32; documentation 2001:db8::/32; 6to4 2002::/16
 * when its embedded IPv4 address is forbidden; unique-local fc00::/7; link-local fe80::/10; site-local fec0::/10;
 * multicast ff00::/8.
 */
export function isForbiddenAddress(ip: string): boolean {
  const v4 = v4Bytes(ip);
  if (v4) return v4Forbidden(v4);
  const b = v6Bytes(ip);
  if (!b) return true;
  if (zeros(b, 0, 12)) return true; // ::, ::1, IPv4-compatible
  if (zeros(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return true; // IPv4-mapped
  if (zeros(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && zeros(b, 10, 12)) return true; // SIIT ::ffff:0:a.b.c.d
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && (zeros(b, 4, 12) || (b[4] === 0 && b[5] === 1))) return true; // NAT64
  if (b[0] === 0x01 && zeros(b, 1, 8)) return true; // discard 100::/64
  if (b[0] === 0x20 && b[1] === 0x01 && ((b[2] === 0 && b[3] === 0) || (b[2] === 0x0d && b[3] === 0xb8))) return true; // Teredo, documentation
  if (b[0] === 0x20 && b[1] === 0x02) return v4Forbidden(b.slice(2, 6)); // 6to4: the embedded IPv4 address
  if ((b[0]! & 0xfe) === 0xfc) return true; // unique local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true; // link-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true; // site-local (deprecated)
  return b[0] === 0xff; // multicast
}

// ── The job's fetch policy as data (C6 service, 2026-11-16) ────────────────────────────────────────────────────────
// Nothing about which hosts or how much is written into the proxy: the orchestrator assembles a job's policy from data
// (the operator's list, the course type, the course, the course's own link sources, and whatever a later task add-on
// passes for the job), stores it with the job's fetch key, and the proxy reads it back through `parseJobFetchPolicy`.

/** How much one job may fetch, and how. Every field has a default and a hard ceiling. */
export interface FetchLimits {
  /** Bytes read from the network per response (after decompression too). */
  maxBytes: number;
  /** Bytes of text handed back to the assistant (the rest is cut and marked). */
  maxTextBytes: number;
  /** The whole fetch, every redirect included. */
  timeoutMs: number;
  /** Longest silence between two pieces of a response. */
  idleMs: number;
  maxRedirects: number;
  /** Fetches per job and minute, refused ones included. */
  perMinute: number;
  /** Fetches per job, refused ones included. */
  perJob: number;
  /** Media types returned (as text); anything else is refused. */
  contentTypes: readonly string[];
}

export const FETCH_LIMITS: FetchLimits = {
  maxBytes: 5 * 1024 * 1024,
  maxTextBytes: 512 * 1024,
  timeoutMs: 20_000,
  idleMs: 8_000,
  maxRedirects: 5,
  perMinute: 20,
  perJob: 300,
  contentTypes: ["text/html", "application/xhtml+xml", "text/plain", "text/markdown", "text/csv", "application/json", "text/xml", "application/xml"],
};

const CEILING = { maxBytes: 20 * 1024 * 1024, maxTextBytes: 2 * 1024 * 1024, timeoutMs: 60_000, idleMs: 30_000, maxRedirects: 10, perMinute: 120, perJob: 5000 } as const;

/** A job's whole policy: the hosts (suffix rules, denials), the course's own pages and its limits. */
export interface JobFetchPolicy extends FetchPolicy {
  /**
   * The course's own link sources, each pinned to its page (`linkSourcePage`), never its whole host: `host/path`
   * (that path; below it only when the path ends with `/` and isn't the root; never with a query) or
   * `host/path?query` (exactly that address).
   */
  allowPages: readonly string[];
  limits: FetchLimits;
}

/** One row of the operator's list (`fetch_hosts`): a host suffix allowed or denied for everyone, a course type or a course. */
export interface FetchHostRule { host: string; rule: "allow" | "deny"; scope: string }

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
/** A host name as the policy keeps it (lowercase, no trailing dot), or null: never an IP address or a bare label. */
export function normalHost(h: string): string | null {
  const s = h.trim().toLowerCase().replace(/\.$/, "");
  return HOST_RE.test(s) && !isIpLiteral(s) ? s : null;
}

/** An encoded slash or backslash: a server may decode it into a path the prefix rule never saw. */
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;

/**
 * A link source's page as the policy keeps it (its title ends with the address, as the workspace stores links), or
 * null: `host/path` for an address without a query, `host/path?query` for one with (only that exact address). Never
 * credentials, another port, an IP address or an encoded slash. A host is never the unit: a shared host (a forms
 * service, a document host) would otherwise let a job send anything to any page of it (C6 audit round 1).
 */
export function linkSourcePage(title: string): string | null {
  const m = /(?:^|\s—\s)(https?:\/\/\S+)$/.exec(title);
  if (!m) return null;
  try {
    const u = new URL(m[1]!);
    const host = normalHost(u.hostname);
    if (!host || u.username || u.password || (u.port && u.port !== "80" && u.port !== "443") || ENCODED_SEPARATOR.test(u.pathname)) return null;
    const page = `${host}${u.pathname}${u.search}`;
    return page.length <= 1024 ? page : null;
  } catch {
    return null;
  }
}

/** Is this address one of the policy's pages? A path rule: no query, the path itself or (a folder, not the root) below it. */
export function pageAllows(page: string, raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const slash = page.indexOf("/");
  if (slash < 1 || page.slice(0, slash) !== host || ENCODED_SEPARATOR.test(u.pathname)) return false;
  const path = page.slice(slash);
  const sent = u.href.split("#")[0]!;
  if (path.includes("?")) return `${host}${u.pathname}${u.search}` === page;
  if (u.search !== "" || sent.includes("?")) return false;
  if (u.pathname === path) return true;
  return path !== "/" && path.endsWith("/") && u.pathname.startsWith(path);
}

/** A page as `linkSourcePage` writes it (so a stored policy can't widen one). */
const isPage = (pg: unknown): pg is string => typeof pg === "string" && linkSourcePage(`https://${pg}`) === pg;

/** The pages a policy carries, at most this many characters in all (the stored policy stays well under 64 KB). */
const PAGES_BYTES = 32_000;
const withinBytes = (xs: string[], max: number) => {
  let n = 0;
  return xs.filter((x) => (n += x.length + 3) <= max);
};

const uniq = (xs: Iterable<string | null>) => [...new Set([...xs].filter((x): x is string => !!x))].sort();

/**
 * Assemble a job's policy. Rules apply when their scope is `all`, `type:<the course type>` or `course:<the course>`.
 * Alembic's own host is always denied. Limits: the defaults, then the operator's overrides, each clamped to its ceiling.
 */
export function assembleFetchPolicy(i: {
  rules: readonly FetchHostRule[];
  siteTypeKey: string;
  packageId: string;
  /** Pages of the course's own link sources the asker may use with AI (`linkSourcePage`). */
  sourcePages?: readonly string[];
  /** Hosts a job definition adds (a later task add-on). */
  jobHosts?: readonly string[];
  /** Alembic's own address (e.g. https://alembic-test.orz.how). */
  alembicHost: string;
  limits?: Partial<FetchLimits>;
}): JobFetchPolicy {
  const applies = (s: string) => s === "all" || s === `type:${i.siteTypeKey}` || s === `course:${i.packageId}`;
  const rules = i.rules.filter((r) => applies(r.scope));
  let own: string | null = null;
  try { own = normalHost(new URL(i.alembicHost).hostname); } catch { /* no host: nothing to add */ }
  return {
    allow: uniq([...rules.filter((r) => r.rule === "allow").map((r) => normalHost(r.host)), ...(i.jobHosts ?? []).map(normalHost)]),
    allowPages: withinBytes(uniq((i.sourcePages ?? []).map((pg) => (isPage(pg) ? pg : null))), PAGES_BYTES),
    deny: uniq([...rules.filter((r) => r.rule === "deny").map((r) => normalHost(r.host)), own]),
    limits: clampLimits(i.limits ?? {}),
  };
}

function clampLimits(l: Partial<Record<keyof FetchLimits, unknown>>): FetchLimits {
  const n = (k: keyof typeof CEILING) => {
    const v = Number(l[k]);
    return Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), CEILING[k]) : FETCH_LIMITS[k];
  };
  const types = Array.isArray(l.contentTypes) ? l.contentTypes.filter((t): t is string => typeof t === "string" && /^[a-z]+\/[a-z0-9.+-]+$/.test(t)) : null;
  return {
    maxBytes: n("maxBytes"), maxTextBytes: n("maxTextBytes"), timeoutMs: n("timeoutMs"), idleMs: n("idleMs"),
    maxRedirects: Number(l.maxRedirects) === 0 ? 0 : n("maxRedirects"), perMinute: n("perMinute"), perJob: n("perJob"),
    contentTypes: types && types.length ? types.slice(0, 30) : FETCH_LIMITS.contentTypes,
  };
}

/** A stored policy read back (the proxy's side): anything malformed is null, so the proxy refuses (fails closed). */
export function parseJobFetchPolicy(raw: unknown): JobFetchPolicy | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const hosts = (v: unknown) => (Array.isArray(v) && v.every((h) => typeof h === "string" && normalHost(h) === h) ? (v as string[]) : null);
  const pages = o["allowPages"] ?? [];
  const allow = hosts(o["allow"]), deny = hosts(o["deny"]);
  const allowPages = Array.isArray(pages) && pages.every(isPage) ? (pages as string[]) : null;
  if (!allow || !allowPages || !deny || !o["limits"] || typeof o["limits"] !== "object") return null;
  return { allow, allowPages, deny, limits: clampLimits(o["limits"] as Partial<FetchLimits>) };
}

/** `checkFetchUrl` for a job's policy: a host suffix rule, or one of the course's own pages (`pageAllows`). */
export function checkJobFetchUrl(raw: string, p: JobFetchPolicy): FetchDecision {
  // Only the usual web ports (an allowed host's other services are not web pages).
  try { const port = new URL(raw).port; if (port && port !== "80" && port !== "443") return { ok: false, reason: "only the usual web ports (80, 443)" }; } catch { /* checkFetchUrl says why */ }
  const base = checkFetchUrl(raw, p);
  if (base.ok || !base.reason.endsWith("is not on the allowlist")) return base;
  let host: string;
  try { host = new URL(raw).hostname.toLowerCase().replace(/\.$/, ""); } catch { return base; }
  return p.allowPages.some((pg) => pageAllows(pg, raw)) ? checkFetchUrl(raw, { ...p, allow: [host] }) : base;
}

/** The media type of a Content-Type header if the policy returns it, else null. */
export function allowedContentType(header: string | null | undefined, p: Pick<FetchLimits, "contentTypes">): string | null {
  const t = (header ?? "").split(";")[0]!.trim().toLowerCase();
  return t && p.contentTypes.includes(t) ? t : null;
}
