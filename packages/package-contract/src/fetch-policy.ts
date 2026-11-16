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

/** Prefixes of secrets that must never leave in a URL (JWTs, instabox placeholders and keys, GitHub tokens). */
const SECRET_MARKERS = [/eyJ[A-Za-z0-9_-]{10,}/, /ibsec_[a-f0-9]{8,}/i, /ibk_[A-Za-z0-9]{8,}/, /gh[pousr]_[A-Za-z0-9]{20,}/, /sk-[A-Za-z0-9]{20,}/];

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
  const decoded = safeDecode(u.href);
  if (SECRET_MARKERS.some((re) => re.test(u.href) || re.test(decoded))) return { ok: false, reason: "looks like it carries a secret" };
  return { ok: true };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.includes(":") || /^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host);
}

/** Is a resolved address one the proxy must never connect to? (checked after DNS, on every hop) */
export function isForbiddenAddress(ip: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("::ffff:")) return isForbiddenAddress(v6.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6) || v6.startsWith("64:ff9b:") || v6.startsWith("2001:db8:");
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

/** A job's whole policy: the hosts (suffix rules, exact hosts, denials) and its limits. */
export interface JobFetchPolicy extends FetchPolicy {
  /** Exact hosts (a course's own link sources): the host itself, not its subdomains. */
  allowExact: readonly string[];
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

/** The host of a link source's address (its title ends with the address, as the workspace stores links), or null. */
export function linkSourceHost(title: string): string | null {
  const m = /(?:^|\s—\s)(https?:\/\/\S+)$/.exec(title);
  if (!m) return null;
  try {
    return normalHost(new URL(m[1]!).hostname);
  } catch {
    return null;
  }
}

const uniq = (xs: Iterable<string | null>) => [...new Set([...xs].filter((x): x is string => !!x))].sort();

/**
 * Assemble a job's policy. Rules apply when their scope is `all`, `type:<the course type>` or `course:<the course>`.
 * Alembic's own host is always denied. Limits: the defaults, then the operator's overrides, each clamped to its ceiling.
 */
export function assembleFetchPolicy(i: {
  rules: readonly FetchHostRule[];
  siteTypeKey: string;
  packageId: string;
  /** Hosts of the course's own link sources the asker may use with AI. */
  sourceHosts?: readonly string[];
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
    allowExact: uniq((i.sourceHosts ?? []).map(normalHost)),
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
  const allow = hosts(o["allow"]), allowExact = hosts(o["allowExact"] ?? []), deny = hosts(o["deny"]);
  if (!allow || !allowExact || !deny || !o["limits"] || typeof o["limits"] !== "object") return null;
  return { allow, allowExact, deny, limits: clampLimits(o["limits"] as Partial<FetchLimits>) };
}

/** `checkFetchUrl` for a job's policy: a suffix rule, or exactly one of the course's own source hosts. */
export function checkJobFetchUrl(raw: string, p: JobFetchPolicy): FetchDecision {
  // Only the usual web ports (an allowed host's other services are not web pages).
  try { const port = new URL(raw).port; if (port && port !== "80" && port !== "443") return { ok: false, reason: "only the usual web ports (80, 443)" }; } catch { /* checkFetchUrl says why */ }
  const base = checkFetchUrl(raw, p);
  if (base.ok || !base.reason.endsWith("is not on the allowlist")) return base;
  let host: string;
  try { host = new URL(raw).hostname.toLowerCase().replace(/\.$/, ""); } catch { return base; }
  return p.allowExact.includes(host) ? checkFetchUrl(raw, { ...p, allow: [host] }) : base;
}

/** The media type of a Content-Type header if the policy returns it, else null. */
export function allowedContentType(header: string | null | undefined, p: Pick<FetchLimits, "contentTypes">): string | null {
  const t = (header ?? "").split(";")[0]!.trim().toLowerCase();
  return t && p.contentTypes.includes(t) ? t : null;
}
