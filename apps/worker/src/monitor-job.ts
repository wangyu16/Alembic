/**
 * Monitoring (C9; docs/specs/v3/monitoring-v3.md §3). Two schedules:
 *  - heartbeat (every minute): this worker is alive (`monitor_heartbeat`);
 *  - health (every 2 minutes): evaluate the signals, record episodes (`monitor_record`), email the operators once
 *    when an episode begins and once when it ends.
 * When the database itself can't be reached three checks running, the operators last known are emailed once (and
 * once more when it answers again); likewise when it answers but won't record the results (round 2 MEDIUM-1). An outage that also takes the network down can't be told from here: that is the
 * outside uptime checker's job, on /api/health.
 */
import { backupsExpectedFromEnv, buildAlertEmail, evaluateSignals, signalLabel, type EpisodeChange, type Mailer, type RawSignals } from "@alembic/notify";
import { RpcHttpError, type Rpc, type Schedule } from "./schedules";

export const HEARTBEAT_EVERY_MS = 60_000;
export const HEALTH_EVERY_MS = 2 * 60_000;
/** Consecutive checks that couldn't reach the database (or record their results) before the operators are emailed. */
export const DB_FAILURES_TO_ALERT = 3;
/** A recipient whose email keeps failing this long after it was owed is given up on, and logged (audit round 2 LOW-2). */
export const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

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
  /** Nightly backups are expected here (default: ALEMBIC_BACKUPS_EXPECTED=1); "never backed up" is then red. */
  backupsExpected?: boolean;
}

const idOf = (x: unknown): number => Number(x !== null && typeof x === "object" ? Object.values(x)[0] : x);

/** An episode kept in memory, where the database can't keep it (it can't be reached, or won't record). */
interface MemEpisode {
  id: string;
  openedAt: string;
  closedAt: string | null;
  openValue: string;
  openAttemptedAt: Date | null;
  openDone: boolean;
  /** Who was told of each change (round 2 LOW-2: one email per recipient; a refused one doesn't re-send the rest). */
  toldOpen: Set<string>;
  toldClose: Set<string>;
}

