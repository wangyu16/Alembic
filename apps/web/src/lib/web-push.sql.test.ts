/** Web push for Needs you (migration 0078; C8, web-push-v3.md): devices, the hourly claim, the pending feed. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
const as = <T,>(user: string, sql: string, p: unknown[] = []) => asRole(db, "authenticated", () => db.query<T>(sql, p), user);
async function attempt(fn: () => Promise<unknown>): Promise<"ok" | "refused"> { try { await fn(); return "ok"; } catch { return "refused"; } }
const ep = (n: string) => `https://push.example.net/send/${n}`;
const P256 = "B".repeat(87);
const AUTH = "a".repeat(22);
const subscribe = (user: string, endpoint: string, tz = "America/Chicago") =>
  as(user, `select public.push_subscribe($1, $2, $3, $4)`, [endpoint, P256, AUTH, tz]);
const raise = (pkg: string, kind: string, key: string, addressed: string[] = []) =>
  svc(`select public.needs_you_raise($1, $2, 'platform', $3, $4, 'Chapter 1', 'private-instructor/answers.md', false, $5::uuid[])`,
    [pkg, kind, key, JSON.stringify({ title: "Answer key text" }), addressed]);
interface Pending { user_id: string; time_zone: string; package_id: string; course_title: string; source: string; kind: string; addressed_to_me: boolean; can_decide: boolean; since: string; last_push_at: string | null }
const pending = async (user: string) => (await svc<Pending>(`select * from public.push_pending()`)).rows.filter((r) => r.user_id === user);

let owner: string, coauthor: string, stranger: string, pkg: string;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "pown"); coauthor = await seedUser(db, "pco"); stranger = await seedUser(db, "pstr");
  pkg = await seedPackage(db, { owner });
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, coauthor]);
}, 90_000);
afterAll(async () => { await db?.close(); });

describe("devices: a person sees and removes only their own", () => {
  it("adds this device, reads only own rows, removes only own rows", async () => {
    await subscribe(owner, ep("own-1"));
    await subscribe(coauthor, ep("co-1"));
    expect((await as<{ endpoint: string }>(owner, `select endpoint from public.push_subscriptions`)).rows.map((r) => r.endpoint)).toEqual([ep("own-1")]);
    expect((await as<{ endpoint: string }>(coauthor, `select endpoint from public.push_subscriptions`)).rows.map((r) => r.endpoint)).toEqual([ep("co-1")]);
    // Someone else's device: not seen, not removed.
    await as(coauthor, `delete from public.push_subscriptions where endpoint = $1`, [ep("own-1")]);
    expect((await svc(`select 1 from public.push_subscriptions where endpoint = $1`, [ep("own-1")])).rows).toHaveLength(1);
    // Own device: removed.
    await as(coauthor, `delete from public.push_subscriptions where endpoint = $1`, [ep("co-1")]);
    expect((await svc(`select 1 from public.push_subscriptions where endpoint = $1`, [ep("co-1")])).rows).toHaveLength(0);
  });

  it("refuses rows for someone else, changes, signed-out callers, and the worker's functions", async () => {
    expect(await attempt(() => as(coauthor, `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)`, [owner, ep("forged"), P256, AUTH]))).toBe("refused");
    expect(await attempt(() => as(coauthor, `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)`, [coauthor, ep("direct"), P256, AUTH]))).toBe("ok");
    expect(await attempt(() => as(owner, `update public.push_subscriptions set time_zone = 'UTC'`))).toBe("refused");
    expect(await attempt(() => asRole(db, "anon", () => db.query(`select public.push_subscribe($1, $2, $3, 'UTC')`, [ep("anon"), P256, AUTH])))).toBe("refused");
    expect(await attempt(() => asRole(db, "anon", () => db.query(`select * from public.push_subscriptions`)))).toBe("refused");
    for (const sql of [`select * from public.push_pending()`, `select * from public.push_devices('${owner}')`,
      `select public.push_claim('${owner}', '${pkg}', now())`, `select public.push_device_drop('${ep("own-1")}')`,
      `select public.push_device_ok('${ep("own-1")}')`, `select * from public.push_sent`]) {
      expect(await attempt(() => as(owner, sql))).toBe("refused");
    }
    // Not an address or a key: refused.
    expect(await attempt(() => as(owner, `select public.push_subscribe('http://insecure.example/x', $1, $2, 'UTC')`, [P256, AUTH]))).toBe("refused");
    expect(await attempt(() => as(owner, `select public.push_subscribe($1, 'not a key', $2, 'UTC')`, [ep("bad-key"), AUTH]))).toBe("refused");
    expect(await attempt(() => as(owner, `select public.push_subscribe($1, $2, $3, 'Europe/Paris; drop')`, [ep("bad-tz"), P256, AUTH]))).toBe("refused");
    await as(coauthor, `delete from public.push_subscriptions where endpoint = $1`, [ep("direct")]);
  });

  it("a device signed in again by someone else moves to them", async () => {
    await subscribe(coauthor, ep("shared"));
    await subscribe(stranger, ep("shared"));
    expect((await svc<{ user_id: string }>(`select user_id from public.push_subscriptions where endpoint = $1`, [ep("shared")])).rows).toEqual([{ user_id: stranger }]);
    await svc(`select public.push_device_drop($1)`, [ep("shared")]);
  });

  it("at most 10 devices a person; the same device again is not an eleventh", async () => {
    for (let i = 2; i <= 10; i++) await subscribe(owner, ep(`own-${i}`));
    expect((await svc(`select 1 from public.push_subscriptions where user_id = $1`, [owner])).rows).toHaveLength(10);
    expect(await attempt(() => subscribe(owner, ep("own-11")))).toBe("refused");
    expect(await attempt(() => as(owner, `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)`, [owner, ep("own-11"), P256, AUTH]))).toBe("refused");
    expect(await attempt(() => subscribe(owner, ep("own-3"), "Europe/Paris"))).toBe("ok");
    for (let i = 2; i <= 10; i++) await svc(`select public.push_device_drop($1)`, [ep(`own-${i}`)]);
    expect((await as<{ endpoint: string }>(owner, `select endpoint from public.push_subscriptions`)).rows.map((r) => r.endpoint)).toEqual([ep("own-1")]);
  });

  it("the worker drops a rejected device and marks a working one", async () => {
    await subscribe(coauthor, ep("co-2"));
    await svc(`select public.push_device_ok($1)`, [ep("co-2")]);
    expect((await svc<{ last_ok_at: string | null }>(`select last_ok_at from public.push_subscriptions where endpoint = $1`, [ep("co-2")])).rows[0]!.last_ok_at).not.toBeNull();
    expect((await svc<{ endpoint: string }>(`select * from public.push_devices($1)`, [coauthor])).rows.map((r) => r.endpoint)).toEqual([ep("co-2")]);
    await svc(`select public.push_device_drop($1)`, [ep("co-2")]);
    expect((await svc(`select * from public.push_devices($1)`, [coauthor])).rows).toHaveLength(0);
  });
});

describe("what is pending, and the hourly claim", () => {
  it("lists new live items for everyone or for the person, and their own finished requests; nothing from before push was on", async () => {
    await raise(pkg, "question", "old-q");
    // Push was turned on after that item.
    await db.query(`update public.needs_you set created_at = now() - interval '10 minutes' where dedupe_key = 'old-q'`);
    await db.query(`update public.push_subscriptions set created_at = now() - interval '5 minutes' where user_id = $1`, [owner]);
    await subscribe(coauthor, ep("co-3"));
    await db.query(`update public.push_subscriptions set created_at = now() - interval '5 minutes' where user_id = $1`, [coauthor]);
    await raise(pkg, "question", "q1");
    await raise(pkg, "approve", "a1"); // for everyone, an owner kind
    await raise(pkg, "problem", "p1", [owner]); // addressed to the owner only
    await db.query(`insert into public.agent_sessions (id, package_id, state) values ('as-pushpushpush', $1, 'idle')`, [pkg]);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, ended_at) values ('aj-pushdone0001', 'as-pushpushpush', $1, $2, 'invoker', 'Tidy chapter 1', 'done', 5, now())`, [pkg, coauthor]);
    // An automatic run (paid by the course) is not the person's request.
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, automatic, payer, rights_cap, task, status, budget_credits, ended_at) values ('aj-pushauto0001', 'as-pushpushpush', $1, $2, true, 'course', 'co-author', 'Auto', 'failed', 5, now())`, [pkg, coauthor]);

    const own = await pending(owner);
    expect(own.map((r) => `${r.source}:${r.kind}:${r.addressed_to_me}:${r.can_decide}`).sort())
      .toEqual(["item:approve:false:true", "item:problem:true:true", "item:question:false:true"]);
    expect(own[0]!.time_zone).toBe("America/Chicago");
    expect(own[0]!.course_title).toBeTruthy();
    const co = await pending(coauthor);
    expect(co.map((r) => `${r.source}:${r.kind}:${r.can_decide}`).sort()).toEqual(["item:approve:false", "item:question:true", "job:done:true"]);
    // No text or path leaves the feed.
    expect(JSON.stringify([...own, ...co])).not.toMatch(/Answer key|private-instructor|Tidy chapter/);
    // Answered items no longer count.
    await db.query(`update public.needs_you set state = 'answered' where dedupe_key = 'q1'`);
    expect((await pending(owner)).map((r) => r.kind).sort()).toEqual(["approve", "problem"]);
    expect((await pending(stranger))).toHaveLength(0);
  });

  it("a claim moves the cursor and holds the next for an hour", async () => {
    const through = (await svc<{ m: string }>(`select max(created_at)::text as m from public.needs_you where package_id = $1`, [pkg])).rows[0]!.m;
    expect((await svc<{ push_claim: boolean }>(`select public.push_claim($1, $2, $3)`, [owner, pkg, through])).rows[0]!.push_claim).toBe(true);
    expect(await pending(owner)).toHaveLength(0);
    expect((await svc<{ push_claim: boolean }>(`select public.push_claim($1, $2, $3)`, [owner, pkg, through])).rows[0]!.push_claim).toBe(false);
    await raise(pkg, "review", "r1");
    const after = await pending(owner);
    expect(after.map((r) => r.kind)).toEqual(["review"]);
    expect(after[0]!.last_push_at).not.toBeNull();
    await db.query(`update public.push_sent set last_push_at = now() - interval '61 minutes' where user_id = $1`, [owner]);
    expect((await svc<{ push_claim: boolean }>(`select public.push_claim($1, $2, now())`, [owner, pkg])).rows[0]!.push_claim).toBe(true);
    expect(await pending(owner)).toHaveLength(0);
  });

  it("someone with push off gets nothing; turning it off stops the feed", async () => {
    await as(coauthor, `delete from public.push_subscriptions`);
    expect(await pending(coauthor)).toHaveLength(0);
  });
});
