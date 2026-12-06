/** Ledger sweeps (migration 0045; ledger-v3 L.14, §9.7). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let op: string;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
const one = async <T,>(sql: string, p: unknown[] = []) => (await svc<T>(sql, p)).rows[0]!;
const bal = async (u: string) => Number((await one<{ b: string }>(`select public.ledger_balance(public.ledger_user_account($1)) as b`, [u])).b);
async function attempt(fn: () => Promise<unknown>): Promise<"ok" | "refused"> { try { await fn(); return "ok"; } catch { return "refused"; } }
async function job(payerAccount: string, invoker: string, kind: string, pkg: string | null) {
  return (await one<{ id: string }>(`insert into public.ai_jobs (package_id, payer_account_id, invoker_id, kind) values ($1, $2, $3, $4) returning id`, [pkg, payerAccount, invoker, kind])).id;
}
const userAcc = async (u: string) => (await one<{ a: string }>(`select public.ledger_user_account($1) as a`, [u])).a;
const holdStatus = async (j: string) => (await one<{ s: string }>(`select status as s from public.holds where job_id = $1`, [j])).s;
/** Move an allowance one month back, as if a month had passed. */
const ageAllowance = (pkg: string) =>
  db.query(`update public.ledger_accounts set month = (month - interval '1 month')::date where kind = 'course-allowance' and package_id = $1`, [pkg]);

beforeAll(async () => {
  db = await freshDatabase();
  op = await seedUser(db, "op");
  await db.query(`update public.profiles set is_admin = true where id = $1`, [op]);
}, 90_000);
afterAll(async () => { await db?.close(); });

describe("orphan sweep", () => {
  it("releases holds of ended jobs and of idle running jobs (cancelling them); paused and active jobs keep theirs", async () => {
    const u = await seedUser(db, "ou");
    await svc(`select public.ledger_grant($1, $2, 100, null, 'g')`, [op, u]);
    const acc = await userAcc(u);
    const ended = await job(acc, u, "request", null);
    const idle = await job(acc, u, "request", null);
    const paused = await job(acc, u, "request", null);
    const active = await job(acc, u, "request", null);
    for (const j of [ended, idle, paused, active]) await svc(`select public.ledger_hold($1, $2, 10)`, [u, j]);
    expect(await bal(u)).toBe(60);
    await db.query(`update public.ai_jobs set status = 'done' where id = $1`, [ended]);
    await db.query(`update public.ai_jobs set status = 'paused', created_at = now() - interval '3 hours' where id = $1`, [paused]);
    await db.query(`update public.ai_jobs set created_at = now() - interval '3 hours' where id in ($1, $2)`, [idle, paused]);
    // Back-date their entries (the append-only trigger is bypassed for this test setup only).
    await db.query(`alter table public.ledger_entries disable trigger ledger_entries_no_update`);
    await db.query(`update public.ledger_entries set created_at = now() - interval '2 hours' where job_id in ($1, $2)`, [idle, paused]);
    await db.query(`alter table public.ledger_entries enable trigger ledger_entries_no_update`);
    const n = (await one<{ n: number }>(`select public.ledger_sweep_orphans() as n`)).n;
    expect(n).toBe(2);
    expect(await holdStatus(ended)).toBe("released");
    expect(await holdStatus(idle)).toBe("released");
    expect(await holdStatus(paused)).toBe("open");
    expect(await holdStatus(active)).toBe("open");
    expect((await one<{ s: string }>(`select status as s from public.ai_jobs where id = $1`, [idle])).s).toBe("cancelled");
    expect(await bal(u)).toBe(80);
    expect((await one<{ n: number }>(`select public.ledger_sweep_orphans() as n`)).n).toBe(0); // idempotent
    // Usage the gateway reports later is still charged in full (L-3), as debt.
    await svc(`select public.ledger_capture($1, 'c1', 1)`, [idle]);
    expect(await bal(u)).toBe(79);
  });
});

