/**
 * The admin page's v3 AI usage query (admin-usage.ts) against the real
 * schema: gateway_usage (0052) joined to its jobs, per person and kind.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedUser } from "./discovery-pglite";
import { GATEWAY_USAGE_SQL, groupsFromGatewayRows, summarizeUsageGroups } from "./admin-usage";

let db: PGlite;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));

beforeAll(async () => { db = await freshDatabase(); }, 90_000);
afterAll(async () => { await db?.close(); });

describe("GATEWAY_USAGE_SQL", () => {
  it("counts every forwarded call, its tokens (cache included) and credits, by person and kind", async () => {
    const alice = await seedUser(db, "usage-alice");
    const acc = (await svc<{ a: string }>(`select public.ledger_user_account($1) as a`, [alice])).rows[0]!.a;
    const demo = (await svc<{ id: string }>(`insert into public.ledger_accounts (kind, month) values ('demo-budget', date_trunc('month', now())::date) returning id`)).rows[0]!.id;
    const job = async (payer: string, invoker: string | null, kind: string) =>
      (await svc<{ id: string }>(`insert into public.ai_jobs (payer_account_id, invoker_id, kind) values ($1, $2, $3) returning id`, [payer, invoker, kind])).rows[0]!.id;
    const j1 = await job(acc, alice, "request");
    const j2 = await job(demo, null, "try");
    const use = (j: string, call: string, usage: object, credits: number) =>
      svc(`insert into public.gateway_usage (job_id, call_id, model, usage, usd, credits) values ($1, $2, 'm', $3::jsonb, 0, $4)`, [j, call, JSON.stringify(usage), credits]);
    await use(j1, "c1", { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 }, 0.5);
    await use(j1, "c2", { input_tokens: 40, output_tokens: 10 }, 0.25);
    await use(j2, "c1", { input_tokens: 5, output_tokens: 1 }, 0.01);

    const groups = groupsFromGatewayRows((await svc<Parameters<typeof groupsFromGatewayRows>[0][number]>(GATEWAY_USAGE_SQL)).rows);
    const t = summarizeUsageGroups(groups);
    expect(t.totalCalls).toBe(3);
    expect(t.totalInputTokens).toBe(205);
    expect(t.totalOutputTokens).toBe(31);
    expect(t.totalCredits).toBeCloseTo(0.76, 6);
    expect(groups.find((g) => g.kind === "request")).toMatchObject({ userId: alice, calls: 2 });
    expect(groups.find((g) => g.kind === "try")).toMatchObject({ userId: null, calls: 1 });
  });
});
