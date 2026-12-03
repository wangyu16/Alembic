/**
 * The longest single assistant job (owner 2026-12-01, migration 0110) and a job's credits from the meter, on real
 * Postgres (PGlite, every migration) with a stand-in sandbox. The time limit is the operator's (Admin → Credit), read
 * by the worker's pass when it doesn't fix one; a job keeps the limit it started with. Whatever ends a job (done,
 * failed, stopped, past its time), the credits it shows are the meter's: the gateway's recorded calls, charged to its
 * hold before the rest comes back.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { conversationLimitsUnder, CONVERSATION_LIMITS, JOB_DEADLINE_MARGIN_MINUTES, jobDeadline, jobMinutes, orchestratorPass, type SandboxExec, type SqlClient } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let sql: SqlClient;
let co: string, pkg: string;
const KEY = { kid: "a1", secret: new Uint8Array(32).fill(5) };
const report = (code: string, result = "") => `BEGIN\n${code}\n---\n${result}\n---\n\nEND\n`;
const outcome = new Map<string, string>();
const launches: string[] = [];
const sandbox: SandboxExec = {
  ref: "instabox:m_time",
  async exec({ cmd }) {
    const look = /\/jobs\/(aj-[a-z0-9]{12})\/exit\.code/.exec(cmd);
    if (look) return { exitCode: 0, stdout: outcome.get(look[1]!) ?? report("running"), stderr: "" };
    if (cmd.includes("echo started")) launches.push(cmd);
    return { exitCode: 0, stdout: cmd.includes("echo started") ? "started\n" : "ok\n", stderr: "" };
  },
};
// The worker's config: no fixed limit (the operator's setting is read each pass).
const cfg = () => ({ sql, sandbox, keys: [KEY], host: "https://alembic-test.orz.how", models: ["m"], holder: "w1" });
const job = (id: string) =>
  db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits)
            values ($1, 'as-tttttttttttt', $2, $3, 'invoker', 'Check the course', 'starting', 300)`, [id, pkg, co]);
const row = async (id: string) => (await db.query<Record<string, unknown>>(`select * from public.agent_jobs where id = $1`, [id])).rows[0]!;
const setMinutes = (n: number) => db.query(`insert into public.credit_settings (max_job_minutes) values ($1)`, [n]);
/** The meter records calls for the job; `charged`: the gateway's own charge went through (else it waits for a retry). */
async function calls(ai: string, n: number, credits: number, charged: boolean, from = 0) {
  for (let i = from; i < from + n; i++) {
    await db.query(`insert into public.gateway_usage (job_id, call_id, model, usage, usd, credits) values ($1::uuid, $2, 'm', '{}'::jsonb, 0, $3)`, [ai, `msg_${i}`, credits]);
    if (charged) {
      await db.query(`select public.ledger_capture($1::uuid, $2, $3)`, [ai, `msg_${i}`, credits]);
      await db.query(`update public.gateway_usage set captured = true where job_id = $1::uuid and call_id = $2`, [ai, `msg_${i}`]);
    }
  }
}
const ended = (id: string, minutesAgo = 12) => db.query(`update public.agent_jobs set ended_at = now() - make_interval(mins => $2) where id = $1`, [id, minutesAgo]);