describe("month end", () => {
  it("returns an ended month's allowance once; late credit on it goes to the owner; it can't be held or funded", async () => {
    const owner = await seedUser(db, "mo");
    const pkg = await seedPackage(db, { owner });
    await svc(`select public.ledger_topup($1, 100, 'evt_m1')`, [owner]);
    await svc(`select public.ledger_fund_allowance($1, $2, date_trunc('month', now())::date, 40, 'm1')`, [owner, pkg]);
    const allowance = (await one<{ id: string }>(`select id from public.ledger_accounts where kind = 'course-allowance' and package_id = $1`, [pkg])).id;
    const j = await job(allowance, owner, "automatic", pkg);
    await svc(`select public.ledger_hold($1, $2, 15)`, [owner, j]); // 15 drawn from the allowance
    expect(await bal(owner)).toBe(60);
    await ageAllowance(pkg);
    expect((await one<{ n: number }>(`select public.ledger_month_end() as n`)).n).toBe(1);
    expect(await bal(owner)).toBe(85); // the 25 not held came back
    expect((await one<{ n: number }>(`select public.ledger_month_end() as n`)).n).toBe(0);
    // The held 15 is released after the month ended: it lands on the old allowance, then goes to the owner.
    await svc(`select public.ledger_release($1)`, [j]);
    expect((await one<{ n: number }>(`select public.ledger_month_end() as n`)).n).toBe(1);
    expect(await bal(owner)).toBe(100);
    expect((await one<{ n: number }>(`select public.ledger_month_end() as n`)).n).toBe(0);
    // An ended month can't be held against or funded.
    const j2 = await job(allowance, owner, "automatic", pkg);
    expect(await attempt(() => svc(`select public.ledger_hold($1, $2, 1)`, [owner, j2]))).toBe("refused");
    expect(await attempt(() => svc(`select public.ledger_fund_allowance($1, $2, (date_trunc('month', now()) - interval '1 month')::date, 1, 'm2')`, [owner, pkg]))).toBe("refused");
  });
});

describe("expiry by date", () => {
  it("records granted credit that expired as an expiry entry, once; paid credit never expires", async () => {
    const u = await seedUser(db, "exu");
    await svc(`select public.ledger_grant($1, $2, 12, now() + interval '1 day', 'g')`, [op, u]);
    await svc(`select public.ledger_topup($1, 5, 'evt_ex1')`, [u]);
    await db.query(`update public.credit_lots set expires_at = now() - interval '1 minute' where credit_kind = 'granted' and account_id = public.ledger_user_account($1)`, [u]);
    expect(await bal(u)).toBe(5);
    expect((await one<{ n: number }>(`select public.ledger_expire_lots() as n`)).n).toBe(1);
    expect((await one<{ n: number }>(`select public.ledger_expire_lots() as n`)).n).toBe(0);
    const e = await one<{ s: string }>(`select coalesce(sum(amount), 0) as s from public.ledger_entries where kind = 'expiry' and account_id = public.ledger_user_account($1)`, [u]);
    expect(Number(e.s)).toBe(12);
    expect(await bal(u)).toBe(5);
  });
});

