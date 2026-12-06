/** Try mode's demo budget and caps (migration 0051; C7). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedUser } from "./discovery-pglite";

let db: PGlite;
let op: string;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
const h = (c: string) => c.repeat(64);
/** Time passes past a finished run's settle delay, and the orphan sweep runs. */
const settle = async (job: string) => {
  await db.query(`update public.holds set release_after = now() - interval '1 second' where job_id = $1`, [job]);
  await svc(`select public.ledger_sweep_orphans()`);
};
const demoBalance = async () => Number((await svc<{ b: string }>(`select public.ledger_balance(id) as b from public.ledger_accounts where kind = 'demo-budget' and month = date_trunc('month', now())::date`)).rows[0]?.b ?? 0);

beforeAll(async () => {
  db = await freshDatabase();
  op = await seedUser(db, "op");
  await db.query(`update public.profiles set is_admin = true where id = $1`, [op]);
}, 90_000);
afterAll(async () => { await db?.close(); });

describe("try mode", () => {
  it("rests without a budget; the operator funds it; runs hold and release against it", async () => {
    expect(await attempt(() => svc(`select public.try_start($1, $2, 2)`, [h("a"), h("1")]))).toMatch(/resting/);
    const someone = await seedUser(db, "nobody");
    expect(await attempt(() => svc(`select public.ledger_demo_fund($1, now()::date, 10)`, [someone]))).toMatch(/operator/);
    await svc(`select public.ledger_demo_fund($1, now()::date, 10)`, [op]);
    expect(await demoBalance()).toBe(10);
    const job = (await svc<{ j: string }>(`select public.try_start($1, $2, 2) as j`, [h("a"), h("1")])).rows[0]!.j;
    expect(await demoBalance()).toBe(8);
    await svc(`select public.ledger_capture($1, 'msg_1', 0.5)`, [job]);
    await svc(`select public.try_finish($1)`, [job]);
    expect(await demoBalance()).toBe(8); // held until no call can still be running (G8 M2)
    await settle(job);
    expect(await demoBalance()).toBe(9.5);
    expect((await svc<{ s: string }>(`select status as s from public.ai_jobs where id = $1`, [job])).rows[0]!.s).toBe("done");
  });

  it("caps runs per browser and per network per day, and stops when the month's budget is used up", async () => {
    for (let i = 0; i < 2; i++) await svc(`select public.try_start($1, $2, 1)`, [h("a"), h("2")]); // browser a already ran once
    expect(await attempt(() => svc(`select public.try_start($1, $2, 1)`, [h("a"), h("3")]))).toMatch(/browser/);
    expect(await attempt(() => svc(`select public.try_start($1, $2, 1, 3, 2)`, [h("b"), h("2")]))).toMatch(/network/);
    expect(await attempt(() => svc(`select public.try_start($1, $2, 50)`, [h("c"), h("4")]))).toMatch(/Not enough credit/);
  });

  it("is service-role only", async () => {
    const u = await seedUser(db, "visitor");
    expect(await attempt(() => asRole(db, "anon", () => db.query(`select public.try_start($1, $2, 1)`, [h("d"), h("5")])))).not.toBe("ok");
    expect(await attempt(() => asRole(db, "authenticated", () => db.query(`select public.try_start($1, $2, 1)`, [h("d"), h("5")]), u))).not.toBe("ok");
  });
  it("L.19 a call still running when the browser gave up is charged to the run's hold, and a small debt doesn't turn later visitors away", async () => {
    const before = await demoBalance();
    const job = (await svc<{ j: string }>(`select public.try_start($1, $2, 2) as j`, [h("e"), h("6")])).rows[0]!.j;
    await svc(`select public.try_finish($1)`, [job]);
    // Nothing released yet: the sweep leaves the hold alone until its settle delay (longer than the gateway's longest call).
    await svc(`select public.ledger_sweep_orphans()`);
    expect((await svc<{ s: string }>(`select status as s from public.holds where job_id = $1`, [job])).rows[0]!.s).toBe("open");
    await svc(`select public.ledger_capture($1, 'msg_late', 0.5)`, [job]); // the in-flight call lands now
    const debt = async () => Number((await svc<{ d: string }>(`select debt as d from public.ledger_accounts where kind = 'demo-budget' and month = date_trunc('month', now())::date`)).rows[0]!.d);
    expect(await debt()).toBe(0);
    await settle(job);
    expect(await demoBalance()).toBe(before - 0.5);
    // Should the demo budget still end up with a little debt, it only lowers what is left: the next visitor gets a run.
    await db.query(`update public.ledger_accounts set debt = 0.3 where kind = 'demo-budget' and month = date_trunc('month', now())::date`);
    expect(await attempt(() => svc(`select public.try_start($1, $2, 2)`, [h("f"), h("7")]))).toBe("ok");
    // …but not past the money: balance − debt below the estimate is still refused.
    const left = await demoBalance();
    expect(await attempt(() => svc(`select public.try_start($1, $2, $3)`, [h("9"), h("8"), left + 0.1]))).toMatch(/Not enough credit/);
  });
});

describe("try mode, G8 round 2 (ledger audit)", () => {
  it("L.26 a run that ended normally gives its hold back at once: a 30-credit workshop pool serves runs, not estimates", async () => {
    // Auditor's P1: estimate 3, each run spends 0.3. With the settle delay on every run, the 11th was refused.
    const id = (await svc<{ id: string }>(`select public.workshop_create($1, 'w', $2, 30, now() + interval '2 days', 50) as id`, [op, h("c")])).rows[0]!.id;
    const pool = (await svc<{ a: string }>(`select account_id as a from public.workshop_codes where id = $1`, [id])).rows[0]!.a;
    const poolBalance = async () => Number((await svc<{ b: string }>(`select public.ledger_balance($1) as b`, [pool])).rows[0]!.b);
    for (let i = 1; i <= 15; i++) {
      const j = (await svc<{ j: string }>(`select public.try_start_workshop($1, $2, $3, 3) as j`, [h("c"), i.toString(16).padStart(64, "0"), h("1")])).rows[0]!.j;
      await svc(`select public.ledger_capture($1, 'm', 0.3)`, [j]);
      await svc(`select public.try_finish($1, true)`, [j]); // ended normally: nothing can still charge
      expect((await svc<{ s: string }>(`select status as s from public.holds where job_id = $1`, [j])).rows[0]!.s).toBe("released");
    }
    expect(await poolBalance()).toBeCloseTo(25.5, 6);
    // Error, abort or timeout: a call may still land, so the hold keeps the settle delay (L.19).
    const j = (await svc<{ j: string }>(`select public.try_start_workshop($1, $2, $3, 3) as j`, [h("c"), "f".repeat(64), h("1")])).rows[0]!.j;
    await svc(`select public.try_finish($1, false)`, [j]);
    await svc(`select public.ledger_sweep_orphans()`);
    expect((await svc<{ s: string }>(`select status as s from public.holds where job_id = $1`, [j])).rows[0]!.s).toBe("open");
    expect(await poolBalance()).toBeCloseTo(22.5, 6);
  });
});