beforeAll(async () => {
  db = await freshDatabase();
  sql = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
  const owner = await seedUser(db, "owner");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, co]);
  await db.query(`select public.ledger_grant($1, $2, 5000, null, 'test')`, [owner, co]);
  await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ('instabox:m_time', repeat('c', 64), 1)`);
  await db.query(`insert into public.agent_sessions (id, package_id) values ('as-tttttttttttt', $1)`, [pkg]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("[JT] the longest single assistant job (0110)", () => {
  it("[OM.3] [JT-1] 90 minutes while none is set; the newest setting is in force; the time and the credit ceiling are set apart", async () => {
    expect(await jobMinutes(sql)).toBe(90);
    await setMinutes(45);
    await setMinutes(120);
    expect(await jobMinutes(sql)).toBe(120);
    // A row that sets only the time leaves the credit ceiling as it was (300 while none), and the other way round.
    expect(Number((await db.query<{ c: string }>(`select public.max_job_credits()::text as c`)).rows[0]!.c)).toBe(300);
    await db.query(`insert into public.credit_settings (max_job_credits) values (150)`);
    expect([await jobMinutes(sql), Number((await db.query<{ c: string }>(`select public.max_job_credits()::text as c`)).rows[0]!.c)]).toEqual([120, 150]);
    // Bounds: 5–240 minutes; a row must set something; only the service role writes, anyone signed in reads.
    for (const bad of [4, 241]) await expect(setMinutes(bad)).rejects.toThrow();
    await expect(db.query(`insert into public.credit_settings (set_by) values (null)`)).rejects.toThrow();
    expect(await asRole(db, "authenticated", async () => (await db.query<{ m: number }>(`select public.max_job_minutes() as m`)).rows[0]!.m, co)).toBe(120);
    await expect(asRole(db, "authenticated", () => db.query(`insert into public.credit_settings (max_job_minutes) values (200)`), co)).rejects.toThrow();
    await setMinutes(90);
    await db.query(`insert into public.credit_settings (max_job_credits) values (300)`);
  });

  it("[OM.3] [JT-2] a job starts with the limit in force: its launch's timeout, its key's life and its recorded limit", async () => {
    await job("aj-time00000001");
    expect((await orchestratorPass(cfg())).started).toBe("aj-time00000001");
    const j = await row("aj-time00000001");
    expect(j["max_minutes"]).toBe(90);
    expect(launches.at(-1)).toContain("timeout 5400 claude -p");
    const key = (await db.query<{ m: number }>(`select extract(epoch from expires_at - now()) / 60 as m from public.gateway_keys where job_id = $1::uuid`, [j["ai_job_id"]])).rows[0]!;
    expect(Math.round(Number(key.m))).toBe(100); // its limit + the gateway's 10 minutes
  });

  it("[OM.3] [JT-3] lowering the setting never cuts short a job already running; past its own limit (+5) it is stopped", async () => {
    await setMinutes(20);
    await db.query(`update public.agent_jobs set started_at = now() - interval '60 minutes' where id = 'aj-time00000001'`);
    await orchestratorPass(cfg());
    expect((await row("aj-time00000001"))["status"]).toBe("running"); // its own 90, not the new 20
    await db.query(`update public.agent_jobs set started_at = now() - interval '96 minutes' where id = 'aj-time00000001'`);
    await orchestratorPass(cfg());
    expect([(await row("aj-time00000001"))["status"], (await row("aj-time00000001"))["summary"]]).toEqual(["failed", "Stopped: the job ran past its time limit."]);
    // The next job starts with the new limit.
    await job("aj-time00000002");
    await orchestratorPass(cfg());
    expect((await row("aj-time00000002"))["max_minutes"]).toBe(20);
    expect(launches.at(-1)).toContain("timeout 1200 claude -p");
    outcome.set("aj-time00000002", report("0", JSON.stringify({ result: "ok", is_error: false })));
    await orchestratorPass(cfg());
    await setMinutes(90);
  });

  it("[OM.3] [JT-5] the job is told its deadline: its start + its recorded limit - 3 minutes, ISO 8601 UTC, in the env file", async () => {
    await job("aj-time00000003");
    expect((await orchestratorPass(cfg())).started).toBe("aj-time00000003");
    const j = await row("aj-time00000003");
    const m = /export ALEMBIC_JOB_DEADLINE=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\\n/.exec(launches.at(-1)!);
    expect(m, "the env file's deadline line").not.toBeNull();
    const started = Number((await db.query<{ e: string }>(`select extract(epoch from started_at)::text as e from public.agent_jobs where id = 'aj-time00000003'`)).rows[0]!.e) * 1000;
    expect(Math.floor(started / 1000) * 1000 + (Number(j["max_minutes"]) - JOB_DEADLINE_MARGIN_MINUTES) * 60_000).toBe(Date.parse(m![1]!));
    expect(await jobDeadline(sql, "aj-time00000003", 30)).toBe(new Date(Math.floor(started / 1000) * 1000 + 27 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"));
    outcome.set("aj-time00000003", report("0", JSON.stringify({ result: "ok", is_error: false })));
    await orchestratorPass(cfg());
  });

  it("[OM.3] [JT-4] a conversation keeps its own limits, each capped by the longest single job", () => {
    expect(conversationLimitsUnder()).toEqual(CONVERSATION_LIMITS);
    const L = conversationLimitsUnder(90);
    expect([L.warmMinutes, L.warmWaitingMinutes, L.turnMinutes, L.idleMinutes]).toEqual([90, 60, 30, 10]);
    const S = conversationLimitsUnder(20);
    expect([S.warmMinutes, S.warmWaitingMinutes, S.turnMinutes, S.idleMinutes]).toEqual([20, 20, 20, 10]);
    expect(conversationLimitsUnder(240).warmMinutes).toBe(120); // never longer than its own
  });
});

describe("[JM] a job's credits are the meter's, however it ended (the 0-credits display)", () => {
  // Each case: the job runs, the meter records its calls (some charged by the gateway at once, some left for the retry),
  // then it ends; 11 minutes later it settles.
  const cases: Array<{ id: string; how: string; end: () => Promise<void>; status: string }> = [
    { id: "aj-meter0000001", how: "done", status: "done", end: async () => { outcome.set("aj-meter0000001", report("0", JSON.stringify({ result: "Checked.", is_error: false }))); await orchestratorPass(cfg()); } },
    { id: "aj-meter0000002", how: "killed by its own timeout (exit 124)", status: "failed", end: async () => { outcome.set("aj-meter0000002", report("124")); await orchestratorPass(cfg()); } },
    { id: "aj-meter0000003", how: "stopped by a person", status: "cancelled", end: async () => { await db.query(`update public.agent_jobs set status = 'cancelled' where id = 'aj-meter0000003'`); await orchestratorPass(cfg()); } },
    { id: "aj-meter0000004", how: "past its time limit", status: "failed", end: async () => { await db.query(`update public.agent_jobs set started_at = now() - interval '2 hours' where id = 'aj-meter0000004'`); await orchestratorPass(cfg()); } },
  ];
  it("[OM.4] [JM-1] done, failed (its own timeout), stopped, past its time: spent = the metered 30.02 credits (66 calls), all of it charged, the rest given back, no debt", async () => {
    for (const c of cases) {
      await job(c.id);
      await orchestratorPass(cfg());
      const ai = String((await row(c.id))["ai_job_id"]);
      expect(ai).toMatch(/^[0-9a-f-]{36}$/);
      await calls(ai, 40, 0.455, true);
      await calls(ai, 26, (30.02 - 40 * 0.455) / 26, false, 40); // the gateway's charge failed for these: waiting for the retry
      const metered = Number((await db.query<{ s: string }>(`select sum(credits)::text as s from public.gateway_usage where job_id = $1::uuid`, [ai])).rows[0]!.s);
      await c.end();
      expect((await row(c.id))["status"], c.how).toBe(c.status);
      await ended(c.id);
      await orchestratorPass(cfg());
      const j = await row(c.id);
      expect(j["settled_at"]).not.toBeNull();
      expect(Number(j["spent_credits"])).toBeCloseTo(metered, 3);
      expect(Number(j["spent_credits"])).toBeGreaterThan(30);
      const h = (await db.query<{ status: string; drawn: string; captured: string }>(`select status, drawn::text, captured::text from public.holds where job_id = $1::uuid`, [ai])).rows[0]!;
      expect(h.status).toBe("released");
      expect(Number(h.captured)).toBeCloseTo(metered, 3);
      expect((await db.query(`select 1 from public.gateway_usage where job_id = $1::uuid and not captured`, [ai])).rows).toHaveLength(0);
      const e = (await db.query<{ kind: string; amount: string }>(`select kind, amount::text from public.ledger_entries where job_id = $1::uuid`, [ai])).rows;
      expect(e.filter((x) => x.kind === "overrun")).toHaveLength(0);
      expect(Number(e.find((x) => x.kind === "release")!.amount)).toBeCloseTo(Number(h.drawn) - metered, 3);
      expect(Number((await db.query<{ d: string }>(`select debt::text as d from public.ledger_accounts where kind = 'user' and user_id = $1::uuid`, [co])).rows[0]!.d)).toBe(0);
    }
  }, 300_000);
});
