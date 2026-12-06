/**
 * One meter, one rule (owner 2026-12-01; migration 0109) on real Postgres (PGlite, every migration): every assistant
 * job sets aside the operator's ceiling for one job, or the person's free credit when lower, never more; too little
 * free credit starts nothing; a conversation's default is 200 under the ceiling and its raise stops at the ceiling.
 * Only the service role writes the setting; anyone signed in may read it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { raiseBudget, startConversation, type SqlClient } from "@alembic/package-ops";
import { grantedAgentTools } from "@alembic/package-contract";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
let db: PGlite;
vi.mock("@/lib/db", () => ({ directDb: () => ({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows }) }) }));
const { queueAssistantJob } = await import("./assistant-jobs");

const sql: SqlClient = { query: async <T,>(text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as T[] }) };
let owner: string, rich: string, modest: string, poor: string, pkg: string;

const lastBudget = async () => Number((await db.query<{ b: string }>(`select budget_credits::text as b from public.agent_jobs where package_id = $1 and status = 'starting'`, [pkg])).rows[0]?.b);
const clear = async () => {
  await db.query(`update public.agent_jobs set status = 'done', ended_at = now(), settled_at = now() where package_id = $1 and status in ('starting', 'running')`, [pkg]);
  await db.query(`update public.agent_conversations set state = 'ended', ended_at = now(), end_reason = 'person' where package_id = $1 and state <> 'ended'`, [pkg]);
};
const setCeiling = async (n: number) => db.query(`insert into public.credit_settings (max_job_credits) values ($1)`, [n]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  rich = await seedUser(db, "rich");
  modest = await seedUser(db, "modest");
  poor = await seedUser(db, "poor");
  pkg = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]); // the operator grants the credit
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author'), ($1, $3, 'co-author'), ($1, $4, 'co-author')`, [pkg, rich, modest, poor]);
  await db.query(`select public.ledger_grant($1, $2, 900, null, 'test')`, [owner, rich]);
  await db.query(`select public.ledger_grant($1, $2, 80.5, null, 'test')`, [owner, modest]);
  await db.query(`select public.ledger_grant($1, $2, 3, null, 'test')`, [owner, poor]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("[JC-S] one ceiling per assistant job (0109)", () => {
  it("[OM.1] [JC-S1] with no setting, a job holds 300 (the default ceiling)", async () => {
    expect(Number((await db.query<{ c: string }>(`select public.max_job_credits()::text as c`)).rows[0]!.c)).toBe(300);
    expect(await queueAssistantJob(pkg, rich, "Fix 5.2")).toBeNull();
    expect(await lastBudget()).toBe(300);
    await clear();
  });

  it("[OM.1] [JC-S2] the operator's newest setting is the ceiling for every job, typed or ready-made", async () => {
    await setCeiling(150);
    expect(await queueAssistantJob(pkg, rich, "Fix 5.2")).toBeNull();
    expect(await lastBudget()).toBe(150);
    await clear();
    expect(await queueAssistantJob(pkg, rich, "Check chapter 1", { taskId: "check", source: "type" })).toBeNull();
    expect(await lastBudget()).toBe(150);
    await clear();
  });

  it("[OM.1] [JC-S3] never more than the person's free credit (rounded down); below 5 nothing starts", async () => {
    expect(await queueAssistantJob(pkg, modest, "Fix 5.2")).toBeNull();
    expect(await lastBudget()).toBe(80);
    await clear();
    expect(await queueAssistantJob(pkg, poor, "Fix 5.2")).toMatch(/at least 5 credits free.*you have 3/);
    expect((await db.query(`select 1 from public.agent_jobs where package_id = $1 and status = 'starting'`, [pkg])).rows).toHaveLength(0);
  });

  it("[OM.1] [JC-S4] a conversation's default is 200 under a higher ceiling, the ceiling under a lower one; its raise stops at the ceiling", async () => {
    await setCeiling(300);
    const a = await startConversation(sql, { packageId: pkg, userId: rich, tools: grantedAgentTools(undefined) });
    expect(a.ok).toBe(true);
    expect(Number((await db.query<{ b: string }>(`select budget_credits::text as b from public.agent_conversations where package_id = $1 and state <> 'ended'`, [pkg])).rows[0]!.b)).toBe(200);
    if (!a.ok) return;
    expect(await raiseBudget(sql, { conversationId: a.conversationId, userId: rich, to: 400 })).toMatchObject({ ok: false, status: 400 });
    expect(await raiseBudget(sql, { conversationId: a.conversationId, userId: rich, to: 300 })).toMatchObject({ ok: true, budget: 300 });
    await clear();
    await setCeiling(120);
    const b = await startConversation(sql, { packageId: pkg, userId: rich, tools: grantedAgentTools(undefined) });
    expect(b.ok).toBe(true);
    expect(Number((await db.query<{ b: string }>(`select budget_credits::text as b from public.agent_conversations where package_id = $1 and state <> 'ended'`, [pkg])).rows[0]!.b)).toBe(120);
    await clear();
    // A budget asked for above the ceiling is refused; none asked for, the free credit when it is lower.
    expect(await startConversation(sql, { packageId: pkg, userId: rich, tools: grantedAgentTools(undefined), budget: 500 })).toMatchObject({ ok: false, status: 400 });
    const c = await startConversation(sql, { packageId: pkg, userId: modest, tools: grantedAgentTools(undefined) });
    expect(c.ok).toBe(true);
    expect(Number((await db.query<{ b: string }>(`select budget_credits::text as b from public.agent_conversations where package_id = $1 and state <> 'ended'`, [pkg])).rows[0]!.b)).toBe(80);
    await clear();
    expect(await startConversation(sql, { packageId: pkg, userId: poor, tools: grantedAgentTools(undefined) })).toMatchObject({ ok: false, status: 402 });
  });

  it("[OM.1] [JC-S5] anyone signed in reads the setting; nobody but the service role writes it", async () => {
    expect(await asRole(db, "authenticated", async () => Number((await db.query<{ c: string }>(`select public.max_job_credits()::text as c`)).rows[0]!.c), rich)).toBe(120);
    await expect(asRole(db, "authenticated", () => db.query(`insert into public.credit_settings (max_job_credits) values (100000)`), rich)).rejects.toThrow();
    await expect(asRole(db, "anon", () => db.query(`select public.max_job_credits()`))).rejects.toThrow();
    await expect(db.query(`insert into public.credit_settings (max_job_credits) values (0)`)).rejects.toThrow();
  });
});
