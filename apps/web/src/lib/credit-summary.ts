/**
 * The AI credit page's summary (workspace/credit): where a person's credit
 * came from and where it went, from their own ledger entries (migrations
 * 0039, 0043, 0045, 0091; docs/specs/v3/ledger-v3.md).
 *
 * The ledger's own rule (claim L.2, ledger-property.sql.test.ts): the
 * balance (unexpired lots − debt) equals
 *   grant + top-up + transfer-in + release + refund
 *   − hold − overrun − transfer-out − expiry − reversal.
 * Teachers don't think in holds and releases, so this regroups the same sum
 * per task: a finished task's hold − release + overrun is exactly what its
 * calls cost (its captures); a running task also has the unused part of what
 * it set aside (hold − captures). So
 *   available = given + bought + from allowances − to allowances
 *             − used + returned − set aside − expired − taken back.
 * `capture` (inside what the hold took) and `debt-paid` (moves nothing out
 * of the balance) are informational in the ledger; here captures are "used".
 *
 * Pure: no IO. Amounts arrive as numeric strings from Postgres.
 */

export interface CreditEntryRow {
  kind: string;
  amount: number | string;
  job_id: string | null;
}

export interface CreditSummary {
  /** Credit the Alembic team gave (grant entries). */
  given: number;
  /** Credit bought (top-up entries). */
  bought: number;
  /** Came back from a course allowance (transfer-in). */
  fromAllowances: number;
  /** Moved to a course allowance (transfer-out). */
  toAllowances: number;
  /** What tasks cost: their calls (captures), plus a course allowance's overrun handed to its owner. */
  used: number;
  /** Given back because a task failed (refund). */
  returned: number;
  /** Still set aside by tasks that are running (held and not yet used). */
  setAside: number;
  /** Given credit that passed its date or whose grant ended (expiry entries + lots past their date not yet recorded). */
  expired: number;
  /** Taken back because a payment was refunded or disputed (reversal). */
  takenBack: number;
}

const num = (v: number | string) => Number(v) || 0;

/**
 * Sum a person's ledger entries (all of them, or already grouped per kind and
 * task) into the summary. `pendingExpiry` is the remaining credit of lots past
 * their date that the hourly sweep hasn't recorded yet: the balance already
 * leaves them out, so they count as expired here too.
 */
export function summarizeCredit(entries: CreditEntryRow[], pendingExpiry = 0): CreditSummary {
  const s: CreditSummary = { given: 0, bought: 0, fromAllowances: 0, toAllowances: 0, used: 0, returned: 0, setAside: 0, expired: pendingExpiry, takenBack: 0 };
  const jobs = new Map<string, { held: number; captured: number; released: boolean }>();
  const job = (id: string) => {
    let j = jobs.get(id);
    if (!j) jobs.set(id, (j = { held: 0, captured: 0, released: false }));
    return j;
  };
  for (const e of entries) {
    const a = num(e.amount);
    switch (e.kind) {
      case "grant": s.given += a; break;
      case "top-up": s.bought += a; break;
      case "transfer-in": s.fromAllowances += a; break;
      case "transfer-out": s.toAllowances += a; break;
      case "refund": s.returned += a; break;
      case "expiry": s.expired += a; break;
      case "reversal": s.takenBack += a; break;
      case "capture":
        s.used += a;
        if (e.job_id) job(e.job_id).captured += a;
        break;
      case "overrun":
        // A task's overrun is part of its captures already; one without a task
        // is a course allowance's overrun handed to the owner at month end.
        if (!e.job_id) s.used += a;
        break;
      case "hold":
        if (e.job_id) job(e.job_id).held += a;
        break;
      case "release":
        if (e.job_id) job(e.job_id).released = true;
        break;
      default:
        break; // debt-paid: informational
    }
  }
  for (const j of jobs.values()) if (!j.released) s.setAside += Math.max(0, j.held - j.captured);
  return s;
}

/** What the summary says is available; matches the ledger's balance (lots − debt). */
export function summaryAvailable(s: CreditSummary): number {
  return s.given + s.bought + s.fromAllowances - s.toAllowances - s.used + s.returned - s.setAside - s.expired - s.takenBack;
}

/** Ledger kinds that add to or take from the balance (for signs in the activity list). */
const PLUS = new Set(["grant", "top-up", "transfer-in", "release", "refund"]);
const MINUS = new Set(["hold", "overrun", "transfer-out", "expiry", "reversal"]);
export const entrySign = (kind: string): "+" | "−" | "" => (PLUS.has(kind) ? "+" : MINUS.has(kind) ? "−" : "");

