/**
 * Where a save's time goes in the committer (save speed, 2026-12-08): per row, the installation token, each GitHub
 * call, the database statements in all and the version record, in milliseconds. Logged as one `[slow]` line only for a
 * row that took longer than SLOW_ROW_MS, so a quiet log stays quiet. Never a file's name or text: GitHub calls are
 * named by their kind of request (`GET contents`, `POST git/trees`), commit ids folded to `:sha`.
 */
import type { FetchLike } from "@alembic/github-bridge";
import type { SqlClient } from "@alembic/package-ops";

/** A row that took longer than this is logged with its phases. */
export const SLOW_ROW_MS = 2_000;

/** A GitHub request's kind: method and route, without the repository, a file's path, ids or the query. */
export function githubRoute(method: string, url: string): string {
  let p = url.replace(/^https:\/\/api\.github\.com/, "").replace(/\?.*$/, "");
  p = p.replace(/^\/repos\/[^/]+\/[^/]+/, "");
  p = p.replace(/^\/contents\/.*$/, "/contents").replace(/^\/git\/(ref|refs)\/.*$/, "/git/$1");
  p = p.replace(/^\/app\/installations\/\d+\//, "/app/installations/:id/");
  p = p.replace(/\b[0-9a-f]{40}\b/g, ":sha").replace(/^\/(tarball|zipball)\/.*$/, "/$1");
  return `${method} ${p.replace(/^\//, "") || "/"}`;
}

export class PhaseClock {
  private from: number;
  private calls: Array<[string, number]> = [];
  private dbMs = 0;
  private dbN = 0;
  private tokenMs = 0;
  private recordMs = 0;
  constructor(private readonly now: () => number = () => Date.now(), private readonly limitMs = SLOW_ROW_MS) {
    this.from = now();
  }
  github(route: string, ms: number) { this.calls.push([route, ms]); }
  db(ms: number) { this.dbMs += ms; this.dbN++; }
  token(ms: number) { this.tokenMs += ms; }
  record(ms: number) { this.recordMs += ms; }

  /** Time a promise into one of the phases. */
  async time<T>(phase: "token" | "record", run: () => Promise<T>): Promise<T> {
    const t = this.now();
    try { return await run(); } finally { this[phase](this.now() - t); }
  }

  /**
   * The row's line when it was slow, else null; either way the clock starts again for the next row (rows applied
   * together: the first carries the shared reads and the build, the rest their own recording).
   */
  take(what: string): string | null {
    const total = this.now() - this.from;
    const calls = this.calls;
    const line = total > this.limitMs
      ? `[slow] ${what} ${total} ms: token ${this.tokenMs} ms, github ${calls.length} calls ${calls.reduce((n, [, ms]) => n + ms, 0)} ms`
        + (calls.length ? ` (${calls.map(([r, ms]) => `${r} ${ms}`).join(", ")})` : "")
        + `, db ${this.dbN} statements ${this.dbMs} ms, record version ${this.recordMs} ms`
      : null;
    this.from = this.now();
    this.calls = [];
    this.dbMs = this.dbN = this.tokenMs = this.recordMs = 0;
    return line;
  }
}

/** The fetch GitHub's client uses, timing each call into `clock`. */
export function timedFetch(fetchImpl: FetchLike, clock: PhaseClock, now: () => number = () => Date.now()): FetchLike {
  return async (url, init) => {
    const t = now();
    try { return await fetchImpl(url, init); } finally { clock.github(githubRoute(init?.method ?? "GET", url), now() - t); }
  };
}

/** The database client, timing each statement into `clock`. */
export function timedSql(sql: SqlClient, clock: PhaseClock, now: () => number = () => Date.now()): SqlClient {
  return {
    async query<T>(text: string, params?: unknown[]) {
      const t = now();
      try { return await sql.query<T>(text, params); } finally { clock.db(now() - t); }
    },
  } as SqlClient;
}
