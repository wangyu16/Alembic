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
