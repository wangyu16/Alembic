/**
 * Write queue retention (migration 0104; queue-and-jobs-v3 §10). A finished row's payload (the texts it carried) is
 * replaced by a small stub once nobody needs it whole: `write_queue_compact` in SQL does the work, the worker's
 * `queue-compact` schedule calls it. This module holds the numbers both sides use and the one test readers apply.
 *
 * A stub keeps what readers of finished rows still use: small top-level values (Door C's `line`, `over`, `snapshot`,
 * the summary), a course operation's `op` (or its name and slug), and for a person's save each file's path and the
 * sha256 of the text sent. It is marked `compacted: { v: 1, at, bytes, whole, files }`.
 */

export interface RetentionOptions {
  doneDays: number;
  endedDays: number;
  /** null: failed rows are kept whole. */
  failedDays: number | null;
  batch: number;
  maxCalls: number;
  everyMs: number;
}

/** Days a finished row keeps its whole payload (done rows, and rows that ended without landing), and the run's bounds. */
export const QUEUE_RETENTION: Readonly<RetentionOptions> = {
  /** Done: the open editor reads its own landed text within seconds; 3 days leaves room for looking into a problem. */
  doneDays: 3,
  /** Refused, bounced: kept two weeks for looking into why a change didn't go in. */
  endedDays: 14,
  /**
   * Failed (the committer gave up; the operator is alerted about each): kept whole, since queue-and-jobs-v3 §2.4/§2.6
   * offer their text back to its author (not built yet). They are rare; the owner may set a number of days later.
   */
  failedDays: null,
  /** Rows per call (each call is one short transaction; a done change set averaged ~2.3 MB on testing). */
  batch: 25,
  /** Calls per run at most (a backlog clears over a few runs; the steady state is one call). */
  maxCalls: 4,
  /** How often the worker runs it. */
  everyMs: 10 * 60_000,
};

export interface CompactedMark {
  v: 1;
  at: string;
  /** The whole payload's size in bytes (as JSON text) before it was replaced. */
  bytes: number;
  /** True when the payload was small and kept whole (only marked). */
  whole: boolean;
  /** How many files the row carried. */
  files: number;
}

/** The mark of a compacted payload, or null for a whole one. Never throws. */
export function compactedMark(payload: unknown): CompactedMark | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const c = (payload as { compacted?: unknown }).compacted;
  return c && typeof c === "object" && !Array.isArray(c) ? (c as CompactedMark) : null;
}

/** Was this payload replaced by a stub (its texts are gone)? A row kept whole and only marked is not. */
export function isCompactedStub(payload: unknown): boolean {
  const m = compactedMark(payload);
  return m !== null && m.whole !== true;
}

/** The reason a compacted row would be refused if anything ever handed it to the committer (it can't: 0104's CHECK). */
export const COMPACTED_REFUSAL = "this change ended long ago and is no longer kept whole";

export interface CompactRun {
  calls: number;
  rows: number;
  bytesBefore: number;
  bytesAfter: number;
  /** Rows were still due when the run stopped at its call limit. */
  more: boolean;
}

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);

/**
 * One retention run: `write_queue_compact` up to `maxCalls` times, while the last call said more rows were due and it
 * cleared some. Bounded round trips. A failing call (e.g. a timeout on very large rows) is tried again with half the
 * rows, within the same call budget; a call of one row that fails ends the run with its error (the next run starts
 * again).
 */
export async function compactQueue(rpc: Rpc, opts: Partial<RetentionOptions> = {}): Promise<CompactRun> {
  const o = { ...QUEUE_RETENTION, ...opts };
  const run: CompactRun = { calls: 0, rows: 0, bytesBefore: 0, bytesAfter: 0, more: false };
  let limit = Math.max(1, Math.floor(o.batch));
  while (run.calls < o.maxCalls) {
    run.calls++;
    let raw: unknown;
    try {
      raw = await rpc("write_queue_compact", { p_limit: limit, p_done_days: o.doneDays, p_ended_days: o.endedDays, p_failed_days: o.failedDays });
    } catch (e) {
      if (limit <= 1 || run.calls >= o.maxCalls) throw e;
      limit = Math.max(1, Math.floor(limit / 2));
      continue;
    }
    const out = (typeof raw === "string" ? JSON.parse(raw) : raw) as { rows?: unknown; bytes_before?: unknown; bytes_after?: unknown; more?: unknown } | null;
    const rows = num(out?.rows);
    run.rows += rows;
    run.bytesBefore += num(out?.bytes_before);
    run.bytesAfter += num(out?.bytes_after);
    run.more = out?.more === true;
    if (!run.more || rows === 0) break;
  }
  return run;
}

/** The log line of a run that cleared something (null when it cleared nothing). */
export function compactLogLine(r: CompactRun): string | null {
  if (r.rows === 0) return null;
  const mb = (b: number) => (b / 1_048_576).toFixed(1);
  return `queue-compact: ${r.rows} finished row(s) cleared, ${mb(r.bytesBefore)} MB -> ${mb(r.bytesAfter)} MB in ${r.calls} call(s)${r.more ? "; more due" : ""}`;
}
