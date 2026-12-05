/** Monitoring (migration 0090; monitoring-v3 §2–3): the signals, the episodes, who may call them. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
let pkg: string;
let pkg2: string;
let pkg3: string;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
type Signals = Record<string, number | null>;
const signals = async () => (await svc<{ s: Signals }>(`select public.monitor_signals() as s`)).rows[0]!.s;
const markAttempted = async (ids: Array<number | string>) =>
  (await svc<{ id: number | string }>(`select public.monitor_mark_notified($1::bigint[], 'attempted') as id`, [ids])).rows.map((r) => r.id);
/** Minutes pass for one signal's episodes (every timestamp moves back). */
const elapse = (signal: string, mins: number) => db.query(
  `update public.monitor_alerts set opened_at = opened_at - make_interval(mins => $2), closed_at = closed_at - make_interval(mins => $2),
          notify_after = notify_after - make_interval(mins => $2), open_attempted_at = open_attempted_at - make_interval(mins => $2),
          open_notified_at = open_notified_at - make_interval(mins => $2), close_notified_at = close_notified_at - make_interval(mins => $2)
    where signal = $1`, [signal, mins]);
const record = (states: Array<{ signal: string; state: string; value?: string }>) =>
  svc<{ id: number; signal: string; change: string; open_value: string | null }>(`select * from public.monitor_record($1::jsonb)`, [JSON.stringify(states)]);
