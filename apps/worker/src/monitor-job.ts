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
import type { Rpc, Schedule } from "./schedules";

export const HEARTBEAT_EVERY_MS = 60_000;
export const HEALTH_EVERY_MS = 2 * 60_000;
/** Consecutive failed checks before "the database can't be reached" is sent. */
export const DB_FAILURES_TO_ALERT = 3;

const reserved = (email: string) => /\.(invalid|test|example)$/i.test(email);

export interface HealthDeps {
  mailer?: Mailer | null;
  /** The app's address, for the link to /admin/health. */
  appUrl?: string | null;
  now?: () => Date;
  log?: (m: string) => void;
}

/** A health check with its own memory (operators last known, database failures in a row). */
export function createHealthCheck(deps: HealthDeps) {
  const log = deps.log ?? ((m: string) => console.log(`[alembic-worker] ${m}`));
  const now = deps.now ?? (() => new Date());
  const healthUrl = `${(deps.appUrl ?? "").replace(/\/+$/, "")}/admin/health`;
  let operators: string[] = [];
  let dbFailures = 0;
  let dbEpisode: { id: string; openedAt: string } | null = null;
  let dbOpenSent = false;

  const mailAll = async (e: EpisodeChange): Promise<boolean> => {
    if (!deps.mailer || !deps.appUrl) return false;
    const to = operators.filter((a) => !reserved(a));
    if (to.length === 0) { log("health: no operator address to tell"); return false; }
    let sent = 0;
    for (const addr of to) {
      try { await deps.mailer.send(buildAlertEmail(e, addr, healthUrl)); sent++; } catch (err) { log(`health: email failed: ${(err as Error).message}`); }
    }
    return sent > 0;
  };

  return async function check(rpc: Rpc): Promise<number> {
    let raw: RawSignals;
    try {
      raw = (await rpc("monitor_signals")) as RawSignals;
      const ops = ((await rpc("monitor_operators")) ?? []) as Array<{ email: string }>;
      operators = ops.map((o) => o.email).filter(Boolean);
    } catch (e) {
      dbFailures++;
      log(`health: database check failed (${dbFailures} in a row): ${(e as Error).message}`);
      if (dbFailures >= DB_FAILURES_TO_ALERT && !dbEpisode) dbEpisode = { id: `db-${now().getTime()}`, openedAt: now().toISOString() };
      if (dbEpisode && !dbOpenSent) {
        dbOpenSent = await mailAll({ id: dbEpisode.id, signal: "database", change: "opened", opened_at: dbEpisode.openedAt, closed_at: null, open_value: "the worker can't reach the database" });
      }
      return 0;
    }
    dbFailures = 0;
    if (dbEpisode) {
      // Only a problem someone was told about is followed by "back to normal".
      if (!dbOpenSent || await mailAll({ id: dbEpisode.id, signal: "database", change: "closed", opened_at: dbEpisode.openedAt, closed_at: now().toISOString(), open_value: null })) {
        dbEpisode = null;
        dbOpenSent = false;
      }
    }

    const readings = evaluateSignals(raw);
    const owed = ((await rpc("monitor_record", { p_states: readings.map((r) => ({ signal: r.signal, state: r.state, value: r.value })) })) ?? []) as EpisodeChange[];
    let told = 0;
    for (const change of ["opened", "closed"] as const) {
      const ids: Array<number | string> = [];
      for (const e of owed.filter((x) => x.change === change)) if (await mailAll(e)) ids.push(e.id);
      if (ids.length) {
        await rpc("monitor_mark_notified", { p_ids: ids.map(Number), p_change: change });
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
