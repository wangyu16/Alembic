/**
 * Hand-outs on real Postgres (PGlite, every migration; migration 0084; hand-out-v3 claims H.1–H.4, H.10–H.12): only
 * the owner, one open hand-out, refused while the assistant works, the pause and the resume, a return claimed once
 * per folder, finished or refused by the queue's outcome, queued entries tied and marked once, the 30-day reminder.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
let db: PGlite;
vi.mock("@/lib/db", () => ({ directDb: () => ({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows }) }) }));
const { queueAssistantJob } = await import("./assistant-jobs");

const sql: SqlClient = { query: async <T,>(text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as T[] }) };
const HEAD = "a".repeat(40);
const V = (c: string) => c.repeat(64);
let owner: string, deputy: string, co: string, pkg: string;

async function start(p: string, by: string, files: Record<string, string> = { "study-guide/gases.md": `t:${V("1")}`, "assets/gases/f.png": `b:${"b".repeat(40)}` }) {
  const { rows } = await db.query<{ r: { id: string; existing: boolean } }>(
    `select public.handout_start($1, $2::uuid, $3, $4, 3, '[]'::jsonb, $5::text::jsonb) as r`, [p, by, HEAD, V("e"), JSON.stringify(files)]);
  return rows[0]!.r;
}
const state = async (p: string) => (await db.query<{ state: string }>(`select state from public.agent_sessions where package_id = $1`, [p])).rows[0]?.state;
const handout = async (id: string) => (await db.query<{ state: string; ended_how: string | null }>(`select state, ended_how from public.handouts where id = $1`, [id])).rows[0]!;
const begin = async (h: string, by: string, s: string) => (await db.query<{ r: { id: string; status: string; late: boolean; repeat: boolean; attempt: number } }>(`select public.handback_begin($1::uuid, $2::uuid, $3) as r`, [h, by, s])).rows[0]!.r;
const queueRow = (p: string, idem: string) => new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem, payload: { files: [] } });

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  deputy = await seedUser(db, "dep");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  await db.query(`insert into public.course_members (package_id, user_id, role, deputy_until) values ($1, $2, 'co-author', now() + interval '30 days'), ($1, $3, 'co-author', null)`, [pkg, deputy, co]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("handing out (H.1–H.4)", () => {
  it("only the owner: the deputy and a co-author are refused, and nothing is recorded", async () => {
    await expect(start(pkg, deputy)).rejects.toThrow(/Only the course owner/);
    await expect(start(pkg, co)).rejects.toThrow(/Only the course owner/);
    expect((await db.query(`select 1 from public.handouts where package_id = $1`, [pkg])).rows).toHaveLength(0);
  });

  it("refused while the assistant is working on the course", async () => {
    const p = await seedPackage(db, { owner });
    await db.query(`insert into public.agent_sessions (id, package_id, state) values ('as-busybusybusy', $1, 'running')`, [p]);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ('aj-busybusybusy', 'as-busybusybusy', $1, $2, 'invoker', 'x', 'running', 5)`, [p, owner]);
    await expect(start(p, owner)).rejects.toThrow(/assistant-busy/);
  });

  it("the owner hands out once: the assistant pauses, text versions are remembered at the hand-out commit; asked again, the same hand-out", async () => {
    const a = await start(pkg, owner);
    expect(a.existing).toBe(false);
    expect(await state(pkg)).toBe("paused:handout");
    const v = await db.query<{ version: string; commit_sha: string }>(`select version, commit_sha from public.doc_versions where package_id = $1`, [pkg]);
    expect(v.rows).toEqual([{ version: V("1"), commit_sha: HEAD }]); // the picture isn't a text version
    const b = await start(pkg, owner);
    expect(b).toMatchObject({ id: a.id, existing: true });
    // A request while the course is out is refused, never queued to run (and be charged) later (blind round H, 6).
    const jobsBefore = (await db.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where package_id = $1`, [pkg])).rows[0]!.n;
    expect(await queueAssistantJob(pkg, co, "Check chapter 1", 40)).toMatch(/on its owner's computer.*Nothing was started or charged/);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where package_id = $1`, [pkg])).rows[0]!.n).toBe(jobsBefore);
  });

  it("members see the hand-out (the banner), not its file list", async () => {
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges where table_name = 'handouts' and grantee = 'authenticated' and privilege_type = 'SELECT'`);
    expect(cols.rows.map((r) => r.column_name).sort()).toEqual(["at", "by_user", "ended_at", "ended_how", "id", "package_id", "state"]);
  });
});

describe("returns (H.10)", () => {
  it("a co-author can't bring it back; the owner's folder is claimed once; another folder waits while one comes back", async () => {
    const h = (await start(pkg, owner)).id;
    await expect(begin(h, co, V("f"))).rejects.toThrow(/Only the course owner/);
    const b1 = await begin(h, owner, V("f"));
    expect(b1).toMatchObject({ status: "checking", late: false, repeat: false });
    expect((await handout(h)).state).toBe("returning");
    expect(await begin(h, owner, V("f"))).toMatchObject({ id: b1.id, repeat: true });
    await expect(begin(h, owner, V("d"))).rejects.toThrow(/returning/);
  });

  it("finished only when every change landed: the hand-out is back and the assistant goes on; the same folder again is a repeat", async () => {
    const h = (await db.query<{ id: string }>(`select id::text from public.handouts where package_id = $1 and state = 'returning'`, [pkg])).rows[0]!.id;
    const b = await begin(h, owner, V("f"));
    const r1 = await queueRow(pkg, `handback:${b.id}:${b.attempt}:0`), r2 = await queueRow(pkg, `handback:${b.id}:${b.attempt}:1`);
    await db.query(`select public.handback_staged($1::uuid, $2::uuid[], '{"changed":1}'::jsonb)`, [b.id, [r1, r2]]);
    await db.query(`update public.write_queue set status = 'done' where id = $1`, [r1]);
    expect((await db.query<{ n: number }>(`select public.handback_advance() as n`)).rows[0]!.n).toBe(0);
    expect(await state(pkg)).toBe("paused:handout");
    await db.query(`update public.write_queue set status = 'done' where id = $1`, [r2]);
    expect((await db.query<{ n: number }>(`select public.handback_advance($1::uuid) as n`, [b.id])).rows[0]!.n).toBe(1);
    expect(await handout(h)).toMatchObject({ state: "back", ended_how: "returned" });
    expect(await state(pkg)).toBe("idle");
    expect(await begin(h, owner, V("f"))).toMatchObject({ id: b.id, status: "done", repeat: true });
    // Another folder of that hand-out now: content only.
    expect(await begin(h, owner, V("c"))).toMatchObject({ late: true, repeat: false });
  });

  it("a change that didn't land refuses the return with its reason, and the course is out again", async () => {
    const h = (await start(pkg, owner)).id;
    const b = await begin(h, owner, V("9"));
    const r = await queueRow(pkg, `handback:${b.id}:${b.attempt}:0`);
    await db.query(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb)`, [b.id, [r]]);
    await db.query(`update public.write_queue set status = 'refused', result = '{"reason":"private/coursewerk/LOG.jsonl: the record changed"}' where id = $1`, [r]);
    await db.query(`select public.handback_advance()`);
    const row = (await db.query<{ status: string; message: string; problems: string[] }>(`select status, message, problems from public.handbacks where id = $1`, [b.id])).rows[0]!;
    // A plain outcome for the owner; the queue's own reason kept for diagnosis.
    expect(row).toMatchObject({ status: "refused", message: expect.stringContaining("review history changed in Alembic"), problems: [expect.stringContaining("the record changed")] });
    expect(row.message).not.toMatch(/LOG\.jsonl|private\//);
    expect((await handout(h)).state).toBe("out");
    // The same folder again is checked again (not a repeat of the refusal).
    expect(await begin(h, owner, V("9"))).toMatchObject({ id: b.id, status: "checking", repeat: false });
    await db.query(`select public.handback_refuse($1::uuid, 'failed', 'stopped', null)`, [b.id]);
    expect((await handout(h)).state).toBe("out");
  });
});

describe("queued entries and taking back (H.11, H.4)", () => {
  it("entries wait while out; take back ends it, but the assistant waits until they're appended; tied once, marked once", async () => {
    const h = (await db.query<{ id: string }>(`select id::text from public.handouts where package_id = $1 and state = 'out'`, [pkg])).rows[0]!.id;
    const q = async (n: number) => (await db.query<{ s: string | null }>(`select public.handout_queue_log_entry($1, $2::text::jsonb)::text as s`, [pkg, JSON.stringify({ type: "revision", party: { role: "instructor", name: "Ana" }, payload: { n } })])).rows[0]!.s;
    const s1 = await q(1), s2 = await q(2);
    expect(Number(s2)).toBeGreaterThan(Number(s1));
    await expect(db.query(`select public.handout_take_back($1, $2::uuid)`, [pkg, co])).rejects.toThrow(/Only the course owner/);
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [pkg, owner]);
    expect(await handout(h)).toMatchObject({ state: "taken-back", ended_how: "taken-back" });
    expect(await state(pkg)).toBe("paused:handout"); // two entries still to append
    expect(await q(3)).toBeNull(); // no open hand-out: an entry goes straight to the log

    const row = await queueRow(pkg, "log-append-test");
    expect((await db.query<{ n: number }>(`select public.queued_log_tie($1::uuid, $2, $3, $4::uuid) as n`, [h, s1, s2, row])).rows[0]!.n).toBe(2);
    expect((await db.query<{ n: number }>(`select public.queued_log_tie($1::uuid, $2, $3, $4::uuid) as n`, [h, s1, s2, row])).rows[0]!.n).toBe(0);
    await db.query(`select public.queued_log_settle($1::uuid)`, [h]);
    expect(await state(pkg)).toBe("paused:handout"); // not landed yet
    await db.query(`update public.write_queue set status = 'refused' where id = $1`, [row]);
    await db.query(`select public.queued_log_settle($1::uuid)`, [h]);
    const untied = await db.query<{ append_row: string | null }>(`select append_row::text from public.queued_log_entries where handout_id = $1`, [h]);
    expect(untied.rows.every((r) => r.append_row === null)).toBe(true);
    expect((await db.query<{ n: number }>(`select append_attempts as n from public.handouts where id = $1`, [h])).rows[0]!.n).toBe(1);

    const row2 = await queueRow(pkg, "log-append-test-2");
    await db.query(`select public.queued_log_tie($1::uuid, $2, $3, $4::uuid)`, [h, s1, s2, row2]);
    await db.query(`update public.write_queue set status = 'done' where id = $1`, [row2]);
    expect((await db.query<{ n: number }>(`select public.queued_log_settle($1::uuid) as n`, [h])).rows[0]!.n).toBe(2);
    expect((await db.query<{ n: number }>(`select public.queued_log_settle($1::uuid) as n`, [h])).rows[0]!.n).toBe(0);
    expect(await state(pkg)).toBe("idle");
    await expect(db.query(`select public.handout_take_back($1, $2::uuid)`, [pkg, owner])).rejects.toThrow(/not-out/);
  });
});

describe("the 30-day reminder (H.12)", () => {
  it("once per 30 days, for the owner; ended hand-outs remind nobody", async () => {
    const p = await seedPackage(db, { owner });
    const h = (await start(p, owner)).id;
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(0);
    await db.query(`update public.handouts set at = now() - interval '31 days' where id = $1`, [h]);
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(1);
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(0);
    const item = (await db.query<{ kind: string; addressed_to: string[]; payload: { title: string } }>(`select kind, addressed_to, payload from public.needs_you where package_id = $1`, [p])).rows;
    expect(item).toHaveLength(1);
    expect(item[0]).toMatchObject({ kind: "to-confirm", addressed_to: [owner], payload: { title: "The course has been on your computer for 30 days" } });
    await db.query(`update public.needs_you set state = 'answered' where package_id = $1`, [p]);
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(0);
    await db.query(`update public.handouts set at = now() - interval '61 days' where id = $1`, [h]);
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(1);
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    expect((await db.query(`select 1 from public.needs_you where package_id = $1 and state in ('waiting', 'shown')`, [p])).rows).toHaveLength(0);
    expect((await db.query<{ n: number }>(`select public.handout_reminders() as n`)).rows[0]!.n).toBe(0);
  });
});

describe("a return that stops leaves nothing to land later (audit round 1, items 2 and 6)", () => {
  it("taken back while coming in: the return stops, its changes not yet started are bounced; staging after that stops too", async () => {
    const p = await seedPackage(db, { owner });
    const h = (await start(p, owner)).id;
    const b = await begin(h, owner, V("5"));
    const key = (k: number) => `handback:${b.id}:${(b as { attempt?: number }).attempt ?? 1}:${k}`;
    const r0 = await new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem: key(0), payload: { files: [] } });
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    expect(await handout(h)).toMatchObject({ state: "taken-back" });
    expect((await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [r0])).rows[0]!.status).toBe("bounced");
    // The request that was staging goes on queueing, then learns it was stopped: what it queued is bounced too.
    const r1 = await new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem: key(1), payload: { files: [] } });
    expect((await db.query<{ ok: boolean }>(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb) as ok`, [b.id, [r0, r1]])).rows[0]!.ok).toBe(false);
    expect((await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [r1])).rows[0]!.status).toBe("bounced");
    expect((await db.query<{ status: string }>(`select status from public.handbacks where id = $1`, [b.id])).rows[0]!.status).toBe("refused");
  });

  it("each check of the same zip is a new attempt; a read-only course takes no return", async () => {
    const p = await seedPackage(db, { owner });
    const h = (await start(p, owner)).id;
    const a1 = await begin(h, owner, V("4")) as { id: string; attempt?: number };
    await db.query(`select public.handback_refuse($1::uuid, 'refused', 'x', null)`, [a1.id]);
    const a2 = await begin(h, owner, V("4")) as { id: string; attempt?: number };
    expect(a2.id).toBe(a1.id);
    expect(a2.attempt).toBe((a1.attempt ?? 1) + 1);
    await db.query(`select public.handback_refuse($1::uuid, 'refused', 'x', null)`, [a2.id]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [p]);
    await expect(begin(h, owner, V("4"))).rejects.toThrow(/read-only/);
  });
});

describe("an entry Coursewerk won't write never blocks (audit round 2)", () => {
  it("set aside with its reason: the next hand-out may start and the assistant goes on", async () => {
    const p = await seedPackage(db, { owner });
    const h = (await start(p, owner)).id;
    const seq = (await db.query<{ s: string }>(`select public.handout_queue_log_entry($1, '{"type":"nope","party":{},"payload":{}}'::jsonb)::text as s`, [p])).rows[0]!.s;
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    await expect(start(p, owner)).rejects.toThrow(/entries-pending/);
    expect(await state(p)).toBe("paused:handout");
    await db.query(`select public.queued_log_set_aside($1::uuid, $2::bigint, 'refusing log record: unknown log record type')`, [h, seq]);
    expect(await state(p)).toBe("idle");
    const row = (await db.query<{ failure: string; appended_at: string | null }>(`select failure, appended_at from public.queued_log_entries where handout_id = $1`, [h])).rows[0]!;
    expect(row).toMatchObject({ failure: expect.stringContaining("unknown log record type"), appended_at: null });
    expect((await start(p, owner)).existing).toBe(false);
  });
});