let n = 0;
const queueRow = (p: string, status: string, ageMin: number, dueInMin = -ageMin, priority = 0) =>
  db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status, priority, created_at, next_attempt_at)
            values ($1, 'system', '{}', $2, $3, $4, now() - make_interval(mins => $5), now() + make_interval(mins => $6))`,
    [p, `system:t${++n}`, status, priority, ageMin, dueInMin]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  pkg = await seedPackage(db, { owner });
  pkg2 = await seedPackage(db, { owner });
  pkg3 = await seedPackage(db, { owner });
}, 120_000);
afterAll(async () => { await db?.close(); });

describe("monitor_signals", () => {
  it("[C9.2] is quiet on an empty system, with no worker ever seen", async () => {
    const s = await signals();
    expect(s).toMatchObject({ worker_age_s: null, write_queue_waiting: 0, write_queue_oldest_s: null, github_failed_1h: 0, gateway_pending: 0,
      publish_failed_24h: 0, agent_overdue: 0, orphan_holds: 0, write_queue_failed_24h: 0, agent_starting: 0, ledger_problems: 0 });
  });

  it("[C9.2] heartbeat: age of the newest worker; a worker gone a week is dropped", async () => {
    await db.query(`insert into public.worker_heartbeats (worker, last_seen) values ('old@x', now() - interval '8 days'), ('w@a', now() - interval '5 minutes')`);
    expect((await signals()).worker_age_s).toBeGreaterThanOrEqual(299);
    await svc(`select public.monitor_heartbeat('background@b')`);
    expect((await signals()).worker_age_s).toBeLessThan(5);
    expect((await svc<{ l: number }>(`select public.monitor_liveness() as l`)).rows[0]!.l).toBeLessThan(5);
    expect((await db.query<{ worker: string }>(`select worker from public.worker_heartbeats order by worker`)).rows.map((r) => r.worker)).toEqual(["background@b", "w@a"]);
    expect(await attempt(() => svc(`select public.monitor_heartbeat('bad name; drop')`))).not.toBe("ok");
  });

  it("[C9.2] save queue: only each course's first row, and only once due; terminal rows never count", async () => {
    // Course 1: its head is in back-off (due in 10 min) with older rows behind it: not waiting.
    await queueRow(pkg, "retry", 120, 10);
    await queueRow(pkg, "queued", 60);
    await queueRow(pkg, "failed", 600);
    let s = await signals();
    expect(s.write_queue_waiting).toBe(2);
    expect(s.write_queue_oldest_s).toBeNull();
    // Course 2: a queued row due 40 minutes ago, and a front-of-line row due 7 minutes ago (the head).
    await queueRow(pkg2, "queued", 40);
    await queueRow(pkg2, "queued", 7, -7, 1);
    s = await signals();
    expect(s.write_queue_waiting).toBe(4);
    expect(s.write_queue_oldest_s).toBeGreaterThanOrEqual(7 * 60 - 2);
    expect(s.write_queue_oldest_s).toBeLessThan(8 * 60);
    await db.query(`delete from public.write_queue`);
  });

  it("[C9.2][DC.13] a save held for Door C counts from its first hold, though each hold moves its next try on (G5 r3 L-1)", async () => {
    await queueRow(pkg, "retry", 30, 1); // not due yet, as every hold leaves it
    expect((await signals()).write_queue_oldest_s).toBeNull();
    await db.query(`update public.write_queue set held_since = now() - interval '20 minutes' where package_id = $1`, [pkg]);
    const s = await signals();
    expect(s.write_queue_oldest_s).toBeGreaterThanOrEqual(20 * 60 - 2);
    expect(s.write_queue_oldest_s).toBeLessThan(21 * 60);
    await db.query(`delete from public.write_queue`);
  });

  it("[C9.2] GitHub pushes: failing now, or given up within the hour", async () => {
    await db.query(`insert into public.github_events (delivery_id, event, attempts, last_error, processed_at, received_at) values
      ('d1', 'push', 2, 'boom', null, now()),
      ('d2', 'push', 10, 'boom', now() - interval '10 minutes', now() - interval '2 hours'),
      ('d3', 'push', 10, 'boom', now() - interval '3 hours', now() - interval '4 hours'),
      ('d4', 'push', 0, null, null, now())`);
    expect((await signals()).github_failed_1h).toBe(2);
  });

  it("[C9.9] GitHub pushes: one that went through in the end, or failed only on GitHub's side, never counts (audit M1)", async () => {
    // Door C: a GitHub outage or rate limit sets last_error with attempts 0 and done() never clears it; a push that
    // failed a few times for its own reasons and then went through keeps its last_error too.
    for (let i = 0; i < 5; i++) {
      await db.query(`insert into public.github_events (delivery_id, event, attempts, last_error) values ($1, 'push', 0, 'GitHub 502')`, [`t${i}`]);
      await db.query(`update public.github_events set processed_at = now() where delivery_id = $1`, [`t${i}`]);
    }
    await db.query(`insert into public.github_events (delivery_id, event, attempts, last_error, processed_at) values ('ok3', 'push', 3, 'boom', now())`);
    // Still waiting after a transient failure only: not failing either.
    await db.query(`insert into public.github_events (delivery_id, event, attempts, last_error) values ('wait0', 'push', 0, 'GitHub 503')`);
    expect((await signals()).github_failed_1h).toBe(2);
    await db.query(`delete from public.github_events where delivery_id in ('t0', 't1', 't2', 't3', 't4', 'ok3', 'wait0')`);
  });

  it("[C9.2] AI charges, failed Publish, overdue assistant jobs and holds the sweep missed", async () => {
    const acc = (await db.query<{ id: string }>(`insert into public.ledger_accounts (kind, user_id) values ('user', $1) on conflict do nothing returning id`, [owner])).rows[0]?.id
      ?? (await db.query<{ id: string }>(`select id from public.ledger_accounts where kind = 'user' and user_id = $1`, [owner])).rows[0]!.id;
    const job = async (status: string, ageMin: number) => (await db.query<{ id: string }>(
      `insert into public.ai_jobs (payer_account_id, kind, status, created_at) values ($1, 'request', $2, now() - make_interval(mins => $3)) returning id`, [acc, status, ageMin])).rows[0]!.id;
    const j1 = await job("running", 30);
    await db.query(`insert into public.gateway_usage (job_id, call_id, model, usage, usd, credits, captured, created_at) values
      ($1, 'c1', 'm', '{}', 0, 0, false, now() - interval '20 minutes'), ($1, 'c2', 'm', '{}', 0, 0, true, now() - interval '3 hours')`, [j1]);
    // Holds: running and idle 2 h (missed), running and idle 30 min (fine), done 30 min ago (missed), done 5 min ago (the sweep's turn yet).
    for (const [status, ageMin] of [["running", 120], ["running", 30], ["done", 30], ["done", 5], ["paused", 600]] as const) {
      await db.query(`insert into public.holds (job_id, account_id, margin) values ($1, $2, 0)`, [await job(status, ageMin), acc]);
    }
    await db.query(`insert into public.publish_requests (package_id, by_user, status, created_at, finished_at) values
      ($1, $2, 'failed', now() - interval '1 hour', now() - interval '1 hour'), ($1, $2, 'failed', now() - interval '2 days', now() - interval '2 days'),
      ($1, $2, 'done', now(), now())`, [pkg, owner]);
    // One live job per course: a running one past its limit, a running one within it, one waiting to start a long time.
    await db.query(`insert into public.agent_sessions (id, package_id) values ('as-mmmmmmmmmmm1', $1), ('as-mmmmmmmmmmm2', $2), ('as-mmmmmmmmmmm3', $3)`, [pkg, pkg2, pkg3]);
    for (const [id, sess, p, status, ageMin] of [["aj-mmmmmmmmmmm1", 1, pkg, "running", 50], ["aj-mmmmmmmmmmm2", 2, pkg2, "running", 20],
      ["aj-mmmmmmmmmmm3", 3, pkg3, "starting", 90], ["aj-mmmmmmmmmmm4", 1, pkg, "done", 300]] as const) {
      await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, started_at)
                      values ($1, $2, $3, $4, 'invoker', 't', $5, 1, now() - make_interval(mins => $6))`, [id, `as-mmmmmmmmmmm${sess}`, p, owner, status, ageMin]);
    }
    const s = await signals();
    expect(s.gateway_pending).toBe(1);
    expect(s.gateway_oldest_s).toBeGreaterThanOrEqual(20 * 60 - 2);
    expect(s.publish_failed_24h).toBe(1);
    expect(s.agent_overdue).toBe(1);
    expect(s.agent_overdue_oldest_s).toBeGreaterThanOrEqual(50 * 60 - 2);
    expect(s.orphan_holds).toBe(2);
    expect(s.orphan_hold_oldest_s).toBeGreaterThanOrEqual(120 * 60 - 2);
    // [C9.20] The request waiting to start (90 min) is its own signal (round 2 LOW-4).
    expect(s.agent_starting).toBe(1);
    expect(s.agent_starting_oldest_s).toBeGreaterThanOrEqual(90 * 60 - 2);

    // [C9.10] A Publish GitHub's rate limit stopped isn't Alembic failing (audit M4).
    await db.query(`insert into public.publish_requests (package_id, by_user, status, created_at, finished_at, outcome) values
      ($1, $2, 'failed', now() - interval '1 hour', now() - interval '1 hour', '{"status":"failed","reason":"r","rateLimited":true}')`, [pkg2, owner]);
    expect((await signals()).publish_failed_24h).toBe(1);
    // [C9.10] Nor one GitHub failed on its side (a 5xx; publish-loop marks it githubSide, round 2 LOW-5).
    await db.query(`insert into public.publish_requests (package_id, by_user, status, created_at, finished_at, outcome) values
      ($1, $2, 'failed', now() - interval '1 hour', now() - interval '1 hour', '{"status":"failed","reason":"r","githubSide":true}')`, [pkg3, owner]);
    expect((await signals()).publish_failed_24h).toBe(1);

    // [C9.18] A running job whose sandbox is resting isn't overdue: its clock moves on when the rest ends (audit L5).
    await db.query(`insert into public.agent_sandboxes (ref, key_hash, rest_started_at, resting_until)
                    values ('instabox:m_rest', repeat('a', 64), now() - interval '20 minutes', now() + interval '5 minutes')`);
    await db.query(`update public.agent_sessions set sandbox_ref = 'instabox:m_rest' where id = 'as-mmmmmmmmmmm1'`);
    expect((await signals()).agent_overdue).toBe(0);
    // Woken 10 minutes ago and not cleared yet (the orchestrator's next pass): still excused.
    await db.query(`update public.agent_sandboxes set resting_until = now() - interval '10 minutes' where ref = 'instabox:m_rest'`);
    expect((await signals()).agent_overdue).toBe(0);
    // [C9.18] A rest whose wake time is long past (the orchestrator died mid-rest and never cleared it) excuses
    // nothing (round 2 LOW-3).
    await db.query(`update public.agent_sandboxes set resting_until = now() - interval '20 minutes' where ref = 'instabox:m_rest'`);
    expect((await signals()).agent_overdue).toBe(1);
    await db.query(`update public.agent_sandboxes set rest_started_at = null, resting_until = null where ref = 'instabox:m_rest'`);
    expect((await signals()).agent_overdue).toBe(1);
  });
});

