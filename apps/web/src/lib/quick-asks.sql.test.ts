/**
 * Quick asks on the ledger (migration 0093; ledger-v3 §11). Claims L.29 and L.32.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let op: string;
let alice: string;
let bob: string;
let pkg: string;

const svc = <T,>(sql: string, params: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, params));
const one = async <T,>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params)).rows[0]!;
const balance = async (user: string) =>
  Number((await one<{ b: string }>(`select public.ledger_balance(public.ledger_user_account($1)) as b`, [user])).b);
async function attempt(fn: () => Promise<unknown>): Promise<string> {
  try { await fn(); return "ok"; } catch (e) { return (e as Error).message; }
}
const start = async (actor: string, usd: number, p: string | null = pkg) =>
  one<{ job: string; credits: string }>(`select * from public.quick_ask_start($1, $2, $3)`, [actor, p, usd]);
const holdOf = (job: string) => one<{ status: string; drawn: string; release_after: string | null }>(`select status, drawn, release_after from public.holds where job_id = $1`, [job]);

beforeAll(async () => {
  db = await freshDatabase();
  op = await seedUser(db, "operator");
  await db.query(`update public.profiles set is_admin = true where id = $1`, [op]);
  alice = await seedUser(db, "alice");
  bob = await seedUser(db, "bob");
  pkg = await seedPackage(db, { owner: alice });
}, 300_000);
afterAll(async () => { await db?.close(); });

describe("L.29 a quick ask is paid by the asker", () => {
  it("no credit price set: refused, nothing created", async () => {
    await svc(`select public.ledger_grant($1, $2, 10, null, 'pilot')`, [op, alice]);
    expect(await attempt(() => start(alice, 0.01))).toMatch(/no credit price/);
    expect(Number((await one<{ n: string }>(`select count(*) as n from public.ai_jobs where kind = 'quick-ask'`)).n)).toBe(0);
    await db.query(`insert into public.credit_prices (usd_per_credit, valid_from) values (0.01, now() - interval '1 day')`);
  });

  it("holds the worst case in credits at today's price, rounded up, on the asker's own account", async () => {
    const before = await balance(alice);
    const r = await start(alice, 0.012345); // 1.2345 credits
    expect(Number(r.credits)).toBe(1.2345);
    const j = await one<{ kind: string; invoker_id: string; package_id: string; payer: string }>(
      `select j.kind, j.invoker_id, j.package_id, a.user_id as payer from public.ai_jobs j join public.ledger_accounts a on a.id = j.payer_account_id where j.id = $1`, [r.job]);
    expect(j).toEqual({ kind: "quick-ask", invoker_id: alice, package_id: pkg, payer: alice });
    expect(await balance(alice)).toBeCloseTo(before - 1.2345, 4);
    const tiny = await start(alice, 0.0000001); // a sliver still holds one ledger step
    expect(Number(tiny.credits)).toBe(0.0001);
    await svc(`select public.quick_ask_finish($1, true)`, [r.job]);
    await svc(`select public.quick_ask_finish($1, true)`, [tiny.job]);
    expect(await balance(alice)).toBeCloseTo(before, 4);
  });

  it("not enough credit: refused, and no job is left behind", async () => {
    const jobs = async () => Number((await one<{ n: string }>(`select count(*) as n from public.ai_jobs where kind = 'quick-ask'`)).n);
    const n = await jobs();
    expect(await attempt(() => start(bob, 0.01))).toMatch(/Not enough credit/); // bob has nothing
    expect(await attempt(() => start(alice, 1))).toMatch(/Not enough credit/); // 100 credits > 10
    expect(await jobs()).toBe(n);
  });

  it("a balance owed refuses the ask", async () => {
    await svc(`select public.ledger_grant($1, $2, 5, null, 'b')`, [op, bob]);
    await db.query(`update public.ledger_accounts set debt = 0.5 where kind = 'user' and user_id = $1`, [bob]);
    expect(await attempt(() => start(bob, 0.01))).toMatch(/outstanding balance/);
    await db.query(`update public.ledger_accounts set debt = 0 where kind = 'user' and user_id = $1`, [bob]);
  });

  it("an unknown course is kept off the job; an unknown or banned actor is refused", async () => {
    const r = await start(alice, 0.01, "no-such-course");
    expect((await one<{ p: string | null }>(`select package_id as p from public.ai_jobs where id = $1`, [r.job])).p).toBeNull();
    await svc(`select public.quick_ask_finish($1, true)`, [r.job]);
    expect(await attempt(() => start("00000000-0000-4000-8000-0000000fffff", 0.01))).toMatch(/no such person/);
    await db.query(`update auth.users set banned_until = now() + interval '1 day' where id = $1`, [bob]);
    expect(await attempt(() => start(bob, 0.01))).toMatch(/no such person/);
    await db.query(`update auth.users set banned_until = null where id = $1`, [bob]);
  });
});

describe("L.33 at most 4 quick asks running per person", () => {
  it("a fifth ask while 4 are running is refused, nothing held; one finishing (or going stale) lets the next in", async () => {
    const holds = async () => Number((await one<{ n: string }>(`select count(*) as n from public.holds h join public.ai_jobs j on j.id = h.job_id where j.invoker_id = $1 and h.status = 'open'`, [alice])).n);
    const running = [];
    for (let i = 0; i < 4; i++) running.push(await start(alice, 0.001));
    const held = await holds();
    expect(await attempt(() => start(alice, 0.001))).toMatch(/Too many quick asks running/);
    expect(await holds()).toBe(held);
    await svc(`select public.quick_ask_finish($1, true)`, [running[0]!.job]);
    const fifth = await start(alice, 0.001);
    // A job whose finish never ran stops counting after 15 minutes (its key's lifetime).
    await db.query(`update public.ai_jobs set created_at = now() - interval '16 minutes' where id = $1`, [running[1]!.job]);
    const sixth = await start(alice, 0.001);
    expect(await attempt(() => start(alice, 0.001))).toMatch(/Too many quick asks running/);
    expect(await attempt(() => start(bob, 0.0001).then((r) => svc(`select public.quick_ask_finish($1, true)`, [r.job])))).toBe("ok"); // per person
    for (const j of [running[1]!, running[2]!, running[3]!, fifth, sixth]) await svc(`select public.quick_ask_finish($1, true)`, [j.job]);
  });
});

describe("L.32 finishing a quick ask", () => {
  it("settled: released at once, the capture stays charged, the key stops working", async () => {
    const before = await balance(alice);
    const r = await start(alice, 0.02); // 2 credits
    await svc(`insert into public.gateway_keys (key_hash, job_id, models, expires_at) values ($1, $2, '{claude-haiku-5-5}', now() + interval '15 minutes')`, ["a".repeat(64), r.job]);
    expect((await svc(`select * from public.gateway_key_check($1)`, ["a".repeat(64)])).rows.length).toBe(1);
    await svc(`select public.ledger_capture($1, 'msg_1', 0.3)`, [r.job]);
    await svc(`select public.quick_ask_finish($1, true)`, [r.job]);
    expect((await holdOf(r.job)).status).toBe("released");
    expect(await balance(alice)).toBeCloseTo(before - 0.3, 4);
    expect((await svc(`select * from public.gateway_key_check($1)`, ["a".repeat(64)])).rows.length).toBe(0);
    expect((await one<{ s: string }>(`select status as s from public.ai_jobs where id = $1`, [r.job])).s).toBe("done");
  });

  it("not settled: the hold waits out the settle delay, a late charge lands on it, then the sweep releases it", async () => {
    const before = await balance(alice);
    const r = await start(alice, 0.02);
    await svc(`select public.quick_ask_finish($1)`, [r.job]);
    const h = await holdOf(r.job);
    expect(h.status).toBe("open");
    expect(h.release_after).not.toBeNull();
    await svc(`select public.ledger_sweep_orphans()`);
    expect((await holdOf(r.job)).status).toBe("open");
    await svc(`select public.ledger_capture($1, 'msg_late', 0.4)`, [r.job]); // the call that was still running
    await db.query(`update public.holds set release_after = now() - interval '1 second' where job_id = $1`, [r.job]);
    await svc(`select public.ledger_sweep_orphans()`);
    expect((await holdOf(r.job)).status).toBe("released");
    expect(await balance(alice)).toBeCloseTo(before - 0.4, 4);
    expect(Number((await one<{ d: string }>(`select debt as d from public.ledger_accounts where kind = 'user' and user_id = $1`, [alice])).d)).toBe(0);
  });

  it("refuses a job that isn't a quick ask; finishing twice is harmless", async () => {
    const acc = (await one<{ a: string }>(`select public.ledger_user_account($1) as a`, [alice])).a;
    const other = (await one<{ id: string }>(`insert into public.ai_jobs (payer_account_id, invoker_id, kind) values ($1, $2, 'request') returning id`, [acc, alice])).id;
    expect(await attempt(() => svc(`select public.quick_ask_finish($1, true)`, [other]))).toMatch(/not a quick ask/);
    const r = await start(alice, 0.01);
    await svc(`select public.quick_ask_finish($1, true)`, [r.job]);
    expect(await attempt(() => svc(`select public.quick_ask_finish($1, true)`, [r.job]))).toBe("ok");
    expect(await attempt(() => svc(`select public.quick_ask_finish($1, false)`, [r.job]))).toBe("ok");
    expect((await holdOf(r.job)).release_after).toBeNull();
  });

  it("both functions are service-role only", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      expect(await attempt(() => asRole(db, role, () => db.query(`select * from public.quick_ask_start($1, null, 0.01)`, [alice]), alice))).not.toBe("ok");
      expect(await attempt(() => asRole(db, role, () => db.query(`select public.quick_ask_finish(gen_random_uuid(), true)`), alice))).not.toBe("ok");
    }
  });
});