describe("month end, G8 round 1 (ledger audit)", () => {
  const allowanceOf = async (pkg: string) => (await one<{ id: string }>(`select id from public.ledger_accounts where kind = 'course-allowance' and package_id = $1`, [pkg])).id;
  const debtOf = async (acc: string) => Number((await one<{ d: string }>(`select debt as d from public.ledger_accounts where id = $1`, [acc])).d);
  const fund = (owner: string, pkg: string, amount: number, key: string) =>
    svc(`select public.ledger_fund_allowance($1, $2, date_trunc('month', now())::date, $3, $4)`, [owner, pkg, amount, key]);

  it("L.20 the allowance's debt is netted before the return; a shortfall becomes the owner's debt", async () => {
    // Debt smaller than what is left: netted, the rest returns.
    const o1 = await seedUser(db, "g8n1"); const p1 = await seedPackage(db, { owner: o1 });
    await svc(`select public.ledger_topup($1, 10, 'evt_g8n1')`, [o1]);
    await fund(o1, p1, 10, "g8n1");
    const a1 = await allowanceOf(p1);
    const j1 = await job(a1, o1, "automatic", p1);
    await svc(`select public.ledger_hold($1, $2, 2)`, [o1, j1]);
    await svc(`select public.ledger_release($1)`, [j1]);
    await svc(`select public.ledger_capture($1, 'late', 3)`, [j1]); // late usage after release: 3 of debt on the allowance
    await ageAllowance(p1);
    await svc(`select public.ledger_month_end()`);
    expect(await debtOf(a1)).toBe(0);
    expect(await bal(o1)).toBe(7); // 10 funded, 3 spent
    // Debt larger than what is left: the rest is the owner's debt.
    const o2 = await seedUser(db, "g8n2"); const p2 = await seedPackage(db, { owner: o2 });
    await svc(`select public.ledger_topup($1, 5, 'evt_g8n2')`, [o2]);
    await fund(o2, p2, 2, "g8n2");
    const a2 = await allowanceOf(p2);
    const j2 = await job(a2, o2, "automatic", p2);
    await svc(`select public.ledger_hold($1, $2, 2)`, [o2, j2]);
    await svc(`select public.ledger_capture($1, 'c', 3)`, [j2]); // 1 past the hold: allowance debt
    await svc(`select public.ledger_release($1)`, [j2]);
    await ageAllowance(p2);
    await svc(`select public.ledger_month_end()`);
    expect(await debtOf(a2)).toBe(0);
    expect(await debtOf(await userAcc(o2))).toBe(1);
    expect(await bal(o2)).toBe(2); // 5 − 3 spent
    // Late usage after the return: the next run moves it to the owner too.
    await svc(`select public.ledger_capture($1, 'later', 0.5)`, [j2]);
    expect((await one<{ n: number }>(`select public.ledger_month_end() as n`)).n).toBe(1);
    expect(await debtOf(a2)).toBe(0);
    expect(await debtOf(await userAcc(o2))).toBe(1.5);
  });

  it("L.21 unused allowance returns to the account that funded it, not to whoever owns the course now", async () => {
    const owner = await seedUser(db, "g8f1"); const next = await seedUser(db, "g8f2"); const pkg = await seedPackage(db, { owner });
    await svc(`select public.ledger_topup($1, 10, 'evt_g8f1')`, [owner]);
    await fund(owner, pkg, 10, "g8f1");
    await db.query(`update public.course_members set user_id = $2 where package_id = $1 and role = 'owner'`, [pkg, next]);
    await ageAllowance(pkg);
    await svc(`select public.ledger_month_end()`);
    expect(await bal(owner)).toBe(10);
    expect(await bal(next)).toBe(0);
  });

  it("L.23 a course with no owner is skipped and recorded for the operator; the others are returned", async () => {
    const o1 = await seedUser(db, "g8o1"); const p1 = await seedPackage(db, { owner: o1 });
    const o2 = await seedUser(db, "g8o2"); const p2 = await seedPackage(db, { owner: o2 });
    for (const [o, p, k] of [[o1, p1, "g8o1"], [o2, p2, "g8o2"]] as const) {
      await svc(`select public.ledger_topup($1, 5, $2)`, [o, `evt_${k}`]);
      await fund(o, p, 5, k);
    }
    // p1 loses its owner and has an overrun nobody funded: it needs an owner to settle.
    const a1 = await allowanceOf(p1);
    const j = await job(a1, o1, "automatic", p1);
    await svc(`select public.ledger_hold($1, $2, 5)`, [o1, j]);
    await svc(`select public.ledger_capture($1, 'c', 6)`, [j]);
    await svc(`select public.ledger_release($1)`, [j]);
    await ageAllowance(p1); await ageAllowance(p2);
    await db.query(`delete from public.course_members where package_id = $1 and role = 'owner'`, [p1]);
    await svc(`select public.ledger_month_end()`);
    expect(await bal(o2)).toBe(5); // the other course was returned
    const probs = (await svc<{ key: string; reason: string }>(`select key, reason from public.ledger_problems`)).rows;
    expect(probs).toHaveLength(1);
    expect(probs[0]!.reason).toContain(p1);
    expect(await debtOf(a1)).toBe(1); // nothing moved
    // Once the course has an owner, the next run settles it and clears the problem.
    await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'owner')`, [p1, o1]);
    await svc(`select public.ledger_month_end()`);
    expect(await debtOf(a1)).toBe(0);
    expect(await debtOf(await userAcc(o1))).toBe(1);
    expect((await svc(`select 1 from public.ledger_problems`)).rows).toHaveLength(0);
  });

  it("L.23 a recorded problem clears once the course has nothing left to settle (G8 round 2, L-C)", async () => {
    // Returned at month end; then late usage, the owner leaves: the late return can't run and is recorded.
    const o = await seedUser(db, "g8st"); const p = await seedPackage(db, { owner: o });
    await svc(`select public.ledger_topup($1, 5, 'evt_g8st')`, [o]);
    await fund(o, p, 5, "g8st");
    const a = await allowanceOf(p);
    const j = await job(a, o, "automatic", p);
    await svc(`select public.ledger_hold($1, $2, 1)`, [o, j]);
    await svc(`select public.ledger_release($1)`, [j]);
    await ageAllowance(p);
    await svc(`select public.ledger_month_end()`);
    await svc(`select public.ledger_capture($1, 'late', 0.5)`, [j]);
    await db.query(`delete from public.course_members where package_id = $1 and role = 'owner'`, [p]);
    await svc(`select public.ledger_month_end()`);
    const rows = async () => (await svc(`select 1 from public.ledger_problems where key = 'allowance:' || $1`, [a])).rows;
    expect(await rows()).toHaveLength(1);
    // The late call is refunded (platform fault): nothing is left to settle, so the row goes.
    await svc(`select public.ledger_refund($1, 'late', 'platform')`, [j]);
    expect(await debtOf(a)).toBe(0);
    await svc(`select public.ledger_month_end()`);
    expect(await rows()).toHaveLength(0);
  });
});