describe("monitor_signals: failed saves and ledger problems", () => {
  it("[C9.20] saves that ended failed in 24 h are counted; older ones, and ones still being tried, aren't (round 2 LOW-4)", async () => {
    await db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status, finished_at) values
      ($1, 'system', '{}', 'f1', 'failed', now() - interval '2 hours'), ($1, 'system', '{}', 'f2', 'failed', now() - interval '23 hours'),
      ($1, 'system', '{}', 'f3', 'failed', now() - interval '25 hours'), ($1, 'system', '{}', 'f4', 'retry', null),
      ($1, 'system', '{}', 'f5', 'done', now())`, [pkg3]);
    expect((await signals()).write_queue_failed_24h).toBe(2);
    await db.query(`delete from public.write_queue where package_id = $1`, [pkg3]);
  });

  it("[C9.20] a row in the ledger's ledger_problems (0091) is counted, so a failing month-end is red (round 2 LOW-4)", async () => {
    expect((await signals()).ledger_problems).toBe(0);
    await db.query(`insert into public.ledger_problems (key, reason) values ('allowance:x', 'month end could not finish')`);
    expect((await signals()).ledger_problems).toBe(1);
    await db.query(`delete from public.ledger_problems`);
  });
});

describe("monitor_signals after 0091", () => {
  it("[C9.19] a hold kept open until release_after (try mode) isn't missed before it; its slack counts from it", async () => {
    const base = (await signals()).orphan_holds as number;
    await db.query(`insert into public.ledger_accounts (id, kind) values ('00000000-0000-0000-0000-0000000000a1', 'cohort-pool')`);
    const hold = async (releaseAfterMin: number) => {
      const j = (await db.query<{ id: string }>(`insert into public.ai_jobs (payer_account_id, kind, status, created_at)
        values ('00000000-0000-0000-0000-0000000000a1', 'try', 'done', now() - interval '40 minutes') returning id`)).rows[0]!.id;
      await db.query(`insert into public.holds (job_id, account_id, margin, release_after) values ($1, '00000000-0000-0000-0000-0000000000a1', 0, now() + make_interval(mins => $2))`, [j, releaseAfterMin]);
      return j;
    };
    const ahead = await hold(5);
    expect((await signals()).orphan_holds).toBe(base);
    const recent = await hold(-10); // the sweep's since 10 minutes: within its slack
    expect((await signals()).orphan_holds).toBe(base);
    const missed = await hold(-20);
    const s = await signals();
    expect(s.orphan_holds).toBe(base + 1);
    await db.query(`delete from public.holds where job_id = any($1::uuid[])`, [[ahead, recent, missed]]);
    await db.query(`delete from public.ai_jobs where id = any($1::uuid[])`, [[ahead, recent, missed]]);
  });
});

describe("monitor_record (episodes)", () => {
  it("[C9.3] red opens once, green closes it; owed emails stay owed until marked", async () => {
    let owed = (await record([{ signal: "save_queue", state: "red", value: "3 waiting" }, { signal: "publish", state: "amber" }])).rows;
    expect(owed.map((r) => [r.signal, r.change, r.open_value])).toEqual([["save_queue", "opened", "3 waiting"]]);
    // Still owed (the email failed): returned again, no second episode.
    owed = (await record([{ signal: "save_queue", state: "red" }])).rows;
    expect(owed).toHaveLength(1);
    await markAttempted([owed[0]!.id]);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'opened')`, [[owed[0]!.id]]);
    expect((await record([{ signal: "save_queue", state: "red" }])).rows).toHaveLength(0);
    owed = (await record([{ signal: "save_queue", state: "green" }])).rows;
    expect(owed.map((r) => [r.signal, r.change])).toEqual([["save_queue", "closed"]]);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [[owed[0]!.id]]);
    expect((await record([{ signal: "save_queue", state: "green" }])).rows).toHaveLength(0);
    // Red again more than 30 minutes after the told close: a new episode, emailed.
    await elapse("save_queue", 31);
    expect((await record([{ signal: "save_queue", state: "red" }])).rows.map((r) => r.change)).toEqual(["opened"]);
    expect((await db.query(`select 1 from public.monitor_alerts where signal = 'save_queue'`)).rows).toHaveLength(2);
  });

  it("[C9.11] amber closes an episode as green does (an episode is red; audit M4)", async () => {
    let owed = (await record([{ signal: "ai_charges", state: "red", value: "1 waiting" }])).rows;
    await markAttempted(owed.map((r) => r.id));
    await svc(`select public.monitor_mark_notified($1::bigint[], 'opened')`, [owed.map((r) => r.id)]);
    owed = (await record([{ signal: "ai_charges", state: "amber" }])).rows;
    expect(owed.filter((r) => r.signal === "ai_charges").map((r) => r.change)).toEqual(["closed"]);
    expect((await db.query(`select 1 from public.monitor_alerts where signal = 'ai_charges' and closed_at is null`)).rows).toHaveLength(0);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [owed.map((r) => r.id)]);
  });

  it("[C9.14] an 'opened' email attempted but never marked told is still followed by one 'back to normal' (audit M3)", async () => {
    const owed = (await record([{ signal: "publish", state: "red", value: "3 failed" }])).rows;
    const id = owed.find((r) => r.signal === "publish")!.id;
    // The worker marks the attempt, sends, and dies (or its mark fails) before marking it told.
    expect((await markAttempted([id])).map(Number)).toEqual([Number(id)]);
    const closed = (await record([{ signal: "publish", state: "green" }])).rows.filter((r) => r.signal === "publish");
    expect(closed.map((r) => [Number(r.id), r.change])).toEqual([[Number(id), "closed"]]);
    // Owed until marked, then never again.
    expect((await record([])).rows.filter((r) => r.signal === "publish")).toHaveLength(1);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [[id]]);
    expect((await record([])).rows.filter((r) => r.signal === "publish")).toHaveLength(0);
    // An attempt is only taken for an episode still open and untold.
    expect(await markAttempted([id])).toEqual([]);
  });

  it("[C9.15] flapping: a signal red again within 30 minutes of a told close is recorded but emailed only if still red after them (audit L1)", async () => {
    const cycle = async () => {
      const o = (await record([{ signal: "gh_flap", state: "red" }])).rows.filter((r) => r.signal === "gh_flap");
      if (o.length) { await markAttempted(o.map((r) => r.id)); await svc(`select public.monitor_mark_notified($1::bigint[], 'opened')`, [o.map((r) => r.id)]); }
      const c = (await record([{ signal: "gh_flap", state: "green" }])).rows.filter((r) => r.signal === "gh_flap");
      if (c.length) await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [c.map((r) => r.id)]);
      return [...o, ...c].map((r) => r.change);
    };
    expect(await cycle()).toEqual(["opened", "closed"]);
    expect(await cycle()).toEqual([]);
    expect(await cycle()).toEqual([]);
    expect((await db.query(`select 1 from public.monitor_alerts where signal = 'gh_flap'`)).rows).toHaveLength(3); // still recorded
    // Red again and still red 30 minutes after the told close: emailed then.
    expect((await record([{ signal: "gh_flap", state: "red" }])).rows.filter((r) => r.signal === "gh_flap")).toEqual([]);
    await elapse("gh_flap", 31);
    expect((await record([{ signal: "gh_flap", state: "red" }])).rows.filter((r) => r.signal === "gh_flap").map((r) => r.change)).toEqual(["opened"]);
  });

  it("[C9.15] the flapping wait counts from the close of an episode whose 'opened' was attempted, told or not (round 2 LOW-6)", async () => {
    const o = (await record([{ signal: "flap2", state: "red" }])).rows.filter((r) => r.signal === "flap2");
    await markAttempted(o.map((r) => r.id)); // the send failed: never marked told
    expect((await record([{ signal: "flap2", state: "amber" }])).rows.filter((r) => r.signal === "flap2").map((r) => r.change)).toEqual(["closed"]);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [o.map((r) => r.id)]);
    await elapse("flap2", 10);
    expect((await record([{ signal: "flap2", state: "red" }])).rows.filter((r) => r.signal === "flap2")).toEqual([]);
    await elapse("flap2", 21);
    expect((await record([{ signal: "flap2", state: "red" }])).rows.filter((r) => r.signal === "flap2").map((r) => r.change)).toEqual(["opened"]);
  });

  it("[C9.22] who was told is kept per change and recipient, and returned with the owed change (round 2 LOW-2)", async () => {
    type Owed = { id: number; signal: string; change: string; told: string[]; attempted_at: string | null };
    const owedOf = async (state: string) => (await svc<Owed>(`select * from public.monitor_record($1::jsonb)`, [JSON.stringify([{ signal: "told2", state }])])).rows.filter((r) => r.signal === "told2");
    let o = await owedOf("red");
    expect(o.map((r) => [r.change, r.told, r.attempted_at])).toEqual([["opened", [], null]]);
    const id = o[0]!.id;
    await markAttempted([id]);
    const tell = (change: string, to: string[]) => svc(`select public.monitor_mark_told($1, $2, $3::text[])`, [id, change, to]);
    await tell("opened", ["a@uni.edu"]);
    await tell("opened", ["a@uni.edu", "b@uni.edu"]);
    o = await owedOf("red");
    expect(o[0]!.told).toEqual(["a@uni.edu", "b@uni.edu"]);
    expect(o[0]!.attempted_at).not.toBeNull();
    await svc(`select public.monitor_mark_notified($1::bigint[], 'opened')`, [[id]]);
    o = await owedOf("green");
    expect(o.map((r) => [r.change, r.told])).toEqual([["closed", []]]);
    expect(o[0]!.attempted_at).not.toBeNull(); // the close is owed since the episode ended
    await tell("closed", ["b@uni.edu"]);
    expect((await owedOf("green"))[0]!.told).toEqual(["b@uni.edu"]);
    expect(await attempt(() => tell("sideways", ["a@uni.edu"]))).not.toBe("ok");
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [[id]]);
  });

  it("[C9.3] an episode that ended before anyone was told gets no 'back to normal'", async () => {
    await record([{ signal: "worker", state: "red" }]);
    const owed = (await record([{ signal: "worker", state: "green" }])).rows;
    expect(owed.filter((r) => r.signal === "worker")).toEqual([]);
    expect(await attempt(() => record([{ signal: "worker", state: "purple" }]))).not.toBe("ok");
    expect(await attempt(() => svc(`select public.monitor_record('{}'::jsonb)`))).not.toBe("ok");
  });
});

