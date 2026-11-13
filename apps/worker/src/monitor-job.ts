/**
 * Monitoring (C9; docs/specs/v3/monitoring-v3.md §3). Two schedules:
 *  - heartbeat (every minute): this worker is alive (`monitor_heartbeat`);
 *  - health (every 2 minutes): evaluate the signals, record episodes (`monitor_record`), email the operators once
 *    when an episode begins and once when it ends.
 * When the database itself can't be reached three checks running, the operators last known are emailed once (and
 * once more when it answers again). An outage that also takes the network down can't be told from here: that is the
 * outside uptime checker's job, on /api/health.
 */
import { buildAlertEmail, evaluateSignals, type EpisodeChange, type Mailer, type RawSignals } from "@alembic/notify";
import { RpcHttpError, type Rpc, type Schedule } from "./schedules";

export const HEARTBEAT_EVERY_MS = 60_000;
export const HEALTH_EVERY_MS = 2 * 60_000;
/** Consecutive checks that couldn't reach the database before "the database can't be reached" is sent. */
export const DB_FAILURES_TO_ALERT = 3;

const reserved = (email: string) => /\.(invalid|test|example)$/i.test(email);

/**
 * The database couldn't be reached at all (network, timeout, or its API saying the database is unavailable), as
 * opposed to a query it answered with an error (audit L7): only the first counts toward the "database" email.
 */
export function isUnreachable(e: unknown): boolean {
  return !(e instanceof RpcHttpError) || e.status === 502 || e.status === 503 || e.status === 504;
}

export interface HealthDeps {
  mailer?: Mailer | null;
  /** The app's address, for the link to /admin/health. */
  appUrl?: string | null;
  now?: () => Date;
  log?: (m: string) => void;
}

const idOf = (x: unknown): number => Number(x !== null && typeof x === "object" ? Object.values(x)[0] : x);

