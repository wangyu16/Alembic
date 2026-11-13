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
      publish_failed_24h: 0, agent_overdue: 0, orphan_holds: 0 });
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

  it("[C9.2] GitHub pushes: failing now, or given up within the hour", async () => {
    await db.query(`insert into public.github_events (delivery_id, event, attempts, last_error, processed_at, received_at) values
      ('d1', 'push', 2, 'boom', null, now()),
      ('d2', 'push', 8, 'boom', now() - interval '10 minutes', now() - interval '2 hours'),
      ('d3', 'push', 8, 'boom', now() - interval '3 hours', now() - interval '4 hours'),
      ('d4', 'push', 0, null, null, now())`);
    expect((await signals()).github_failed_1h).toBe(2);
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
  });
});

describe("monitor_record (episodes)", () => {
  it("[C9.3] red opens once, amber keeps it, green closes it; owed emails stay owed until marked", async () => {
    let owed = (await record([{ signal: "save_queue", state: "red", value: "3 waiting" }, { signal: "publish", state: "amber" }])).rows;
    expect(owed.map((r) => [r.signal, r.change, r.open_value])).toEqual([["save_queue", "opened", "3 waiting"]]);
    // Still owed (the email failed): returned again, no second episode.
    owed = (await record([{ signal: "save_queue", state: "red" }])).rows;
    expect(owed).toHaveLength(1);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'opened')`, [[owed[0]!.id]]);
    expect((await record([{ signal: "save_queue", state: "red" }])).rows).toHaveLength(0);
    expect((await record([{ signal: "save_queue", state: "amber" }])).rows).toHaveLength(0);
    owed = (await record([{ signal: "save_queue", state: "green" }])).rows;
    expect(owed.map((r) => [r.signal, r.change])).toEqual([["save_queue", "closed"]]);
    await svc(`select public.monitor_mark_notified($1::bigint[], 'closed')`, [[owed[0]!.id]]);
    expect((await record([{ signal: "save_queue", state: "green" }])).rows).toHaveLength(0);
    // Red again: a new episode.
    expect((await record([{ signal: "save_queue", state: "red" }])).rows.map((r) => r.change)).toEqual(["opened"]);
    expect((await db.query(`select 1 from public.monitor_alerts where signal = 'save_queue'`)).rows).toHaveLength(2);
  });

  it("[C9.3] an episode that ended before anyone was told gets no 'back to normal'", async () => {
    await record([{ signal: "worker", state: "red" }]);
    const owed = (await record([{ signal: "worker", state: "green" }])).rows;
    expect(owed.filter((r) => r.signal === "worker")).toEqual([]);
    expect(await attempt(() => record([{ signal: "worker", state: "purple" }]))).not.toBe("ok");
    expect(await attempt(() => svc(`select public.monitor_record('{}'::jsonb)`))).not.toBe("ok");
  });
});

describe("access", () => {
  it("[C9.4] only the service role calls the functions or reads the tables", async () => {
    const u = await seedUser(db, "visitor");
    for (const [role, who] of [["anon", undefined], ["authenticated", u]] as const) {
      for (const q of [`select public.monitor_signals()`, `select public.monitor_liveness()`, `select public.monitor_heartbeat('x')`,
        `select * from public.monitor_record('[]'::jsonb)`, `select public.monitor_mark_notified('{1}'::bigint[], 'opened')`,
        `select * from public.monitor_operators()`, `select * from public.monitor_alerts`, `select * from public.worker_heartbeats`,
        `insert into public.worker_heartbeats (worker) values ('evil')`]) {
        expect(await attempt(() => asRole(db, role, () => db.query(q), who)), `${role}: ${q}`).not.toBe("ok");
      }
    }
    // Every monitor function is SECURITY DEFINER with an empty search_path.
    const fns = (await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `select proname, prosecdef, proconfig from pg_proc where proname like 'monitor\\_%' and pronamespace = 'public'::regnamespace`)).rows;
    expect(fns).toHaveLength(6);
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