describe("setup problems (0100, G9 critic 3)", () => {
  it("one open problem per kind, counted again while open; resolved once found fixed; monitor_signals counts the open ones", async () => {
    const base = await signals();
    expect(base.setup_problems).toBe(0);
    expect(base.setup_problem_kinds).toEqual([]);
    await svc(`select public.setup_problem_record('course_template', 'fishdream25/alembic-private-template isn''t public')`);
    await svc(`select public.setup_problem_record('course_template', 'again')`);
    const rows = (await db.query<{ times: number; detail: string }>(`select times, detail from public.setup_problems where resolved_at is null`)).rows;
    expect(rows).toEqual([{ times: 2, detail: "again" }]);
    expect(await signals()).toMatchObject({ setup_problems: 1, setup_problem_kinds: ["course_template"] });
    expect((await svc<{ r: boolean }>(`select public.setup_problem_resolve('course_template') as r`)).rows[0]!.r).toBe(true);
    expect((await svc<{ r: boolean }>(`select public.setup_problem_resolve('course_template') as r`)).rows[0]!.r).toBe(false);
    expect((await signals()).setup_problems).toBe(0);
    // Raised again later: a new problem (the old one stays, resolved).
    await svc(`select public.setup_problem_record('course_template', repeat('x', 900))`);
    expect((await db.query<{ n: number; len: number }>(`select count(*)::int as n, max(length(detail))::int as len from public.setup_problems`)).rows[0]).toEqual({ n: 2, len: 500 });
    expect(await attempt(() => svc(`select public.setup_problem_record('Bad Kind', 'x')`))).not.toBe("ok");
    await svc(`select public.setup_problem_resolve('course_template')`);
  });

  it("only the service role records, resolves or reads them", async () => {
    const u = await seedUser(db, "setup-visitor");
    for (const [role, who] of [["anon", undefined], ["authenticated", u]] as const) {
      for (const q of [`select public.setup_problem_record('course_template', 'x')`, `select public.setup_problem_resolve('course_template')`, `select * from public.setup_problems`]) {
        expect(await attempt(() => asRole(db, role, () => db.query(q), who)), `${role}: ${q}`).not.toBe("ok");
      }
    }
    const fns = (await db.query<{ prosecdef: boolean; proconfig: string[] | null }>(
      `select prosecdef, proconfig from pg_proc where proname like 'setup\\_problem\\_%' and pronamespace = 'public'::regnamespace`)).rows;
    expect(fns).toHaveLength(2);
    for (const f of fns) { expect(f.prosecdef).toBe(true); expect(f.proconfig).toContain('search_path=""'); }
  });
});