/** A health check with its own memory (operators last known, the database's failures in a row). */
export function createHealthCheck(deps: HealthDeps) {
  const log = deps.log ?? ((m: string) => console.log(`[alembic-worker] ${m}`));
  const now = deps.now ?? (() => new Date());
  const healthUrl = `${(deps.appUrl ?? "").replace(/\/+$/, "")}/admin/health`;
  let operators: string[] = [];
  let dbFailures = 0;
  let firstFailureAt: Date | null = null;
  // The "database" episode (in memory: there is nowhere else to keep it while the database is down). Its id is the
  // first failure's time, and its end is pinned at the first check that reached the database again (audit L3).
  let dbEpisode: { id: string; openedAt: string; closedAt: string | null; openAttempted: boolean; openSent: boolean } | null = null;

  /** Who can be emailed now (none without a mailer and the app's address). */
  const recipients = (): string[] => {
    if (!deps.mailer || !deps.appUrl) return [];
    const to = operators.filter((a) => !reserved(a));
    if (to.length === 0) log("health: no operator address to tell");
    return to;
  };

  /** Sent only when every operator's email went (audit L2); a resend to those already told is safe (idempotency key). */
  const mailAll = async (e: EpisodeChange, to: string[]): Promise<boolean> => {
    if (to.length === 0 || !deps.mailer) return false;
    let sent = 0;
    for (const addr of to) {
      try { await deps.mailer.send(buildAlertEmail(e, addr, healthUrl)); sent++; } catch (err) { log(`health: email failed: ${(err as Error).message}`); }
    }
    return sent === to.length;
  };

  const dbChange = (change: "opened" | "closed"): EpisodeChange => ({
    id: dbEpisode!.id, signal: "database", change, opened_at: dbEpisode!.openedAt, closed_at: change === "closed" ? dbEpisode!.closedAt : null,
    open_value: change === "opened" ? "the worker can't reach the database" : null,
  });

  /** A "database" episode that has ended: its "back to normal" is owed once its "opened" was attempted. */
  const settleDbClose = async () => {
    if (!dbEpisode?.closedAt) return;
    if (!dbEpisode.openAttempted || await mailAll(dbChange("closed"), recipients())) dbEpisode = null;
  };

  const databaseDown = async (e: unknown): Promise<number> => {
    dbFailures++;
    firstFailureAt ??= now();
    log(`health: the database can't be reached (${dbFailures} in a row): ${(e as Error).message}`);
    if (dbFailures >= DB_FAILURES_TO_ALERT) {
      if (dbEpisode?.closedAt) dbEpisode.closedAt = null; // down again before its end was told: the same episode goes on
      dbEpisode ??= { id: `db-${firstFailureAt.getTime()}`, openedAt: firstFailureAt.toISOString(), closedAt: null, openAttempted: false, openSent: false };
    } else {
      await settleDbClose();
    }
    if (dbEpisode && !dbEpisode.closedAt && !dbEpisode.openSent) {
      const to = recipients();
      if (to.length) {
        dbEpisode.openAttempted = true;
        dbEpisode.openSent = await mailAll(dbChange("opened"), to);
      }
    }
    return 0;
  };

  return async function check(rpc: Rpc): Promise<number> {
    let raw: RawSignals | null = null;
    let queryError: string | null = null;
    try {
      raw = (await rpc("monitor_signals")) as RawSignals;
      const ops = ((await rpc("monitor_operators")) ?? []) as Array<{ email: string }>;
      operators = ops.map((o) => o.email).filter(Boolean);
    } catch (e) {
      if (isUnreachable(e)) return databaseDown(e);
      // The database answered, with an error: the health check itself is broken, which is its own red signal.
      queryError = (e as Error).message;
      log(`health: the health query failed: ${queryError}`);
    }
    dbFailures = 0;
    firstFailureAt = null;
    if (dbEpisode && !dbEpisode.closedAt) dbEpisode.closedAt = now().toISOString();
    await settleDbClose();

    const states: Array<{ signal: string; state: string; value: string }> = raw ? evaluateSignals(raw).map((r) => ({ signal: r.signal, state: r.state, value: r.value })) : [];
    states.push(queryError === null
      ? { signal: "monitor", state: "green", value: "working" }
      : { signal: "monitor", state: "red", value: `the health check couldn't read its numbers (${queryError.slice(0, 120)})` });
    let owed: EpisodeChange[];
    try {
      owed = ((await rpc("monitor_record", { p_states: states })) ?? []) as EpisodeChange[];
    } catch (e) {
      if (isUnreachable(e)) return databaseDown(e);
      throw e;
    }
    const to = recipients();
    if (to.length === 0) return 0;
    let told = 0;
    // "opened": marked attempted first (its "back to normal" is then owed even if this send is never confirmed,
    // audit M3); only the episodes still open and untold come back, and only those are sent.
    const opening = owed.filter((x) => x.change === "opened");
    const attempt = opening.length
      ? new Set((((await rpc("monitor_mark_notified", { p_ids: opening.map((x) => Number(x.id)), p_change: "attempted" })) ?? []) as unknown[]).map(idOf))
      : new Set<number>();
    for (const change of ["opened", "closed"] as const) {
      const ids: number[] = [];
      for (const e of owed.filter((x) => x.change === change && (change === "closed" || attempt.has(Number(x.id))))) {
        if (await mailAll(e, to)) ids.push(Number(e.id));
      }
      if (ids.length) {
        await rpc("monitor_mark_notified", { p_ids: ids, p_change: change });
        told += ids.length;
      }
    }
    return told;
  };
}

/** The two monitoring schedules (heartbeat always; health always: without a mailer it records episodes for the page). */
export function monitorSchedules(worker: string, deps: HealthDeps): Schedule[] {
  const check = createHealthCheck(deps);
  return [
    { name: "heartbeat", everyMs: HEARTBEAT_EVERY_MS, run: (rpc) => rpc("monitor_heartbeat", { p_worker: worker }).then(() => 0) },
    { name: "health", everyMs: HEALTH_EVERY_MS, run: (rpc) => check(rpc) },
  ];
}
