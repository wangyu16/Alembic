/**
 * One meter, one rule (owner 2026-12-01; ledger-v3 §4.2, agent-runtime-v3 §24): credit is metered and regulated only
 * by Alembic. Every assistant job (a typed request, a ready-made task, a combine, a conversation) sets aside at most the
 * operator's ceiling ("Largest single assistant job", Admin → Credit; `public.max_job_credits()`, 0109), never more
 * than the person's free credit, and is charged only what it uses. A type package says nothing about cost.
 */
import type { SqlClient } from "./sql-queue-store";

/** The ceiling while the operator hasn't set one (and while 0109 isn't applied): the largest of the old sizes. */
export const DEFAULT_JOB_CEILING = 300;
/** Below this much free credit no job starts: its first call could not be paid for. */
export const MIN_JOB_CREDITS = 5;
/** A conversation's own default budget (owner Q5): below the ceiling, raised by one click up to it. */
export const CONVERSATION_DEFAULT_BUDGET = 200;

/** The ceiling in force (credits, a whole number ≥ 1). A database without 0109 reads the default (and logs it). */
export async function jobCeiling(sql: SqlClient, log: (m: string) => void = (m) => console.warn(m)): Promise<number> {
  try {
    const { rows } = await sql.query<{ c: string | null }>(`select public.max_job_credits()::text as c`);
    const c = Math.floor(Number(rows[0]?.c));
    return Number.isFinite(c) && c >= 1 ? c : DEFAULT_JOB_CEILING;
  } catch (e) {
    log(`job ceiling: ${(e as Error).message}; using ${DEFAULT_JOB_CEILING}`);
    return DEFAULT_JOB_CEILING;
  }
}

/**
 * The longest single assistant job (owner 2026-12-01; Admin → Credit; `public.max_job_minutes()`, 0110): a job's
 * wall-clock limit (its launch's timeout, its keys, the overdue rule). Conversations keep their own idle and warm
 * limits, each capped by this.
 */
export const DEFAULT_JOB_MINUTES = 90;
export const MIN_JOB_MINUTES = 5;
export const MAX_JOB_MINUTES = 240;

/** The time limit in force (whole minutes, MIN…MAX). A database without 0110 reads the default (and logs it). */
export async function jobMinutes(sql: SqlClient, log: (m: string) => void = (m) => console.warn(m)): Promise<number> {
  try {
    const { rows } = await sql.query<{ m: string | null }>(`select public.max_job_minutes()::text as m`);
    return clampJobMinutes(Number(rows[0]?.m));
  } catch (e) {
    log(`job time limit: ${(e as Error).message}; using ${DEFAULT_JOB_MINUTES} minutes`);
    return DEFAULT_JOB_MINUTES;
  }
}

/** A limit read from anywhere, as a whole number of minutes within the bounds (not a number: the default). */
export const clampJobMinutes = (n: number) => (Number.isFinite(n) && n > 0 ? Math.min(MAX_JOB_MINUTES, Math.max(MIN_JOB_MINUTES, Math.floor(n))) : DEFAULT_JOB_MINUTES);

/**
 * How much a job may set aside: the ceiling, or the person's free credit when that is lower (whole credits, rounded
 * down, so the hold never exceeds what is there). Null when the free credit is below MIN_JOB_CREDITS.
 */
export function jobLimit(ceiling: number, balance: number): number | null {
  const free = Math.floor(Number.isFinite(balance) ? balance : 0);
  const n = Math.min(Math.floor(ceiling), free);
  return n >= MIN_JOB_CREDITS ? n : null;
}

/** The one line every place that starts a job shows (N from jobLimit). */
export const jobCostLine = (limit: number) => `You pay only for what it uses, up to ${limit} credits; you can stop it at any time.`;

/** Why a job can't start for want of credit (balance below MIN_JOB_CREDITS). */
export const notEnoughCreditLine = (balance: number) =>
  `The assistant needs at least ${MIN_JOB_CREDITS} credits free to start, and you have ${Math.max(0, Math.floor(balance))}. Add credit on the credit page, then try again.`;

/** A conversation's default budget under a ceiling: the owner's 200, or the ceiling when it is lower. */
export const conversationDefaultBudget = (ceiling: number) => Math.min(CONVERSATION_DEFAULT_BUDGET, Math.floor(ceiling));

/** The person's free credit (credit lots not set aside or expired, less any debt). */
export async function freeCredit(sql: SqlClient, userId: string): Promise<number> {
  const { rows } = await sql.query<{ b: string | null }>(
    `select public.ledger_balance(a.id)::text as b from public.ledger_accounts a where a.kind = 'user' and a.user_id = $1::uuid`, [userId]);
  return Number(rows[0]?.b ?? 0);
}
