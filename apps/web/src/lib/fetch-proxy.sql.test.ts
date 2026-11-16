/**
 * The fetch proxy's database half and its wiring (C6; agent-runtime-v3 §23) on real Postgres (PGlite, every
 * migration): a job's fetch key minted and sealed when it starts, its policy assembled from data, the key bound to the
 * running job and revoked at its end, the rate and quota under a lock, the log without bodies, and the sandbox side
 * that opens only its own job's key.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { fetchKeyHash, fetchPolicyForJob, fetchSealId, HARNESS_GUIDE, mintFetchKey, openForJob, orchestratorPass, sandboxKeyHash, sealForJob, type SandboxExec, type SqlClient } from "@alembic/package-ops";
import { AGENT_TOOL_IDS, assembleFetchPolicy, CORE_AGENT_TOOLS } from "@alembic/package-contract";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/rate-limit-server", () => ({ checkUserRateLimit: async () => ({ ok: true }), checkPackageRateLimit: async () => ({ ok: true }) }));
let db: PGlite;
vi.mock("@/lib/db", () => ({
  directDb: () => ({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows }) }),
}));
vi.mock("@/lib/course-v3", () => ({ courseRepo: async () => { throw new Error("not used"); } }));

const KEY = { kid: "f1", secret: new Uint8Array(32).fill(7) };
process.env["ALEMBIC_AGENT_KEYS"] = `f1:${Buffer.from(KEY.secret).toString("base64")}`;
const { sandboxFetchKey } = await import("./agent-endpoint");
const { queueAssistantJob } = await import("./assistant-jobs");

let sql: SqlClient;
let owner: string, co: string, pkg: string, pkg2: string;
const ran: string[] = [];
const outcome = new Map<string, string>();
const sandbox: SandboxExec = {
  ref: "instabox:m_fetch",
  async exec({ cmd }) {
    ran.push(cmd);
    const look = /\/jobs\/(aj-[a-z0-9]{12})\/exit\.code/.exec(cmd);
    if (look) return { exitCode: 0, stdout: outcome.get(look[1]!) ?? "BEGIN\nrunning\n---\n\n---\n\nEND\n", stderr: "" };
    return { exitCode: 0, stdout: cmd.includes("echo started") ? "started\n" : "ok\n", stderr: "" };
  },
};
const cfg = () => ({ sql, sandbox, keys: [KEY], host: "https://alembic-test.orz.how", models: ["claude-haiku-5-5"], maxMinutes: 30, holder: "w1", fetchLimits: { perMinute: 3 } });
const row = async (id: string) => (await db.query<Record<string, unknown>>(`select * from public.agent_jobs where id = $1`, [id])).rows[0]!;
const begin = async (token: string) => (await db.query<{ log_id: number | null; job_id: string; policy: Record<string, unknown>; refused: string | null }>(`select * from public.fetch_begin($1)`, [fetchKeyHash(token)])).rows;

beforeAll(async () => {
  db = await freshDatabase();
  sql = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
  owner = await seedUser(db, "owner");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  pkg2 = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author'), ($3, $2, 'co-author')`, [pkg, co, pkg2]);
  await db.query(`select public.ledger_grant($1, $2, 900, null, 'test')`, [owner, co]);
  await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ('instabox:m_fetch', repeat('a', 64), 1)`);
  await db.query(`insert into public.agent_sessions (id, package_id) values ('as-ffffffffffff', $1), ('as-eeeeeeeeeeee', $2)`, [pkg, pkg2]);
  // Data the policy comes from: a course rule, another course's rule, and the course's own link sources.
  await db.query(`insert into public.fetch_hosts (host, rule, scope) values ('openstax.org', 'allow', $1), ('elsewhere.example', 'allow', $2)`, [`course:${pkg}`, `course:${pkg2}`]);
  await db.query(`insert into public.sources (id, package_id, uploader_id, title, kind, ai_allowed, shared_with_course) values
    ('src_aaaaaaaaaaaaaaaaaaaaaaaaaa', $1, $2, 'NIST WebBook — https://webbook.nist.gov/chemistry/', 'link', true, false),
    ('src_bbbbbbbbbbbbbbbbbbbbbbbbbb', $1, $3, 'Owner notes — https://private-notes.example/x', 'link', true, false),
    ('src_cccccccccccccccccccccccccc', $1, $2, 'No AI — https://no-ai.example/', 'link', false, true)`, [pkg, co, owner]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("the fetch proxy's keys, policy and log (C6)", () => {
  it("[C6.7] a starting job gets a fetch key sealed for the server, its policy assembled from data; the sandbox never sees the key; the assistant is told about `alembic fetch`", async () => {
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ('aj-f00000000001', 'as-ffffffffffff', $1, $2, 'invoker', 'read about gases', 'starting', 50)`, [pkg, co]);
    expect((await orchestratorPass(cfg())).started).toBe("aj-f00000000001");
    const j = await row("aj-f00000000001");
    const sealed = String(j["fetch_key_sealed"]);
    const token = openForJob(sealed, fetchSealId("aj-f00000000001"), [KEY])!;
    expect(token).toMatch(/^afk_[A-Za-z0-9_-]{43}$/);
    expect(openForJob(sealed, "aj-f00000000001", [KEY])).toBeNull(); // never interchangeable with the gateway key's seal
    expect(openForJob(String(j["gateway_key_sealed"]), fetchSealId("aj-f00000000001"), [KEY])).toBeNull();
    const [b] = await begin(token);
    expect(b!.job_id).toBe("aj-f00000000001");
    expect(b!.policy["allow"]).toEqual(["openstax.org", "wikipedia.org"]); // the operator's default and this course's rule, not another course's
    expect(b!.policy["allowPages"]).toEqual(["webbook.nist.gov/chemistry/"]); // the asker's own AI-allowed link, its page only; not another's private one, not a no-AI one
    expect(b!.policy["deny"]).toEqual(["alembic-test.orz.how", "orz.how", "supabase.co"]);
    expect((b!.policy["limits"] as Record<string, unknown>)["perMinute"]).toBe(3); // the operator's override
    expect(ran.join("\n")).not.toMatch(/afk_[A-Za-z0-9_-]{20}/);
    const launch = ran.find((c) => c.includes("echo started"))!;
    expect(launch).toContain("alembic fetch <url>");
    expect(HARNESS_GUIDE).toContain("`alembic fetch <url>`");
    expect(ran.some((c) => c.includes(`fetch)   curl`) && c.includes(`"$ALEMBIC_HOST/api/agent/fetch"`))).toBe(true); // a subcommand of the one tool
  });

  it("[C6.6] the rate per job and minute and the quota per job hold (refused attempts count); the log keeps no body", async () => {
    const token = openForJob(String((await row("aj-f00000000001"))["fetch_key_sealed"]), fetchSealId("aj-f00000000001"), [KEY])!;
    // The first begin above counted; two more fit in the minute, the fourth is refused and not logged.
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) ids.push(Number((await begin(token))[0]!.log_id));
    expect((await begin(token))[0]).toMatchObject({ log_id: null, refused: "rate" });
    await db.query(`select public.fetch_end($1, 'https://en.wikipedia.org/wiki/Gas', 200, 1234, 'ok')`, [ids[0]]);
    await db.query(`select public.fetch_end($1, 'https://en.wikipedia.org/wiki/Gas', 500, 99, 'again')`, [ids[0]]); // ended once only
    expect((await db.query(`select url, status, bytes, outcome from public.fetch_log where id = $1`, [ids[0]])).rows[0]).toEqual({ url: "https://en.wikipedia.org/wiki/Gas", status: 200, bytes: 1234, outcome: "ok" });
    const cols = (await db.query<{ c: string }>(`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'fetch_log' order by ordinal_position`)).rows.map((r) => r.c);
    expect(cols).toEqual(["id", "job_id", "url", "status", "bytes", "outcome", "started_at", "ended_at"]);
    await db.query(`update public.fetch_log set started_at = now() - interval '2 minutes' where job_id = 'aj-f00000000001'`);
    await db.query(`update public.fetch_keys set policy = jsonb_set(policy, '{limits,perJob}', '4') where job_id = 'aj-f00000000001'`);
    expect((await begin(token))[0]!.refused).toBeNull(); // a new minute: the fourth of four
    expect((await begin(token))[0]).toMatchObject({ log_id: null, refused: "quota" });
  });

  it("[C6.2] the sandbox gets only its own running job's fetch key: another job's sealed key, the wrong secret or another sandbox key get nothing", async () => {
    const SB = "sbk_" + "f".repeat(40), SECRET = "jsk_" + "q".repeat(40);
    await db.query(`update public.agent_sandboxes set key_hash = $1 where ref = 'instabox:m_fetch'`, [sandboxKeyHash(SB)]);
    await db.query(`update public.agent_jobs set job_secret_hash = $2 where id = $1`, ["aj-f00000000001", sandboxKeyHash(SECRET)]);
    const sreq = (key: string, job: string, secret: string) => new Request("https://x/api/agent/fetch?url=x", { headers: { "x-alembic-sandbox": key, "x-alembic-job": job, "x-alembic-job-secret": secret } });
    const mine = await sandboxFetchKey(sreq(SB, "aj-f00000000001", SECRET));
    expect(mine && "key" in mine ? mine.key : null).toMatch(/^afk_/);
    expect(await sandboxFetchKey(sreq(SB, "aj-f00000000001", "jsk_" + "w".repeat(40)))).toBeNull();
    expect(await sandboxFetchKey(sreq("sbk_" + "g".repeat(40), "aj-f00000000001", SECRET))).toBeNull();
    expect(await sandboxFetchKey(sreq(SB, "aj-f00000000002", SECRET))).toBeNull();
    // A key sealed for another job (copied into this job's row) doesn't open for this one.
    const other = sealForJob("afk_" + "o".repeat(43), fetchSealId("aj-f00000000002"), KEY);
    const keep = (await row("aj-f00000000001"))["fetch_key_sealed"];
    await db.query(`update public.agent_jobs set fetch_key_sealed = $2 where id = $1`, ["aj-f00000000001", other]);
    expect(await sandboxFetchKey(sreq(SB, "aj-f00000000001", SECRET))).toBeNull();
    await db.query(`update public.agent_jobs set fetch_key_sealed = $2 where id = $1`, ["aj-f00000000001", keep]);
  });

  it("[C6.2] a key is good only while its job runs: an ended job's key is revoked and its sealed copy gone; a revoked or expired key, or one whose job stopped, is refused", async () => {
    const token = openForJob(String((await row("aj-f00000000001"))["fetch_key_sealed"]), fetchSealId("aj-f00000000001"), [KEY])!;
    outcome.set("aj-f00000000001", `BEGIN\n0\n---\n${JSON.stringify({ result: "Read about gases.", is_error: false })}\n---\n\nEND\n`);
    expect((await orchestratorPass(cfg())).finished).toBe(1);
    expect((await row("aj-f00000000001"))["fetch_key_sealed"]).toBeNull();
    expect((await db.query(`select 1 from public.fetch_keys where job_id = 'aj-f00000000001' and revoked_at is null`)).rows).toHaveLength(0);
    expect(await begin(token)).toHaveLength(0);

    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ('aj-f00000000002', 'as-eeeeeeeeeeee', $1, $2, 'invoker', 'x', 'running', 5)`, [pkg2, co]);
    const p = assembleFetchPolicy({ rules: [], siteTypeKey: "oer-course@1", packageId: pkg2, alembicHost: "https://alembic-test.orz.how" });
    const k2 = await mintFetchKey(sql, "aj-f00000000002", p);
    expect(await begin(k2)).toHaveLength(1);
    const k3 = await mintFetchKey(sql, "aj-f00000000002", p); // a new key for the job revokes the old one
    expect(await begin(k2)).toHaveLength(0);
    await db.query(`update public.fetch_keys set expires_at = now() - interval '1 second' where key_hash = $1`, [fetchKeyHash(k3)]);
    expect(await begin(k3)).toHaveLength(0);
    const k4 = await mintFetchKey(sql, "aj-f00000000002", p);
    await db.query(`update public.agent_jobs set status = 'cancelled' where id = 'aj-f00000000002'`);
    expect(await begin(k4)).toHaveLength(0); // stopped by a person: refused at once, before the orchestrator revokes it
  });

  it("[C6.4] the course's own link sources are read per asker, each as its page; the policy holds only host names", async () => {
    const p = await fetchPolicyForJob(sql, { packageId: pkg, invokerId: owner, siteTypeKey: "oer-course@1", alembicHost: "https://alembic-test.orz.how", jobHosts: ["doi.org", "10.0.0.1"] });
    expect(p.allowPages).toEqual(["private-notes.example/x"]); // the owner's own link, its page; the co-author's private one isn't theirs
    expect(p.allow).toEqual(["doi.org", "openstax.org", "wikipedia.org"]);
  });

  it("[C6.2] members and the public can't read or call any of it", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const t of ["fetch_hosts", "fetch_keys", "fetch_log"]) {
        expect((await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, 'select') as ok`, [role, `public.${t}`])).rows[0]!.ok, `${role} ${t}`).toBe(false);
      }
      for (const f of ["fetch_begin(text)", "fetch_end(bigint, text, int, bigint, text)", "fetch_revoke_job(text)"]) {
        expect((await db.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${f}`])).rows[0]!.ok, `${role} ${f}`).toBe(false);
      }
    }
  });

  it("[C6.8] LOW-3 (audit round 1): the proxy's own role can call fetch_begin and fetch_end and nothing more than the public may: no table, no login until the owner gives it one", async () => {
    const R = "alembic_fetch_proxy";
    const role = (await db.query<{ rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolinherit: boolean }>(`select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolinherit from pg_roles where rolname = $1`, [R])).rows[0];
    expect(role).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolinherit: false });
    expect((await db.query(`select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = $1`, [R])).rows).toHaveLength(0); // a member of nothing
    const can = async (f: string) => (await db.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [R, `public.${f}`])).rows[0]!.ok;
    expect(await can("fetch_begin(text)")).toBe(true);
    expect(await can("fetch_end(bigint, text, int, bigint, text)")).toBe(true);
    expect(await can("fetch_revoke_job(text)")).toBe(false);
    // No table or view anywhere outside the catalogs.
    const tables = (await db.query<{ t: string }>(
      `select format('%I.%I', n.nspname, c.relname) as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'v', 'm', 'p', 'f') and n.nspname not in ('pg_catalog', 'information_schema')
          and (has_table_privilege($1, c.oid, 'select') or has_table_privilege($1, c.oid, 'insert') or has_table_privilege($1, c.oid, 'update') or has_table_privilege($1, c.oid, 'delete'))`, [R])).rows;
    expect(tables).toEqual([]);
    // Every other function it may call, anyone (the public role, anon) may call too.
    const extra = (await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname not in ('pg_catalog', 'information_schema') and has_function_privilege($1, p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')`, [R])).rows.map((r) => r.f);
    expect(extra.sort()).toEqual(["fetch_begin(text)", "fetch_end(bigint,text,integer,bigint,text)"]);
  });

  it("[ES-17b] SECURITY (seams audit M2): a job whose grant lacks `fetch` gets no fetch key; the sandbox route is told no; a key minted for it anyway is refused by fetch_begin", async () => {
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where status in ('running', 'cancelled', 'starting')`);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, tools) values ('aj-f00000000009', 'as-ffffffffffff', $1, $2, 'invoker', 'tidy chapter 1', 'starting', 50, $3::text[])`, [pkg, co, [...CORE_AGENT_TOOLS]]);
    ran.length = 0;
    expect((await orchestratorPass(cfg())).started).toBe("aj-f00000000009");
    expect((await row("aj-f00000000009"))["fetch_key_sealed"]).toBeNull();
    expect((await db.query(`select 1 from public.fetch_keys where job_id = 'aj-f00000000009'`)).rows).toHaveLength(0);
    const launch = ran.find((c) => c.includes("echo started"))!;
    expect(launch).not.toContain("`alembic fetch <url>`"); // not told about it
    expect(launch).not.toContain("Bash(alembic:*)");
    expect(launch).toContain("Bash(alembic read:*)");
    const SB = "sbk_" + "f".repeat(40), SECRET = "jsk_" + "r".repeat(40);
    await db.query(`update public.agent_jobs set job_secret_hash = $2 where id = $1`, ["aj-f00000000009", sandboxKeyHash(SECRET)]);
    const req = new Request("https://x/api/agent/fetch?url=x", { headers: { "x-alembic-sandbox": SB, "x-alembic-job": "aj-f00000000009", "x-alembic-job-secret": SECRET } });
    expect(await sandboxFetchKey(req)).toEqual({ notGranted: true });
    // Even a sealed key put on the row is never opened for a job without the grant.
    await db.query(`update public.agent_jobs set fetch_key_sealed = $2 where id = $1`, ["aj-f00000000009", sealForJob("afk_" + "z".repeat(43), fetchSealId("aj-f00000000009"), KEY)]);
    expect(await sandboxFetchKey(req)).toEqual({ notGranted: true });
    const p = assembleFetchPolicy({ rules: [], siteTypeKey: "oer-course@1", packageId: pkg, alembicHost: "https://alembic-test.orz.how" });
    expect(await begin(await mintFetchKey(sql, "aj-f00000000009", p))).toHaveLength(0);
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where id = 'aj-f00000000009'`);
  });

  it("[ES-17c] a queued job records its grant: a ready-made task's `tools` (the core commands plus those named), none given: every command (today's default, with fetch)", async () => {
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where status in ('running', 'cancelled', 'starting')`);
    expect(await queueAssistantJob(pkg2, co, "check chapter 1", 5, { taskId: "check", source: "type", tools: [] })).toBeNull();
    const t1 = (await db.query<{ tools: string[] }>(`select tools from public.agent_jobs where package_id = $1 and status = 'starting'`, [pkg2])).rows[0]!.tools;
    expect(t1).toEqual([...CORE_AGENT_TOOLS]);
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where package_id = $1 and status = 'starting'`, [pkg2]);
    expect(await queueAssistantJob(pkg2, co, "read about gases", 5)).toBeNull();
    const t2 = (await db.query<{ tools: string[] }>(`select tools from public.agent_jobs where package_id = $1 and status = 'starting'`, [pkg2])).rows[0]!.tools;
    expect(t2).toEqual([...AGENT_TOOL_IDS]);
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where package_id = $1 and status = 'starting'`, [pkg2]);
  });
});

