/**
 * Extension seams (migration 0099; docs/specs/v3/extension-seams-v3.md): Needs-you kinds as data, fail-closed
 * deciders, one rank order, generic answers, payload.v, and the ready-made task a job came from.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { AGENT_TOOL_IDS, DEFAULT_SITE_TYPE, mayDecideKind, NEEDS_YOU_KINDS } from "@alembic/package-contract";
import { applyMigrationsFrom, asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string, deputy: string, co: string, pkg: string;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
let n = 0;
const raise = async (kind: string, payload: object = {}, o: { pkg?: string; addressed?: string[] } = {}) =>
  (await svc<{ id: string | null }>(`select public.needs_you_raise($1, $2, 'platform', $3, $4::jsonb, null, null, false, $5::uuid[]) as id`,
    [o.pkg ?? pkg, kind, `k${++n}`, JSON.stringify(payload), o.addressed ?? []])).rows[0]!.id!;
const answer = async (user: string, id: string, a: object = { decision: "seen" }): Promise<string> => {
  try { await asRole(db, "authenticated", () => db.query(`select public.needs_you_answer($1, $2::jsonb)`, [id, JSON.stringify(a)]), user); return "ok"; }
  catch (e) { return (e as Error).message; }
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "xo"); deputy = await seedUser(db, "xd"); co = await seedUser(db, "xc");
  pkg = await seedPackage(db, { owner });
  await db.query(`insert into public.course_members (package_id, user_id, role, deputy_until) values ($1, $2, 'co-author', now() + interval '30 days'), ($1, $3, 'co-author', null)`, [pkg, deputy, co]);
}, 400_000);
afterAll(async () => { await db?.close(); });

describe("[ES-1] the kinds are one table", () => {
  it("[ES-1a] the database's kinds are the registry's: same ids, labels, ranks and deciders", async () => {
    const rows = (await db.query<{ id: string; label: string; rank: number; decider: string }>(`select id, label, rank, decider from public.needs_you_kinds order by id`)).rows;
    expect(rows).toEqual(NEEDS_YOU_KINDS.map((k) => ({ id: k.id, label: k.label, rank: k.rank, decider: k.decider })).sort((a, b) => a.id.localeCompare(b.id)));
    // Every kind of the code registry has the page's own card; a kind added as data has none (it answers {choice}).
    const own = (await db.query<{ id: string }>(`select id from public.needs_you_kinds where own_card order by id`)).rows.map((r) => r.id);
    expect(own).toEqual(NEEDS_YOU_KINDS.map((k) => k.id).sort());
  });

  it("[ES-1b] every existing kind keeps its decider: owner, deputy and co-author answer as before (and as mayDecideKind says)", async () => {
    const before: Record<string, [boolean, boolean, boolean]> = {
      approve: [true, true, false], "to-confirm": [true, true, false], suggestion: [true, true, false], update: [true, true, false],
      reconnect: [true, true, false], ready: [true, true, false], "method-version": [true, false, false],
      question: [true, true, true], problem: [true, true, true], review: [true, true, true], "both-changed": [true, true, true],
      credit: [true, true, true], "edited-elsewhere": [true, true, true], "unsaved-changes": [true, true, true],
    };
    for (const k of NEEDS_YOU_KINDS) {
      const got = [];
      for (const [who, role] of [[owner, "owner"], [deputy, "deputy"], [co, "co-author"]] as const) {
        const ok = (await answer(who, await raise(k.id, { materials: true }))) === "ok";
        expect(ok, `${k.id} ${role}`).toBe(mayDecideKind(k.id, role));
        got.push(ok);
      }
      expect(got, k.id).toEqual(before[k.id]);
    }
  });

  it("[ES-1c] a kind not in the table can't be raised; a kind added as data is the owner's or deputy's unless its row says otherwise", async () => {
    expect(await raise("addon-unregistered").then(() => "ok", () => "refused")).toBe("refused");
    await db.query(`insert into public.needs_you_kinds (id, label) values ('addon-check', 'A check from an add-on')`);
    const a = await raise("addon-check");
    expect(await answer(co, a, { choice: "OK" })).toMatch(/owner \(or deputy\)/);
    expect(await answer(deputy, a, { choice: "OK" })).toBe("ok");
    await db.query(`insert into public.needs_you_kinds (id, label, decider) values ('addon-owner', 'Owner only', 'owner')`);
    const b = await raise("addon-owner");
    expect(await answer(deputy, b, { choice: "OK" })).toMatch(/Only the owner can decide/);
    expect(await answer(owner, b, { choice: "OK" })).toBe("ok");
  });

  it("[ES-1d] SECURITY: the decider fails closed; a kind with no row would be the owner's or deputy's, never any member's", async () => {
    const r = (k: string, role: string | null) => svc<{ ok: boolean }>(`select public.needs_you_role_decides($1, $2) as ok`, [k, role]).then((x) => x.rows[0]!.ok);
    expect(await r("no-such-kind", "co-author")).toBe(false);
    expect(await r("no-such-kind", "deputy")).toBe(true);
    expect(await r("question", null)).toBe(false);
    // Nobody signed in may call the helpers or write the table.
    expect(await asRole(db, "authenticated", () => db.query(`select public.needs_you_decider('x')`), co).then(() => "ok", () => "refused")).toBe("refused");
    expect(await asRole(db, "authenticated", () => db.query(`insert into public.needs_you_kinds (id, label) values ('forged', 'x')`), owner).then(() => "ok", () => "refused")).toBe("refused");
    expect((await asRole(db, "authenticated", () => db.query(`select id from public.needs_you_kinds`), co)).rows.length).toBeGreaterThanOrEqual(13);
  });

  it("[ES-1e] one rank order: the checkpoint reads the table's ranks (a blocker before a question, a question before information)", async () => {
    const p = await seedPackage(db, { owner });
    await raise("edited-elsewhere", {}, { pkg: p });
    await raise("question", {}, { pkg: p });
    await raise("credit", {}, { pkg: p }); // ranked 4 by the old checkpoint, 1 by the email: now 1 in both
    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = (await svc<{ id: string }>(`select public.needs_you_checkpoint($1, $2) as id`, [p, i + 1])).rows[0]!.id;
      order.push((await db.query<{ kind: string }>(`select kind from public.needs_you where id = $1`, [id])).rows[0]!.kind);
    }
    expect(order).toEqual(["credit", "question", "edited-elsewhere"]);
  });
});

describe("[ES-2] generic answers and payload.v", () => {
  it("[ES-2a] an answer {choice} must be one of the item's choices, or OK when it has none", async () => {
    const withChoices = await raise("to-confirm", { title: "Pick", choices: ["Keep", "Drop"] });
    expect(await answer(owner, withChoices, { choice: "Other" })).toMatch(/one of the choices/);
    expect(await answer(owner, withChoices, { choice: ["Keep"] })).toMatch(/one of the choices/);
    expect(await answer(owner, withChoices, { choice: "Keep" })).toBe("ok");
    const plain = await raise("to-confirm");
    expect(await answer(owner, plain, { choice: "Sure" })).toMatch(/one of the choices/);
    expect(await answer(owner, plain, { choice: "OK" })).toBe("ok");
    // Answers to an item without choices are unchanged.
    expect(await answer(owner, await raise("to-confirm"), { decision: "confirmed" })).toBe("ok");
  });

  it("[ES-2c] SECURITY (audit L3): a kind outside the code registry, or any item that sets payload.choices, is answered only by {choice}", async () => {
    await db.query(`insert into public.needs_you_kinds (id, label, decider) values ('addon-poll', 'Poll', 'member')`);
    const poll = await raise("addon-poll", { title: "t", choices: ["Yes", "No"] });
    expect(await answer(co, poll, { decision: "approved", anything: 1 })).toMatch(/one of the choices/);
    expect(await answer(co, poll, { choice: "Maybe" })).toMatch(/one of the choices/);
    const bare = await raise("addon-poll", { title: "t" });
    expect(await answer(co, bare, { decision: "approved" })).toMatch(/one of the choices/);
    expect(await answer(co, bare, { choice: "OK" })).toBe("ok");
    const known = await raise("to-confirm", { choices: ["A"] });
    expect(await answer(owner, known, { decision: "confirmed" })).toMatch(/one of the choices/);
    expect(await answer(owner, known, { choice: "A" })).toBe("ok");
    expect(await answer(co, await raise("addon-poll", { choices: ["Yes"] }), { choice: "Yes" })).toBe("ok");
  });

  it("[ES-2d] at most 6 choices: more are refused when raised, and only the first 6 of an older item answer", async () => {
    const seven = ["a", "b", "c", "d", "e", "f", "seventh"];
    expect(await raise("to-confirm", { choices: seven }).then(() => "ok", (e: Error) => e.message)).toMatch(/at most 6 choices/);
    expect(await raise("to-confirm", { choices: ["a", 3] }).then(() => "ok", (e: Error) => e.message)).toMatch(/choices/);
    expect(await raise("to-confirm", { choices: "a" }).then(() => "ok", (e: Error) => e.message)).toMatch(/choices/);
    // An item written before the cap (straight into the table) still answers only by its first 6.
    const old = (await db.query<{ id: string }>(`insert into public.needs_you (package_id, kind, origin, dedupe_key, payload) values ($1, 'to-confirm', 'platform', 'old-seven', $2::jsonb) returning id`,
      [pkg, JSON.stringify({ choices: seven })])).rows[0]!.id;
    expect(await answer(owner, old, { choice: "seventh" })).toMatch(/one of the choices/);
    expect(await answer(owner, old, { choice: "f" })).toBe("ok");
  });

  it("[ES-2b] a raised item's payload carries its version: 1 unless the raiser says another", async () => {
    const a = await raise("problem", { title: "x" });
    const b = await raise("problem", { title: "y", v: 2 });
    const v = async (id: string) => (await db.query<{ v: unknown }>(`select payload -> 'v' as v from public.needs_you where id = $1`, [id])).rows[0]!.v;
    expect(await v(a)).toBe(1);
    expect(await v(b)).toBe(2);
  });
});

describe("[ES-3] the email and the push read the kinds", () => {
  it("[ES-3a] notify_items: can_decide from the decider (method-version: the owner only), with the kind's label and rank", async () => {
    const p = await seedPackage(db, { owner });
    await db.query(`insert into public.course_members (package_id, user_id, role, deputy_until) values ($1, $2, 'co-author', now() + interval '30 days')`, [p, deputy]);
    await raise("method-version", { title: "m" }, { pkg: p });
    await raise("addon-check", { title: "a" }, { pkg: p });
    const rows = async (u: string) => (await svc<{ kind: string; can_decide: boolean; label: string; rank: number }>(`select kind, can_decide, label, rank from public.notify_items($1) where package_id = $2 order by kind`, [u, p])).rows;
    expect(await rows(deputy)).toEqual([
      { kind: "addon-check", can_decide: true, label: "A check from an add-on", rank: 3 },
      { kind: "method-version", can_decide: false, label: "Course checks can be updated", rank: 3 }, // offered to a deputy before 0099
    ]);
    expect((await rows(owner)).every((r) => r.can_decide)).toBe(true);
  });
});

describe("[ES-4] a job records the ready-made task it came from", () => {
  it("[ES-4a] task_id and task_source go together; members read them", async () => {
    await db.query(`insert into public.agent_sessions (id, package_id) values ('as-esx000000001', $1) on conflict do nothing`, [pkg]);
    const ins = (id: string, taskId: string | null, source: string | null) => db.query(
      `insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, task_id, task_source)
       values ($1, (select id from public.agent_sessions where package_id = $2), $2, $3, 'invoker', 'Task from the course type: Up.\n\nGo.', 'done', 40, $4, $5)`,
      [id, pkg, owner, taskId, source]).then(() => "ok", () => "refused");
    expect(await ins("aj-esa000000001", "upgrade", null)).toBe("refused");
    expect(await ins("aj-esa000000002", null, "type")).toBe("refused");
    expect(await ins("aj-esa000000003", "upgrade", "elsewhere")).toBe("refused");
    expect(await ins("aj-esa000000004", "upgrade", "type")).toBe("ok");
    expect(await ins("aj-esa000000005", null, null)).toBe("ok"); // a job from a typed request, or from before 0099
    const read = (await asRole(db, "authenticated", () => db.query<{ task_id: string | null; task_source: string | null }>(
      `select task_id, task_source from public.agent_jobs where id = 'aj-esa000000004'`), co)).rows;
    expect(read).toEqual([{ task_id: "upgrade", task_source: "type" }]);
  });

  it("[ES-4b] an add-on's task id is the add-on's id, a colon and the task's (contract draft 15), e.g. course-website:prepare-term (audit M3)", async () => {
    const ins = (id: string, taskId: string) => db.query(
      `insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, task_id, task_source)
       values ($1, (select id from public.agent_sessions where package_id = $2), $2, $3, 'invoker', 'x', 'done', 40, $4, 'addon')`,
      [id, pkg, owner, taskId]).then(() => "ok", () => "refused");
    expect(await ins("aj-esb000000001", "course-website:prepare-term")).toBe("ok");
    expect(await ins("aj-esb000000002", "a:b:c")).toBe("refused");
    expect(await ins("aj-esb000000003", ":prepare-term")).toBe("refused");
    expect(await ins("aj-esb000000004", "course-website:")).toBe("refused");
    expect(await ins("aj-esb000000005", "Course-Website:x")).toBe("refused");
  });

  it("[ES-17a] a job records the commands it was granted; none given: every command (today's grant, with fetch); only known-looking ids", async () => {
    const def = (await db.query<{ tools: string[] }>(`select tools from public.agent_jobs where id = 'aj-esa000000005'`)).rows[0]!.tools;
    expect(def).toEqual([...AGENT_TOOL_IDS]);
    const ins = (id: string, tools: string[]) => db.query(
      `insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, tools)
       values ($1, (select id from public.agent_sessions where package_id = $2), $2, $3, 'invoker', 'x', 'done', 40, $4::text[])`,
      [id, pkg, owner, tools]).then(() => "ok", () => "refused");
    expect(await ins("aj-esc000000001", ["read", "handin"])).toBe("ok");
    expect(await ins("aj-esc000000002", ["Bad Id"])).toBe("refused");
    expect(await ins("aj-esc000000003", Array.from({ length: 21 }, (_, k) => `t${k}`))).toBe("refused");
    // Members may read the grant; nobody signed in writes it.
    expect((await asRole(db, "authenticated", () => db.query<{ tools: string[] }>(`select tools from public.agent_jobs where id = 'aj-esc000000001'`), co)).rows).toEqual([{ tools: ["read", "handin"] }]);
    expect(await asRole(db, "authenticated", () => db.query(`update public.agent_jobs set tools = array['fetch'] where id = 'aj-esc000000001'`), owner).then(() => "ok", () => "refused")).toBe("refused");
  });
});

describe("[ES-18] a course's type changes only in Alembic (audit L1)", () => {
  it("[ES-18a] the owner can't rewrite packages.manifest's type through the column grant; other manifest changes, the same type, and none-as-the-default still go", async () => {
    const p = await seedPackage(db, { owner });
    const upd = (who: string, sql: string) => asRole(db, "authenticated", () => db.query(sql, [p]), who).then(() => "ok", (e: Error) => e.message);
    await db.query(`update public.packages set manifest = jsonb_build_object('title', 'C') where id = $1`, [p]);
    // No type recorded, then the default written: the same type (every course before types were recorded follows it).
    expect(await upd(owner, `update public.packages set manifest = manifest || '{"type": "${DEFAULT_SITE_TYPE}"}'::jsonb where id = $1`)).toBe("ok");
    expect(await upd(owner, `update public.packages set manifest = manifest || '{"title": "C2"}'::jsonb where id = $1`)).toBe("ok");
    expect(await upd(owner, `update public.packages set manifest = jsonb_set(manifest, '{type}', '"other@1"') where id = $1`)).toMatch(/course type/);
    expect(await upd(owner, `update public.packages set manifest = manifest - 'type' where id = $1`)).toBe("ok"); // none reads as the default
    await db.query(`update public.packages set manifest = jsonb_set(manifest, '{type}', '"other@1"') where id = $1`, [p]);
    expect(await upd(owner, `update public.packages set manifest = manifest - 'type' where id = $1`)).toMatch(/course type/);
    expect(await upd(owner, `update public.packages set manifest = '{}'::jsonb where id = $1`)).toMatch(/course type/);
    // The service role (Alembic's own projection) may.
    expect(await asRole(db, "service_role", () => db.query(`update public.packages set manifest = jsonb_set(manifest, '{type}', '"${DEFAULT_SITE_TYPE}"') where id = $1`, [p])).then(() => "ok", (e: Error) => e.message)).toBe("ok");
    expect((await db.query<{ t: string }>(`select manifest->>'type' as t from public.packages where id = $1`, [p])).rows[0]!.t).toBe(DEFAULT_SITE_TYPE);
  });
});

describe("[ES-5] the migration upgrades a database that already has items", () => {
  it("[ES-5a] items of every kind raised before 0099 stay; the fixed list is gone and the reference is in its place", async () => {
    let old = await freshDatabase({ before: "0099" });
    const o = await seedUser(old, "upo");
    const p = await seedPackage(old, { owner: o });
    // The kinds that existed before 0099 (kinds added as rows later, e.g. 0107's unsaved-changes, didn't).
    const BEFORE_0099 = NEEDS_YOU_KINDS.filter((k) => k.id !== "unsaved-changes");
    for (const k of BEFORE_0099) {
      await asRole(old, "service_role", () => old.query(`select public.needs_you_raise($1, $2, 'platform', $3, '{}'::jsonb)`, [p, k.id, `old-${k.id}`]));
    }
    old = await applyMigrationsFrom(old, "0099");
    try {
      expect((await old.query<{ n: number }>(`select count(*)::int as n from public.needs_you where package_id = $1`, [p])).rows[0]!.n).toBe(BEFORE_0099.length);
      const defs = (await old.query<{ d: string }>(`select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.needs_you'::regclass`)).rows.map((r) => r.d);
      expect(defs.some((d) => /FOREIGN KEY \(kind\) REFERENCES (public\.)?needs_you_kinds\(id\)/.test(d))).toBe(true);
      expect(defs.some((d) => /'method-version'/.test(d))).toBe(false); // the CHECK list is gone
      expect(defs.some((d) => /origin = 'platform'/.test(d))).toBe(true); // the agent still only asks questions
    } finally {
      await old.close();
    }
  }, 400_000);
});