describe("access", () => {
  it("[C9.4] only the service role calls the functions or reads the tables", async () => {
    const u = await seedUser(db, "visitor");
    for (const [role, who] of [["anon", undefined], ["authenticated", u]] as const) {
      for (const q of [`select public.monitor_signals()`, `select public.monitor_liveness()`, `select public.monitor_heartbeat('x')`,
        `select * from public.monitor_record('[]'::jsonb)`, `select public.monitor_mark_notified('{1}'::bigint[], 'opened')`,
        `select * from public.monitor_operators()`, `select public.monitor_mark_told(1, 'opened', '{x}'::text[])`, `select * from public.monitor_alerts`, `select * from public.worker_heartbeats`,
        `insert into public.worker_heartbeats (worker) values ('evil')`]) {
        expect(await attempt(() => asRole(db, role, () => db.query(q), who)), `${role}: ${q}`).not.toBe("ok");
      }
    }
    // Every monitor function is SECURITY DEFINER with an empty search_path.
    const fns = (await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `select proname, prosecdef, proconfig from pg_proc where proname like 'monitor\\_%' and pronamespace = 'public'::regnamespace`)).rows;
    expect(fns).toHaveLength(7);
    for (const f of fns) { expect(f.prosecdef).toBe(true); expect(f.proconfig).toContain('search_path=""'); }
  });

  it("[C9.4] operators are admins with an address who aren't suspended", async () => {
    const a = await seedUser(db, "op1");
    const b = await seedUser(db, "op2");
    const c = await seedUser(db, "op3");
    await db.query(`update public.profiles set is_admin = true where id = any($1::uuid[])`, [[a, b, c]]);
    await db.query(`update auth.users set email = 'op1@uni.edu' where id = $1`, [a]);
    await db.query(`update auth.users set email = 'op2@uni.edu', banned_until = now() + interval '1 day' where id = $1`, [b]);
    await db.query(`update auth.users set email = 'owner@uni.edu' where id = $1`, [owner]); // not an admin
    expect((await svc<{ email: string }>(`select email from public.monitor_operators()`)).rows.map((r) => r.email)).toEqual(["op1@uni.edu"]);
  });
});

