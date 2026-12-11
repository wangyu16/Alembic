/**
 * Audit 1 of eaa12d2 (a resting sandbox, migration 0089). Each test states what SHOULD hold; a failing test is a finding.
 * On PGlite with every migration, a stand-in instabox like the commit's own rest test.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { orchestratorPass, REST_LIMITS, restingFrom, type SandboxExec, type SqlClient } from "@alembic/package-ops";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let sql: SqlClient;
let co: string, pkg: string;
const KEY = { kid: "a1", secret: new Uint8Array(32).fill(5) };
const REF = "instabox:m_audit";
let wakeAt: Date | null = null;
let restBody: (() => string) | null = null;
const report = (code: string) => `BEGIN\n${code}\n---\n\n---\n\nEND\n`;
const sandbox: SandboxExec = {
  ref: REF,
  async exec({ cmd }) {
    if (restBody) throw restingFrom(409, restBody())!;
    if (wakeAt) throw restingFrom(409, JSON.stringify({ error: "machine_cooldown", message: `it can wake again at ${wakeAt.toISOString().replace(/\.\d+Z$/, "Z")}` }))!;
    if (/\/jobs\/aj-[a-z0-9]{12}\/exit\.code/.test(cmd)) return { exitCode: 0, stdout: report("running"), stderr: "" };
    return { exitCode: 0, stdout: cmd.includes("echo started") ? "started\n" : "ok\n", stderr: "" };
  },
};
let hook: ((text: string) => Promise<void>) | null = null;
const cfg = () => ({ sql, sandbox, keys: [KEY], host: "https://alembic-test.orz.how", models: ["claude-haiku-5-5"], maxMinutes: 30, holder: "w1" });
const job = (id: string, queuedMinutesAgo = 0) =>
  db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, started_at)
            values ($1, 'as-aaaaaaaaaaaa', $2, $3, 'invoker', 'check chapter 6', 'starting', 40, now() - make_interval(mins => $4))`, [id, pkg, co, queuedMinutesAgo]);
const row = async (id: string) => (await db.query<Record<string, unknown>>(`select *, extract(epoch from now() - started_at) / 60 as minutes from public.agent_jobs where id = $1`, [id])).rows[0]!;
const box = async () => (await db.query<{ resting_until: string | null; rest_attempts: number }>(`select resting_until::text, rest_attempts from public.agent_sandboxes where ref = $1`, [REF])).rows[0]!;
const wakeNow = () => db.query(`update public.agent_sandboxes set resting_until = now() - interval '1 second' where ref = $1`, [REF]);

beforeAll(async () => {
  db = await freshDatabase();
  sql = {
    query: async (text: string, params?: unknown[]) => {
      const rows = (await db.query(text, params ?? [])).rows as never[];
      if (hook) await hook(text);
      return { rows };
    },
  };
  const owner = await seedUser(db, "owner");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, co]);
  await db.query(`select public.ledger_grant($1, $2, 900, null, 'test')`, [owner, co]);
  await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ($1, repeat('c', 64), 1)`, [REF]);
  await db.query(`insert into public.agent_sessions (id, package_id) values ('as-aaaaaaaaaaaa', $1)`, [pkg]);
}, 240_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  wakeAt = null; restBody = null; hook = null;
  await db.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), settled_at = now() where package_id = $1 and (status in ('starting', 'running') or settled_at is null)`, [pkg]);
  await db.query(`update public.agent_sandboxes set resting_until = null, rest_attempts = 0, rest_started_at = null, lease_holder = null, lease_until = null where ref = $1`, [REF]);
  await db.query(`update public.agent_sessions set state = 'idle' where id = 'as-aaaaaaaaaaaa'`);
});

describe("audit1: the wake time a provider names is bounded", () => {
  it("[M1] a far-future wake time in the body ('wake again at 2099-…') is not taken as is", () => {
    const now = new Date();
    const r = restingFrom(409, '{"error":"machine_cooldown","message":"it can wake again at 2099-01-01T00:00:00Z"}', null, now)!;
    expect(r.until!.getTime()).toBeLessThanOrEqual(now.getTime() + 24 * 60 * 60_000);
    const ra = restingFrom(429, "rate limit", String(10 * 365 * 24 * 3600), now)!;
    expect(ra.until!.getTime()).toBeLessThanOrEqual(now.getTime() + 24 * 60 * 60_000);
  });

  it("[M1] …so one such answer never parks the sandbox for decades (a running job would stay 'running' and nothing would ever be tried again)", async () => {
    await job("aj-audit0000001");
    expect((await orchestratorPass(cfg())).started).toBe("aj-audit0000001");
    restBody = () => '{"error":"machine_cooldown","message":"it can wake again at 2099-01-01T00:00:00Z"}';
    await orchestratorPass(cfg());
    const until = new Date((await box()).resting_until!).getTime();
    expect(until).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60_000);
  });
});

describe("audit1: credit is released while the sandbox rests", () => {
  it("[M2] a job that ended before the rest has its hold released on time (settle needs no sandbox)", async () => {
    const acct = (await db.query<{ a: string }>(`select public.ledger_user_account($1::uuid)::text as a`, [co])).rows[0]!.a;
    const ai = (await db.query<{ id: string }>(`insert into public.ai_jobs (package_id, payer_account_id, invoker_id, kind) values ($1, $2::uuid, $3::uuid, 'request') returning id::text`, [pkg, acct, co])).rows[0]!.id;
    await db.query(`select public.ledger_hold($1::uuid, $2::uuid, 40::numeric)`, [co, ai]);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, ai_job_id, ended_at)
                    values ('aj-audit0000002', 'as-aaaaaaaaaaaa', $1, $2, 'invoker', 't', 'done', 40, $3::uuid, now() - interval '12 minutes')`, [pkg, co, ai]);
    await db.query(`update public.agent_sandboxes set resting_until = now() + interval '90 minutes', rest_attempts = 1, rest_started_at = now() where ref = $1`, [REF]);
    await orchestratorPass(cfg());
    const h = (await db.query<{ status: string }>(`select status from public.holds where job_id = $1::uuid`, [ai])).rows[0]!;
    expect(h.status).toBe("released");
  });
});

describe("audit1: tries left over from an old rest", () => {
  it("[M3] a new request meeting a NEW rest is not failed at once because of tries counted days ago", async () => {
    // An earlier rest ended with no job left to try the sandbox: its tries were never cleared.
    await db.query(`update public.agent_sandboxes set resting_until = now() - interval '3 days', rest_attempts = $2, rest_started_at = null where ref = $1`, [REF, REST_LIMITS.attempts + 1]);
    await orchestratorPass(cfg()); // nothing waiting, nothing running: nothing is sent, nothing is cleared
    await job("aj-audit0000003");
    wakeAt = new Date(Date.now() + 10 * 60_000); // today's cooldown: 10 minutes
    await orchestratorPass(cfg());
    const j = await row("aj-audit0000003");
    expect(j["status"]).toBe("starting"); // one try, 0 minutes waited: it should wait the 10 minutes, not end
  });
});

describe("audit1: a running job 'goes on' after the rest", () => {
  it("[M4] after a 40-minute rest its clock is moved on, but its AI key (minted for 40 minutes) has expired: it can't go on", async () => {
    await job("aj-audit0000004");
    expect((await orchestratorPass(cfg())).started).toBe("aj-audit0000004");
    const ai = (await row("aj-audit0000004"))["ai_job_id"] as string;
    wakeAt = new Date(Date.now() + 60_000);
    await orchestratorPass(cfg()); // the check meets the rest; the person reads "your request goes on then, and its time limit waits too."
    // Time passes: it ran 20 minutes, then the sandbox rested 40 (the key was minted 60 minutes ago for 40).
    await db.query(`update public.agent_jobs set started_at = now() - interval '60 minutes' where id = 'aj-audit0000004'`);
    await db.query(`update public.gateway_keys set expires_at = now() - interval '20 minutes' where job_id = $1::uuid`, [ai]);
    await db.query(`update public.agent_sandboxes set rest_started_at = now() - interval '40 minutes' where ref = $1`, [REF]);
    wakeAt = null;
    await wakeNow();
    await orchestratorPass(cfg());
    expect((await row("aj-audit0000004"))["status"]).toBe("running"); // the clock moved on…
    const live = (await db.query<{ n: number }>(`select count(*)::int as n from public.gateway_key_check((select key_hash from public.gateway_keys where job_id = $1::uuid limit 1))`, [ai])).rows[0]!.n;
    expect(live).toBe(1); // …but the key didn't: every AI call of the "going on" job is refused
  });
});

describe("audit1: ending a waiting request during a rest", () => {
  it("[L1] a request the person stopped meanwhile stays 'stopped', not overwritten as 'failed'", async () => {
    await job("aj-audit0000005", 150); // asked 2.5 hours ago: past the bound
    await db.query(`update public.agent_sandboxes set resting_until = now() + interval '30 minutes', rest_attempts = 1, rest_started_at = now() where ref = $1`, [REF]);
    hook = async (text) => {
      // The pass's read of the waiting list (a session bound to this box, none, or a retired one: PLACEABLE_HERE).
      if (text.includes("j.status = 'starting' and (s.sandbox_ref is null or s.sandbox_ref = $1 or not exists") && text.includes("s.state not like 'paused%'")) {
        hook = null; // the person presses Stop right after the pass read the waiting list
        await db.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), settled_at = now(), spent_credits = 0, summary = 'Stopped before it started.' where id = 'aj-audit0000005'`);
      }
    };
    await orchestratorPass(cfg());
    expect(hook).toBeNull(); // the Stop happened mid-pass
    expect((await row("aj-audit0000005"))["status"]).toBe("cancelled");
  });
});