/** The one credit number format: two decimals, grouped. */
export function formatCredits(n: number): string {
  const v = Math.abs(n) < 0.005 ? 0 : n; // no "-0.00"
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** One line of the credit page's activity list: an assistant task (all its entries together), or one other entry. */
export type CreditActivity =
  | {
      type: "task";
      jobId: string;
      /** When it started (its first entry) and its latest entry, ISO. */
      startedAt: string;
      lastAt: string;
      /** Set aside when it started (holds). */
      setAside: number;
      /** What its calls cost (captures; an overrun is part of them). */
      used: number;
      /** What came back when it finished (release). */
      returned: number;
      /** Given back because it failed (refund). */
      refunded: number;
      /** No release yet: still holding what it set aside. */
      running: boolean;
      /** What it took from the balance in the end (or so far): set aside + overrun − returned − refunded. */
      net: number;
    }
  | { type: "entry"; kind: string; amount: number; at: string };

/**
 * The activity list, newest first (blind read 2): a task's hold, captures, overrun and release read as ONE row
 * ("Set aside 60.00 · used 17.73 · 42.27 returned"), so a return larger than the use makes sense; every other entry
 * (given, bought, expired, …) is a row of its own. Pure.
 */
export function creditActivity(entries: Array<CreditEntryRow & { created_at: string }>): CreditActivity[] {
  const tasks = new Map<string, Extract<CreditActivity, { type: "task" }> & { overrun: number }>();
  const out: Array<CreditActivity & { sortAt: string }> = [];
  for (const e of entries) {
    const a = num(e.amount);
    if (!e.job_id) {
      out.push({ type: "entry", kind: e.kind, amount: a, at: e.created_at, sortAt: e.created_at });
      continue;
    }
    let t = tasks.get(e.job_id);
    if (!t) {
      t = { type: "task", jobId: e.job_id, startedAt: e.created_at, lastAt: e.created_at, setAside: 0, used: 0, returned: 0, refunded: 0, running: true, net: 0, overrun: 0 };
      tasks.set(e.job_id, t);
    }
    if (e.created_at < t.startedAt) t.startedAt = e.created_at;
    if (e.created_at > t.lastAt) t.lastAt = e.created_at;
    switch (e.kind) {
      case "hold": t.setAside += a; break;
      case "capture": t.used += a; break;
      case "overrun": t.overrun += a; break;
      case "release": t.returned += a; t.running = false; break;
      case "refund": t.refunded += a; break;
      default: break;
    }
  }
  for (const t of tasks.values()) {
    const { overrun, ...row } = t;
    row.net = Math.max(0, row.setAside + overrun - row.returned - row.refunded);
    out.push({ ...row, sortAt: row.lastAt });
  }
  out.sort((a, b) => b.sortAt.localeCompare(a.sortAt));
  return out.map(({ sortAt: _s, ...r }) => r as CreditActivity);
}

/**
 * A task that has finished but whose unused credit hasn't come back yet (G9 critic 4: three minutes after the job ended
 * the page still said "still running, 34.40 set aside"). The hold is released a fixed time after the job ends
 * (`SETTLE_AFTER_MINUTES`, the gateway's longest call), so the wait is said in minutes. Pure.
 */
export function finishedLine(endedAt: string, now: Date, settleMinutes: number, word = "finished"): string {
  const left = Math.ceil(settleMinutes - (now.getTime() - new Date(endedAt).getTime()) / 60_000);
  const when = left <= 0 ? "any minute now" : `within about ${left} minute${left === 1 ? "" : "s"}`;
  return `${word} — the unused part comes back ${when}`;
}

/**
 * A task of the person's own, as the server reads it (credit-tasks.ts): ended or not, a conversation or not, its course's
 * name (§22.5: the page's rows named neither the course nor the kind of work).
 */
export interface HeldTask { endedAt: string | null; conversation: boolean; cleanupPending: boolean; course?: string | null }

/**
 * A task row's words on the credit page (blind check 2026-12-08, §22): a conversation reads as one ("Conversation with
 * the assistant, open" while it is; "ended — the unused part comes back within about 2 minutes" once it ended, its hold
 * released a minute after its end, `conversationSettleSeconds`, at the worker's next pass); a task as before. A
 * conversation whose cleanup is still pending keeps the task's 11 minutes. `finished`: the "comes back" words, or null
 * while it runs or once its credit came back. Pure.
 */
export function taskWords(running: boolean, job: HeldTask | undefined, now: Date, settle: { minutes: number; conversationSeconds: number }): { label: string; state: string | null; finished: boolean; endedAt?: string | null } {
  const conversation = job?.conversation === true;
  const course = job?.course?.replace(/\s+/g, " ").trim();
  const label = `${conversation ? "Conversation with the assistant" : "Assistant task"}${course ? ` · ${course.length > 80 ? `${course.slice(0, 79)}…` : course}` : ""}`;
  // Done: when it ended (the page shows the time in the reader's own clock).
  if (!running) return { label, state: null, finished: false, ...(job?.endedAt ? { endedAt: job.endedAt } : {}) };
  if (job?.endedAt) {
    const minutes = conversation && !job.cleanupPending ? Math.ceil((settle.conversationSeconds + 30) / 60) : settle.minutes;
    return { label, state: finishedLine(job.endedAt, now, minutes, conversation ? "ended" : "finished"), finished: true };
  }
  return { label, state: conversation ? "open" : "still running", finished: false };
}