describe("at size", () => {
  it("[C9.12] the holds and pushes signals start from the open holds and the failing pushes, by index (audit M2, L6)", async () => {
    await db.query(`insert into public.ledger_accounts (id, kind) values ('00000000-0000-0000-0000-0000000000c9', 'cohort-pool')`);
    await db.query(`insert into public.ai_jobs (id, payer_account_id, kind, status, created_at)
      select md5('c9j'||g)::uuid, '00000000-0000-0000-0000-0000000000c9', 'request', case when g <= 5 then 'running' else 'done' end, now() - interval '3 hours'
        from generate_series(1, 20000) g`);
    await db.query(`insert into public.holds (job_id, account_id, status, margin)
      select md5('c9j'||g)::uuid, '00000000-0000-0000-0000-0000000000c9', case when g <= 5 then 'open' else 'released' end, 0 from generate_series(1, 20000) g`);
    await db.query(`insert into public.ledger_entries (account_id, kind, amount, job_id, idempotency_key, created_at)
      select '00000000-0000-0000-0000-0000000000c9', 'capture', 1, md5('c9j'||(g % 20000 + 1))::uuid, 'c9i'||g, now() - interval '2 hours' from generate_series(1, 80000) g`);
    await db.query(`insert into public.github_events (delivery_id, event, processed_at) select 'c9e'||g, 'push', now() - interval '2 days' from generate_series(1, 20000) g`);
    await db.query(`analyze`);
    const before = await signals();
    const body = (await db.query<{ prosrc: string }>(`select prosrc from pg_proc where proname = 'monitor_signals'`)).rows[0]!.prosrc
      .replace(/p_agent_limit/g, "interval '45 minutes'").replace(/p_hold_idle/g, "interval '1 hour'");
    const plan = (await db.query<{ "QUERY PLAN": string }>(`explain ${body}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
    for (const t of ["ledger_entries", "ai_jobs", "holds", "github_events"]) expect(plan, plan).not.toMatch(new RegExp(`Seq Scan on ${t}\\b`));
    // The 5 running jobs idle 2 hours (by their last entry) are the sweep's to release, with the 2 missed earlier.
    expect(before.orphan_holds).toBe(7);
    expect(before.orphan_hold_oldest_s).toBeGreaterThanOrEqual(2 * 3600 - 5);
    expect(before.orphan_hold_oldest_s).toBeLessThan(2 * 3600 + 60);
  }, 300_000);
});