/** A health check with its own memory (operators last known, the in-memory episodes). */
export function createHealthCheck(deps: HealthDeps) {
  const log = deps.log ?? ((m: string) => console.log(`[alembic-worker] ${m}`));
  const now = deps.now ?? (() => new Date());
  const healthUrl = `${(deps.appUrl ?? "").replace(/\/+$/, "")}/admin/health`;
  let operators: string[] = [];

  /** Who can be emailed now (none without a mailer and the app's address). */
  const recipients = (): string[] => {
    if (!deps.mailer || !deps.appUrl) return [];
    const to = operators.filter((a) => !reserved(a));
    if (to.length === 0) log("health: no operator address to tell");
    return to;
  };

  /** Sends one change to each address; returns those it went to. A resend to one already told is safe (idempotency key). */
  const sendEach = async (e: EpisodeChange, to: string[]): Promise<string[]> => {
    const sent: string[] = [];
    for (const addr of to) {
      try { await deps.mailer!.send(buildAlertEmail(e, addr, healthUrl)); sent.push(addr); } catch (err) { log(`health: email to ${addr} failed: ${(err as Error).message}`); }
    }
    return sent;
  };

  /**
   * A change is done when every operator got it (audit L2), or when those left have failed for a day since it was owed:
   * they are given up on and logged (round 2 LOW-2), so one refused address doesn't keep every episode owed.
   */
  const settled = (e: EpisodeChange, left: string[], since: Date | null): boolean => {
    if (left.length === 0) return true;
    if (since && now().getTime() - since.getTime() >= GIVE_UP_AFTER_MS) {
      log(`health: gave up emailing ${left.join(", ")} that "${signalLabel(e.signal)}" ${e.change === "opened" ? "needs attention" : "is back to normal"} (failing for 24 h)`);
      return true;
    }
    return false;
  };

  /**
   * An episode kept in memory for `signal` ("database": unreachable; "monitor": its results can't be recorded,
   * round 2 MEDIUM-1). Opens after DB_FAILURES_TO_ALERT failures running; its id is the first failure's time and its
   * end is pinned at the first success (audit L3). Down again before its end was told to anyone, the same episode goes
   * on; once a "back to normal" went to anyone, a new outage is a new episode (round 2 LOW-1: one body per key).
   */
  const memoryEpisodes = (signal: "database" | "monitor") => {
    let failures = 0;
    let firstAt: Date | null = null;
    let current: MemEpisode | null = null;
    const closing: MemEpisode[] = [];

    const change = (ep: MemEpisode, c: "opened" | "closed"): EpisodeChange => ({
      id: ep.id, signal, change: c, opened_at: ep.openedAt, closed_at: c === "closed" ? ep.closedAt : null,
      open_value: c === "opened" ? ep.openValue : null,
    });
    const deliver = async (ep: MemEpisode, c: "opened" | "closed"): Promise<boolean> => {
      const to = recipients();
      if (to.length === 0) return false;
      const told = c === "opened" ? ep.toldOpen : ep.toldClose;
      const e = change(ep, c);
      for (const a of await sendEach(e, to.filter((x) => !told.has(x)))) told.add(a);
      return settled(e, to.filter((x) => !told.has(x)), c === "opened" ? ep.openAttemptedAt : new Date(ep.closedAt!));
    };
    /** Owed emails: the ended episodes' "back to normal" (owed once their "opened" was attempted), then the open one's. */
    const settle = async () => {
      for (const ep of [...closing, ...(current?.closedAt ? [current] : [])]) {
        if (ep.openAttemptedAt && !(await deliver(ep, "closed"))) continue;
        if (ep === current) current = null;
        else closing.splice(closing.indexOf(ep), 1);
      }
      if (current && !current.closedAt && !current.openDone && recipients().length) {
        current.openAttemptedAt ??= now();
        current.openDone = await deliver(current, "opened");
      }
    };
    return {
      async fail(value: string) {
        failures++;
        firstAt ??= now();
        if (failures >= DB_FAILURES_TO_ALERT) {
          if (current?.closedAt) {
            if (current.toldClose.size > 0) { closing.push(current); current = null; }
            else current.closedAt = null; // its end was told to no one: the same episode goes on
          }
          current ??= { id: `${signal === "database" ? "db" : "mon"}-${firstAt.getTime()}`, openedAt: firstAt.toISOString(), closedAt: null,
            openValue: value, openAttemptedAt: null, openDone: false, toldOpen: new Set(), toldClose: new Set() };
        }
        await settle();
      },
      async recover() {
        failures = 0;
        firstAt = null;
        if (current && !current.closedAt) current.closedAt = now().toISOString();
        await settle();
      },
      /**
       * The database records this signal again, and it is still red there: the open in-memory episode is dropped
       * without a "back to normal" (the problem goes on). Returns whether its "opened" was attempted (the operators
       * know): then the database's own "opened" is marked told without a second email, and its end is emailed later.
       */
      async handOver(): Promise<boolean> {
        failures = 0;
        firstAt = null;
        const known = !!current && !current.closedAt && current.openAttemptedAt !== null;
        if (current && !current.closedAt) current = null;
        await settle();
        return known;
      },
    };
  };
  const database = memoryEpisodes("database");
  const recording = memoryEpisodes("monitor");

  const databaseDown = async (e: unknown): Promise<number> => {
    log(`health: the database can't be reached: ${(e as Error).message}`);
    await database.fail("the worker can't reach the database");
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
    await database.recover();

    const states: Array<{ signal: string; state: string; value: string }> = raw ? evaluateSignals(raw, { backupsExpected: deps.backupsExpected ?? backupsExpectedFromEnv(process.env) }).map((r) => ({ signal: r.signal, state: r.state, value: r.value })) : [];
    states.push(queryError === null
      ? { signal: "monitor", state: "green", value: "working" }
      : { signal: "monitor", state: "red", value: `the health check couldn't read its numbers (${queryError.slice(0, 120)})` });
    let owed: EpisodeChange[];
    try {
      owed = ((await rpc("monitor_record", { p_states: states })) ?? []) as EpisodeChange[];
    } catch (e) {
      if (isUnreachable(e)) return databaseDown(e);
      // The database answers but won't record (a wrong key, a broken function: 401/403/404/500): nothing can be kept
      // there, so the health check's own episode is kept here, like the database's (round 2 MEDIUM-1).
      const m = (e as Error).message;
      log(`health: the health check couldn't record its results: ${m}`);
      await recording.fail(`the health check couldn't record its results (${m.slice(0, 120)})`);
      return 0;
    }
    // Recorded again: still red there (its query fails) hands the episode over to the database; else it ended.
    const handedOver = queryError !== null ? await recording.handOver() : (await recording.recover(), false);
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
        // The operators already had this one's "needs attention" from the in-memory episode it continues.
        if (handedOver && change === "opened" && e.signal === "monitor") { ids.push(Number(e.id)); continue; }
        const already = new Set(e.told ?? []);
        const sent = await sendEach(e, to.filter((a) => !already.has(a)));
        if (sent.length) await rpc("monitor_mark_told", { p_id: Number(e.id), p_change: change, p_to: sent });
        const since = change === "opened" ? (e.attempted_at ? new Date(e.attempted_at) : now()) : (e.closed_at ? new Date(e.closed_at) : null);
        if (settled(e, to.filter((a) => !already.has(a) && !sent.includes(a)), since)) ids.push(Number(e.id));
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
