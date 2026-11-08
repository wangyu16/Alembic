/**
 * A resting sandbox (found live 2026-11-08: instabox's 409 machine_cooldown for 74 minutes; the waiting job was
 * checked every few seconds and then failed as "past its time limit"). On real Postgres (PGlite, every migration),
 * with a stand-in provider that answers "cooling down until <time>" like instabox: the request waits without its time
 * running and without anything being sent meanwhile, the person reads it plainly, it starts once the sandbox wakes,
 * and it ends cleanly, uncharged, past the bound.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { orchestratorPass, REST_LIMITS, restingFrom, SandboxResting, type SandboxExec, type SqlClient } from "@alembic/package-ops";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let sql: SqlClient;
let co: string, pkg: string;
const KEY = { kid: "a1", secret: new Uint8Array(32).fill(5) };
let wakeAt: Date | null = null; // the provider rests until then (null: awake)
let restLaunchOnly = false;     // rests only for the launch (it went to sleep mid-start)
const calls: string[] = [];
const report = (code: string) => `BEGIN\n${code}\n---\n\n---\n\nEND\n`;
const cooldown = () => restingFrom(409, JSON.stringify({ error: "machine_cooldown", message: `The free plan is cooling it down; it can wake again at ${wakeAt!.toISOString().replace(/\.\d+Z$/, "Z")}.` }))!;
const sandbox: SandboxExec = {
  ref: "instabox:m_rest",
  async exec({ cmd }) {
    calls.push(cmd.slice(0, 40));
    if (wakeAt && (!restLaunchOnly || cmd.includes("echo started"))) throw cooldown();
    if (/\/jobs\/aj-[a-z0-9]{12}\/exit\.code/.test(cmd)) return { exitCode: 0, stdout: report("running"), stderr: "" };
    return { exitCode: 0, stdout: cmd.includes("echo started") ? "started\n" : "ok\n", stderr: "" };
  },
};
const cfg = () => ({ sql, sandbox, keys: [KEY], host: "https://alembic-test.orz.how", models: ["claude-sonnet-5"], maxMinutes: 30, holder: "w1" });
const job = (id: string, queuedMinutesAgo = 0) =>
  db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, started_at)
            values ($1, 'as-rrrrrrrrrrrr', $2, $3, 'invoker', 'check chapter 6', 'starting', 40, now() - make_interval(mins => $4))`, [id, pkg, co, queuedMinutesAgo]);
const row = async (id: string) => (await db.query<Record<string, unknown>>(`select *, extract(epoch from now() - started_at) / 60 as minutes from public.agent_jobs where id = $1`, [id])).rows[0]!;
const box = async () => (await db.query<{ resting_until: string | null; rest_attempts: number; rest_started_at: string | null }>(`select resting_until::text, rest_attempts, rest_started_at::text from public.agent_sandboxes where ref = 'instabox:m_rest'`)).rows[0]!;
const said = async (id: string) => (await db.query<{ text: string }>(`select payload->>'text' as text from public.agent_session_events where job_id = $1 and kind = 'progress' order by seq`, [id])).rows.map((r) => r.text);
const wakeNow = () => db.query(`update public.agent_sandboxes set resting_until = now() - interval '1 second' where ref = 'instabox:m_rest'`);
const clearJobs = () => db.query(`update public.agent_jobs set status = 'cancelled', ended_at = now() where package_id = $1 and status in ('starting', 'running')`, [pkg]);

beforeAll(async () => {
  db = await freshDatabase();
  sql = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
  const owner = await seedUser(db, "owner");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, co]);
  await db.query(`select public.ledger_grant($1, $2, 900, null, 'test')`, [owner, co]);
  await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ('instabox:m_rest', repeat('b', 64), 1)`);
  await db.query(`insert into public.agent_sessions (id, package_id) values ('as-rrrrrrrrrrrr', $1)`, [pkg]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("reading the provider's answer", () => {
  it("instabox's cooldown (with its wake time), a Retry-After, and ordinary failures told apart", () => {
    const now = new Date("2026-11-08T07:00:00Z");
    const r = restingFrom(409, '{"error":"machine_cooldown","message":"it can wake again at 2026-11-08T07:58:16Z"}', null, now);
    expect(r).toBeInstanceOf(SandboxResting);
    expect(r!.until!.toISOString()).toBe("2026-11-08T07:58:16.000Z");
    // The time the provider says it wakes, before any other time in the body; never past the bound.
    expect(restingFrom(409, "cooling down since 2026-11-08T06:00:00Z; it can wake again at 2026-11-08T07:58:16Z", null, now)!.until!.toISOString()).toBe("2026-11-08T07:58:16.000Z");
    expect(restingFrom(409, "cooldown; wake again at 2099-01-01T00:00:00Z", null, now)!.until!.toISOString()).toBe("2026-11-08T09:00:00.000Z");
    // /wake's bare 429 with a Retry-After isn't a rest; with a cooldown word it is.
    expect(restingFrom(429, "slow", "60", now, { needWords: true })).toBeNull();
    expect(restingFrom(429, "slow down", "120", now)!.until!.toISOString()).toBe("2026-11-08T07:02:00.000Z");
    expect(restingFrom(409, '{"error":"conflict"}')).toBeNull();
    expect(restingFrom(500, "machine_cooldown until 2026-11-08T07:58:16Z")).toBeNull();
    expect(restingFrom(503, "cooling down")!.until).toBeNull();
  });
});

describe("a resting sandbox (live 2026-11-08)", () => {
  it("the request waits: not started, nothing held, its time not running; the person reads plainly when it starts", async () => {
    await job("aj-rest00000001");
    wakeAt = new Date(Date.now() + 74 * 60_000);
    const r = await orchestratorPass(cfg());
    expect(r.started).toBeNull();
    const j = await row("aj-rest00000001");
    expect(j["status"]).toBe("starting");
    expect(j["ai_job_id"]).toBeNull(); // no hold, no key: nothing charged
    expect(new Date((await box()).resting_until!).getTime()).toBeGreaterThanOrEqual(wakeAt.getTime() - 1000);
    expect(await said("aj-rest00000001")).toEqual(["The assistant's computer is resting; your request starts in about 74 minutes. Nothing is charged while it waits."]);
  });

  it("while it rests nothing is sent to it, and the person is told once", async () => {
    calls.length = 0;
    for (let k = 0; k < 5; k++) await orchestratorPass(cfg());
    expect(calls).toEqual([]);
    expect(await said("aj-rest00000001")).toHaveLength(1);
  });

  it("in the person's own time zone when Alembic knows it: \"resting until 7:58 AM\"", async () => {
    await db.query(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, time_zone) values ($1, 'https://push.example/x', $2, $3, 'America/Chicago')`,
      [co, "B".repeat(87), "A".repeat(22)]);
    await wakeNow();
    wakeAt = new Date(Date.now() + 30 * 60_000);
    await orchestratorPass(cfg()); // the wake time came: one try, still resting
    const texts = await said("aj-rest00000001");
    expect(texts.at(-1)).toMatch(/^The assistant's computer is resting until \d{1,2}:\d{2} [AP]M; your request starts then\. Nothing is charged while it waits\.$/);
    expect((await box()).rest_attempts).toBe(2);
  });

  it("it starts once the sandbox wakes, and the rest is cleared", async () => {
    wakeAt = null;
    await wakeNow();
    const r = await orchestratorPass(cfg());
    expect(r.started).toBe("aj-rest00000001");
    expect((await row("aj-rest00000001"))["status"]).toBe("running");
    expect(await box()).toMatchObject({ resting_until: null, rest_attempts: 0, rest_started_at: null });
  });

  it("a running job's time limit waits while the sandbox rests (no \"past its time limit\" for the rest)", async () => {
    // Running for 20 minutes, then the sandbox rested for 40: without the rest moved on it would be 60 minutes in.
    wakeAt = new Date(Date.now() + 60_000);
    await orchestratorPass(cfg()); // the check meets the rest
    expect((await row("aj-rest00000001"))["status"]).toBe("running");
    expect((await said("aj-rest00000001")).at(-1)).toMatch(/your request goes on then, and its time limit waits too\.$/);
    await db.query(`update public.agent_jobs set started_at = now() - interval '60 minutes' where id = 'aj-rest00000001'`);
    await db.query(`update public.agent_sandboxes set rest_started_at = now() - interval '40 minutes' where ref = 'instabox:m_rest'`);
    wakeAt = null;
    await wakeNow();
    await orchestratorPass(cfg());
    const j = await row("aj-rest00000001");
    expect(j["status"]).toBe("running"); // not ended as overdue
    expect(Number(j["minutes"])).toBeGreaterThan(19);
    expect(Number(j["minutes"])).toBeLessThan(22);
    await clearJobs();
  });

  it("asleep mid-start: the request goes back to waiting and its hold is released (nothing charged, no failure)", async () => {
    await job("aj-rest00000002");
    const openHolds = async () => (await db.query<{ n: number }>(`select count(*)::int as n from public.holds h join public.ai_jobs a on a.id = h.job_id where a.package_id = $1 and h.status = 'open'`, [pkg])).rows[0]!.n;
    const before = await openHolds();
    restLaunchOnly = true;
    wakeAt = new Date(Date.now() + 10 * 60_000);
    await orchestratorPass(cfg());
    const j = await row("aj-rest00000002");
    expect(j).toMatchObject({ status: "starting", ai_job_id: null, course_user: null });
    expect(await openHolds()).toBe(before); // the hold taken for the start was released
    restLaunchOnly = false;
    await clearJobs();
  });

  it("past the bound it ends cleanly as \"couldn't start\", uncharged; also after too many tries still resting", async () => {
    await db.query(`update public.agent_sandboxes set resting_until = null, rest_attempts = 0, rest_started_at = null where ref = 'instabox:m_rest'`);
    await job("aj-rest00000003", 150); // asked 2.5 hours ago: its normal wait in the queue doesn't count
    wakeAt = new Date(Date.now() + 30 * 60_000);
    await orchestratorPass(cfg()); // the rest begins: it waits
    expect((await row("aj-rest00000003"))["status"]).toBe("starting");
    // Two hours and more of rest since it began (its wait counts from the rest, not from when it was asked).
    await db.query(`update public.agent_sandboxes set rest_since = now() - interval '121 minutes' where ref = 'instabox:m_rest'`);
    await orchestratorPass(cfg());
    const j = await row("aj-rest00000003");
    expect(j).toMatchObject({ status: "failed", summary: "The assistant's computer couldn't start in time, so your request didn't run. Nothing was charged. Please ask again later." });
    expect(Number(j["spent_credits"])).toBe(0);
    expect(j["ai_job_id"]).toBeNull();

    await job("aj-rest00000004");
    await db.query(`update public.agent_sandboxes set rest_attempts = $1 where ref = 'instabox:m_rest'`, [REST_LIMITS.attempts]);
    await wakeNow();
    wakeAt = new Date(Date.now() + 5 * 60_000);
    await orchestratorPass(cfg()); // one more try, still resting: too many
    expect((await row("aj-rest00000004"))["status"]).toBe("failed");
  });

  it("stopped during the rest: ended at once with no call to the sandbox; its processes are cleaned up when it answers", async () => {
    await db.query(`update public.agent_sandboxes set resting_until = null, rest_attempts = 0, rest_started_at = null, rest_since = null where ref = 'instabox:m_rest'`);
    await db.query(`update public.agent_jobs set status = 'cancelled', ended_at = coalesce(ended_at, now()) where package_id = $1 and status in ('starting', 'running')`, [pkg]);
    wakeAt = null;
    await job("aj-rest00000005");
    expect((await orchestratorPass(cfg())).started).toBe("aj-rest00000005");
    wakeAt = new Date(Date.now() + 20 * 60_000);
    await orchestratorPass(cfg()); // resting now
    await db.query(`update public.agent_jobs set status = 'cancelled', summary = 'Stopped by a person.' where id = 'aj-rest00000005'`); // Stop
    calls.length = 0;
    await orchestratorPass(cfg());
    expect(calls).toEqual([]);
    const j = await row("aj-rest00000005");
    expect(j).toMatchObject({ status: "cancelled", cleanup_pending: true });
    expect(j["ended_at"]).not.toBeNull();
    wakeAt = null;
    await wakeNow();
    await orchestratorPass(cfg());
    expect(calls.some((c) => c.startsWith("set -e"))).toBe(true);
    expect((await row("aj-rest00000005"))["cleanup_pending"]).toBe(false);
  });
});
