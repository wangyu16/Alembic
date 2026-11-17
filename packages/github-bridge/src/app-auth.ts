import { createSign } from "node:crypto";
import {
  defaultFetch,
  GitHubError,
  isRateLimitResponse,
  sendWithRetry,
  type FetchLike,
  type RetryPolicy,
} from "./http";

function base64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

/**
 * Mint a GitHub App JWT (RS256) using Node's built-in crypto — no external
 * JWT dependency. Valid 10 minutes; `iat` is backdated 60s for clock skew.
 */
export function mintAppJwt(
  appId: string,
  privateKeyPem: string,
  nowMs: number = Date.now(),
): string {
  const iat = Math.floor(nowMs / 1000) - 60;
  const exp = iat + 600;
  const header = base64url(Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = base64url(Buffer.from(JSON.stringify({ iat, exp, iss: appId })));
  const signingInput = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(privateKeyPem);
  return `${signingInput}.${base64url(signature)}`;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

/** Exchange an App JWT for a short-lived (1h) installation access token. */
export async function getInstallationToken(opts: {
  appId: string;
  privateKey: string;
  installationId: string | number;
  /**
   * Limit the token to these repositories (names, without owner) — workspace
   * v3 permissions §4.4: a course's token reaches only that course's repos.
   * Omitted only for repository creation.
   */
  repositories?: readonly string[];
  fetchImpl?: FetchLike;
  nowMs?: number;
  retry?: Partial<RetryPolicy>;
}): Promise<InstallationToken> {
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  // Minting a token twice is harmless, so 5xx and network errors are retried.
  const res = await sendWithRetry(
    f,
    `https://api.github.com/app/installations/${opts.installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.repositories ? { "Content-Type": "application/json" } : {}),
      },
      ...(opts.repositories ? { body: JSON.stringify({ repositories: [...opts.repositories] }) } : {}),
    },
    { replayable: true, policy: opts.retry },
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new GitHubError(
      "Could not obtain an installation token",
      res.status,
      body || undefined,
      { rateLimited: isRateLimitResponse(res, body) },
    );
  }
  const data = (await res.json()) as { token: string; expires_at: string };
  return { token: data.token, expiresAt: data.expires_at };
}

export interface InstallationAccount {
  /** The account (user or org) the App is installed on — repos are created here. */
  login: string;
  /** "User" or "Organization". */
  type: string;
  /** GitHub's numeric account id (immutable, unlike the login). */
  id: number | null;
}

/**
 * Look up the account a given installation belongs to, authenticating as the
 * App (JWT). This is the authoritative owner for repo creation — it always
 * matches where the App was actually installed, unlike the OAuth username,
 * which can differ (org installs) or be absent.
 */
export async function getInstallationAccount(opts: {
  appId: string;
  privateKey: string;
  installationId: string | number;
  fetchImpl?: FetchLike;
  nowMs?: number;
}): Promise<InstallationAccount> {
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  const res = await f(
    `https://api.github.com/app/installations/${opts.installationId}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    },
  );
  if (!res.ok) {
    throw new GitHubError(
      "Could not look up the installation account",
      res.status,
      await res.text().catch(() => undefined),
    );
  }
  const data = (await res.json()) as {
    account: { login: string; type: string; id?: number } | null;
  };
  if (!data.account?.login) {
    throw new GitHubError("Installation has no account login", res.status);
  }
  return { login: data.account.login, type: data.account.type, id: typeof data.account.id === "number" ? data.account.id : null };
}

/**
 * The login GitHub shows for the App's own pushes (`<slug>[bot]`), asked as the App (JWT). A push by this login can
 * only come from Alembic itself (its installation tokens), so Door C never reports it as an outside change.
 */
export async function getAppBotLogin(opts: { appId: string; privateKey: string; fetchImpl?: FetchLike; nowMs?: number }): Promise<string> {
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  const res = await f("https://api.github.com/app", {
    method: "GET",
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!res.ok) throw new GitHubError("Could not look up the App", res.status, await res.text().catch(() => undefined));
  const data = (await res.json()) as { slug?: string };
  if (!data.slug) throw new GitHubError("The App has no slug", res.status);
  return `${data.slug}[bot]`;
}

/**
 * Where a client gets its bearer token. A static string never changes; an
 * installation source mints, caches and REFRESHES the App's installation
 * token, which GitHub expires after one hour.
 */
export interface TokenSource {
  /** A token that is valid now (refreshed ahead of expiry). */
  token(): Promise<string>;
  /** Force a fresh token after GitHub answered 401. Returns null when this
   *  source cannot refresh (a static token), so the caller does not retry. */
  refresh(): Promise<string | null>;
}

export function staticTokenSource(token: string): TokenSource {
  return { token: async () => token, refresh: async () => null };
}

/**
 * An installation-token source: mints on first use, reuses the token until it
 * is within `refreshBeforeMs` (default 5 min) of its expiry, then mints a new
 * one — so a long publish never runs into the one-hour expiry. `refresh()`
 * mints unconditionally (GitHub said 401: revoked, rotated or expired early).
 * Concurrent callers share one in-flight mint.
 */
export function installationTokenSource(opts: {
  appId: string;
  privateKey: string;
  installationId: string | number;
  repositories?: readonly string[];
  fetchImpl?: FetchLike;
  now?: () => number;
  refreshBeforeMs?: number;
  retry?: Partial<RetryPolicy>;
}): TokenSource {
  const now = opts.now ?? Date.now;
  const margin = opts.refreshBeforeMs ?? 5 * 60_000;
  let current: { token: string; expiresAtMs: number } | null = null;
  let inflight: Promise<string> | null = null;

  const mint = (): Promise<string> => {
    inflight ??= getInstallationToken({
      appId: opts.appId,
      privateKey: opts.privateKey,
      installationId: opts.installationId,
      ...(opts.repositories ? { repositories: opts.repositories } : {}),
      fetchImpl: opts.fetchImpl,
      nowMs: now(),
      retry: opts.retry,
    })
      .then((t) => {
        const parsed = Date.parse(t.expiresAt);
        // An unparseable expiry: assume GitHub's documented one hour.
        current = {
          token: t.token,
          expiresAtMs: Number.isFinite(parsed) ? parsed : now() + 60 * 60_000,
        };
        return t.token;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  return {
    async token() {
      if (current && current.expiresAtMs - now() > margin) return current.token;
      return mint();
    },
    async refresh() {
      current = null;
      return mint();
    },
  };
}

/**
 * GitHub's numeric id for a user name (public data; GET /users/{login}).
 * Invitations are matched on this id, never on the login, which can change
 * and be taken by someone else. Returns null for no such user, or an
 * organization.
 */
export async function lookupGithubUser(
  login: string,
  fetchImpl: FetchLike = defaultFetch,
): Promise<{ id: string; login: string } | null> {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login)) return null;
  const res = await fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
    method: "GET",
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new GitHubError("Could not look up the GitHub user", res.status, await res.text().catch(() => undefined));
  const data = (await res.json()) as { id?: unknown; login?: unknown; type?: unknown };
  if (typeof data.id !== "number" || typeof data.login !== "string" || data.type !== "User") return null;
  return { id: String(data.id), login: data.login };
}

/**
 * The App's installation on a user account, asked as the App (JWT), or null if
 * the App isn't installed there (GET /users/{login}/installation). Used to
 * connect an account where the App is already installed, which GitHub does
 * not redirect back for.
 */
export async function findUserInstallation(opts: {
  appId: string;
  privateKey: string;
  login: string;
  fetchImpl?: FetchLike;
  nowMs?: number;
}): Promise<{ id: number; account: { login: string; type: string; id: number | null } } | null> {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(opts.login)) return null;
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  const res = await f(`https://api.github.com/users/${encodeURIComponent(opts.login)}/installation`, {
    method: "GET",
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new GitHubError("Could not look up the installation", res.status, await res.text().catch(() => undefined));
  const d = (await res.json()) as { id?: unknown; account?: { login?: unknown; type?: unknown; id?: unknown } };
  if (typeof d.id !== "number" || typeof d.account?.login !== "string") return null;
  return { id: d.id, account: { login: d.account.login, type: String(d.account.type ?? ""), id: typeof d.account.id === "number" ? d.account.id : null } };
}

/** An installation of the App as GitHub describes it to the App. */
export interface AppInstallation {
  id: number;
  account: { login: string; type: string; id: number | null };
  /** Paused on GitHub (by the account or by GitHub): no token can be had until it is resumed. */
  suspended: boolean;
}

function asInstallation(d: unknown): AppInstallation | null {
  const x = d as { id?: unknown; suspended_at?: unknown; account?: { login?: unknown; type?: unknown; id?: unknown } | null } | null;
  if (!x || typeof x.id !== "number" || typeof x.account?.login !== "string") return null;
  return {
    id: x.id,
    account: { login: x.account.login, type: String(x.account.type ?? ""), id: typeof x.account.id === "number" ? x.account.id : null },
    suspended: x.suspended_at !== null && x.suspended_at !== undefined,
  };
}

const appHeaders = (jwt: string) => ({ Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" });

/**
 * The App's installation on ONE person's own GitHub account (type User), found by the account's immutable numeric id,
 * asked as the App: a teacher who installed the App directly on GitHub (never through Alembic's install round-trip)
 * is found here. Each candidate login is tried first (GET /users/{login}/installation, cheap); an installation found
 * under a login is accepted only when its account id is `accountId` (a login can be stale, renamed or taken by someone
 * else: never trusted alone). When no login gives it, the App's installations are listed (bounded by `maxPages` of
 * 100) and matched by account id. `refused` counts installations found under a candidate login that belong to another
 * account or an organization (never returned). Suspended installations are returned, marked.
 */
export async function findInstallationForAccount(opts: {
  appId: string;
  privateKey: string;
  accountId: number;
  logins: readonly string[];
  maxPages?: number;
  fetchImpl?: FetchLike;
  nowMs?: number;
}): Promise<{ installation: AppInstallation | null; refused: number }> {
  if (!Number.isSafeInteger(opts.accountId) || opts.accountId <= 0) return { installation: null, refused: 0 };
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  const own = (i: AppInstallation | null) => i !== null && i.account.type === "User" && i.account.id === opts.accountId;
  let refused = 0;
  const seen = new Set<string>();
  for (const login of opts.logins) {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login) || seen.has(login.toLowerCase())) continue;
    seen.add(login.toLowerCase());
    const res = await f(`https://api.github.com/users/${encodeURIComponent(login)}/installation`, { method: "GET", headers: appHeaders(jwt) });
    if (res.status === 404) continue;
    if (!res.ok) throw new GitHubError("Could not look up the installation", res.status, await res.text().catch(() => undefined));
    const i = asInstallation(await res.json());
    if (own(i)) return { installation: i, refused };
    if (i) refused++;
  }
  for (let page = 1; page <= (opts.maxPages ?? 10); page++) {
    const res = await f(`https://api.github.com/app/installations?per_page=100&page=${page}`, { method: "GET", headers: appHeaders(jwt) });
    if (!res.ok) throw new GitHubError("Could not list the installations", res.status, await res.text().catch(() => undefined));
    const list = (await res.json()) as unknown;
    if (!Array.isArray(list)) break;
    for (const d of list) {
      const i = asInstallation(d);
      if (own(i)) return { installation: i, refused };
    }
    if (list.length < 100) break;
  }
  return { installation: null, refused };
}

/**
 * Whether a recorded installation can still be used, asked as the App (GET /app/installations/{id}): "gone" when
 * GitHub no longer has it (the App was uninstalled), "suspended" when it is paused. Other failures throw (a GitHub
 * hiccup must never be read as an uninstall).
 */
export async function installationState(opts: {
  appId: string;
  privateKey: string;
  installationId: number;
  fetchImpl?: FetchLike;
  nowMs?: number;
}): Promise<"active" | "suspended" | "gone"> {
  const jwt = mintAppJwt(opts.appId, opts.privateKey, opts.nowMs);
  const f = opts.fetchImpl ?? defaultFetch;
  const res = await f(`https://api.github.com/app/installations/${encodeURIComponent(String(opts.installationId))}`, { method: "GET", headers: appHeaders(jwt) });
  if (res.status === 404) return "gone";
  if (!res.ok) throw new GitHubError("Could not look up the installation", res.status, await res.text().catch(() => undefined));
  const i = asInstallation(await res.json());
  if (!i) throw new GitHubError("Could not read the installation", res.status);
  return i.suspended ? "suspended" : "active";
}
