/**
 * The agent endpoints end to end on real Postgres (PGlite, every migration): the token and job checks, the
 * hand-in into the write queue, repeats, the question digest, proposals, appends and events (C4 step 2b).
 * The course repository is a stand-in; the committer's own checks are covered in package-ops (K1.34–K1.37).
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sandboxKeyHash, sealForJob, signAgentToken, SqlQueueStore } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/rate-limit-server", () => ({ checkUserRateLimit: async () => ({ ok: true }), checkPackageRateLimit: async () => ({ ok: true }) }));
const uploaded: Uint8Array[] = [];
let db: PGlite;
vi.mock("@/lib/db", () => ({
  directDb: () => ({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows }) }),
}));
const files = new Map<string, string>();
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({
    owner: "o", name: "r",
    repo: { head: async () => "f".repeat(40), readFile: async (_ref: string, p: string) => files.get(p) ?? null },
    client: { uploadBlob: async (_c: unknown, b: Uint8Array) => { uploaded.push(b); const { gitBlobSha } = await import("@alembic/github-bridge"); return gitBlobSha(b); }, listTreeEntries: async () => ({ truncated: false, entries: [...files].map(([path, t]) => ({ path, mode: "100644", type: "blob", sha: "x", size: Buffer.byteLength(t) })) }), isAncestor: async (_coords: unknown, c: string) => c === "e".repeat(40), compareCommits: async () => [{ path: "study-guide/gases.md", status: "modified" }, { path: "private/sources/s1.json", status: "added" }] },
  }),
}));

const KEY = { kid: "t1", secret: new Uint8Array(32).fill(3) };
process.env["ALEMBIC_AGENT_KEYS"] = `t1:${Buffer.from(KEY.secret).toString("base64")}`;
const { agentAuth, handIn, changesetStatus, postEvent, postProgress, catchUp, sandboxGatewayKey } = await import("./agent-endpoint");
const { recordDigestAnswers } = await import("./digest-answers");

const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
let owner: string, deputy: string, co: string, pkg: string;
const SESSION = "as-aaaaaaaaaaaa", JOB = "aj-aaaaaaaaaaaa";
const token = (o: Partial<{ job: string; invoker: string; key: typeof KEY }> = {}) =>
  signAgentToken({ package_id: pkg, session_id: SESSION, job_id: o.job ?? JOB, invoker_id: o.invoker ?? co }, o.key ?? KEY);
const req = (t: string | null) => new Request("https://x/api/agent/changesets", { headers: t ? { authorization: `Bearer ${t}` } : {} });
async function ctx(t = token()) {
  const a = await agentAuth(req(t));
  if (!a.ok) throw new Error(JSON.stringify(a.reply));
  return a.ctx;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  deputy = await seedUser(db, "dep");
  co = await seedUser(db, "co");
  pkg = await seedPackage(db, { owner });
  await db.query(`insert into public.course_members (package_id, user_id, role, deputy_until) values ($1, $2, 'co-author', now() + interval '30 days'), ($1, $3, 'co-author', null)`, [pkg, deputy, co]);
  await db.query(`insert into public.agent_sessions (id, package_id, state) values ($1, $2, 'running')`, [SESSION, pkg]);
  await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ($1, $2, $3, $4, 'invoker', 'Check chapter 6', 'running', 5)`, [JOB, SESSION, pkg, co]);
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("a sandbox acting for its running job (agent-runtime §18)", () => {
  const SB_KEY = "sbk_" + "x".repeat(40);
  const SECRET = "jsk_" + "s".repeat(40);
  const sreq = (key: string, job: string, secret = SECRET) => new Request("https://x/api/agent/file", { headers: { "x-alembic-sandbox": key, "x-alembic-job": job, "x-alembic-job-secret": secret } });
  it("[K1.42] the sandbox's key and a job running in that sandbox get in, and the AI call gets the job's own gateway key; anything else is refused", async () => {
    await db.query(`insert into public.agent_sandboxes (ref, key_hash) values ('instabox:m_test', $1) on conflict do nothing`, [sandboxKeyHash(SB_KEY)]);
    await db.query(`update public.agent_sessions set sandbox_ref = 'instabox:m_test', state = 'running' where id = $1`, [SESSION]);
    await db.query(`update public.agent_jobs set gateway_key_sealed = $2, job_secret_hash = $3 where id = $1`, [JOB, sealForJob("agk_job_key_value_0123456789abcdef", JOB, KEY), sandboxKeyHash(SECRET)]);
    const a = await agentAuth(sreq(SB_KEY, JOB));
    expect(a.ok && a.ctx.claims).toEqual({ package_id: pkg, session_id: SESSION, job_id: JOB, invoker_id: co });
    expect(await sandboxGatewayKey(sreq(SB_KEY, JOB))).toBe("agk_job_key_value_0123456789abcdef");
    expect((await agentAuth(sreq("sbk_" + "y".repeat(40), JOB))).ok).toBe(false); // another key
    expect((await agentAuth(sreq(SB_KEY, "aj-bbbbbbbbbbbb"))).ok).toBe(false); // a job that isn't running here
    // Knowing the job id is not enough: the job's own secret is needed (attack round H1).
    expect((await agentAuth(sreq(SB_KEY, JOB, "jsk_" + "t".repeat(40)))).ok).toBe(false);
    expect(await sandboxGatewayKey(sreq(SB_KEY, JOB, "jsk_" + "t".repeat(40)))).toBeNull();
    expect(await sandboxGatewayKey(sreq("sbk_" + "y".repeat(40), JOB))).toBeNull();
    await db.query(`update public.agent_sandboxes set retired_at = now() where ref = 'instabox:m_test'`);
    expect((await agentAuth(sreq(SB_KEY, JOB))).ok).toBe(false); // a retired sandbox
    await db.query(`update public.agent_sandboxes set retired_at = null where ref = 'instabox:m_test'`);
  });
});

describe("the agent endpoints (agent-runtime §2, §4, §14, §15)", () => {
  it("[K1.41] only the running job's own token gets in, for an asker who is still an editor", async () => {
    expect((await agentAuth(req(null))).ok).toBe(false);
    expect((await agentAuth(req("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln"))).ok).toBe(false); // a login-style token
    expect((await agentAuth(req(token({ key: { kid: "t1", secret: new Uint8Array(32).fill(4) } })))).ok).toBe(false);
    expect((await agentAuth(req(token({ invoker: owner })))).ok).toBe(false); // not this job's asker
    expect((await agentAuth(req(token({ job: "aj-bbbbbbbbbbbb" })))).ok).toBe(false); // no such job
    expect((await agentAuth(req(token()))).ok).toBe(true);
  });

  it("[K1.41] a hand-in is queued as a changeset for the asker; a repeat answers the same; another job can't reuse its id", async () => {
    const c = await ctx();
    const body = { changesetId: "cs-gases-001", files: [{ path: "study-guide/gases.md", baseVersion: sha("old"), text: "new" }] };
    expect(await handIn(c, body)).toMatchObject({ status: 202, body: { status: "queued" } });
    const q = await db.query<{ kind: string; invoker_id: string; actor_id: string | null; idem_key: string; payload: { files: unknown[] } }>(`select kind, invoker_id::text, actor_id, idem_key, payload from public.write_queue where package_id = $1`, [pkg]);
    expect(q.rows).toHaveLength(1);
    expect(q.rows[0]).toMatchObject({ kind: "changeset", invoker_id: co, actor_id: null });
    expect(await handIn(c, body)).toMatchObject({ status: 200, body: { status: "queued", repeat: true } });
    expect((await db.query(`select 1 from public.write_queue where package_id = $1`, [pkg])).rows).toHaveLength(1);
    expect(await changesetStatus(c, "cs-gases-001")).toMatchObject({ status: 200, body: { status: "queued" } });
    expect((await changesetStatus(c, "cs-unknown-01")).status).toBe(404);
  });

  it("[K1.41] the agent can't write what its asker couldn't; course operations become approve items for the leads (the licence: the owner only)", async () => {
    const c = await ctx();
    expect((await handIn(c, { changesetId: "cs-readme-01", files: [{ path: "README.md", baseVersion: sha("x"), text: "y" }] })).status).toBe(400);
    const r = await handIn(c, { changesetId: "cs-ops-0001", courseOps: [{ op: "renameChapter", slug: "gases", title: "Gas Laws" }, { op: "setLicense", license: "CC-BY-SA-4.0" }] });
    expect(r).toMatchObject({ status: 202, body: { status: "proposed" } });
    const items = await db.query<{ kind: string; addressed_to: string[]; dedupe_key: string }>(`select kind, addressed_to::text[] as addressed_to, dedupe_key from public.needs_you where package_id = $1 and dedupe_key like 'agent-op:%' order by dedupe_key`, [pkg]);
    expect(items.rows.map((i) => [i.kind, [...i.addressed_to].sort()])).toEqual([["approve", [owner, deputy].sort()], ["approve", [owner]]]);
  });

  it("[K1.41] one digest per asker: a new one replaces the unanswered questions; answers come back in catch-up", async () => {
    const c = await ctx();
    await handIn(c, { changesetId: "cs-digest-01", digest: { questions: [{ id: "q1", text: "Three significant figures?", choices: ["Yes", "No"], recommended: "Yes" }] } });
    await handIn(c, { changesetId: "cs-digest-02", digest: { questions: [{ id: "q1", text: "Define the rate-determining step as the slowest step?" }] } });
    const live = await db.query<{ dedupe_key: string; state: string; addressed_to: string[] }>(`select dedupe_key, state, addressed_to::text[] as addressed_to from public.needs_you where package_id = $1 and dedupe_key like 'digest:%' order by dedupe_key`, [pkg]);
    expect(live.rows.map((r) => [r.dedupe_key, r.state])).toEqual([["digest:cs-digest-01", "superseded"], ["digest:cs-digest-02", "waiting"]]);
    expect(live.rows[1]!.addressed_to).toEqual([co]);
    const item = (await db.query<{ id: string }>(`select id::text from public.needs_you where dedupe_key = 'digest:cs-digest-02' and package_id = $1`, [pkg])).rows[0]!.id;
    expect(await recordDigestAnswers(c.sql, { id: item, packageId: pkg, userId: co, answers: { q1: { answer: "Yes", by: co, at: "2026-11-02T00:00:00Z" } } })).toBe(true);
    const up = await catchUp(c, "e".repeat(40));
    expect(up.body["answers"]).toEqual([expect.objectContaining({ changesetId: "cs-digest-02", question: "q1", answer: "Yes", by: expect.objectContaining({ id: co }) })]);
    expect(up.body["files"]).toEqual([{ path: "study-guide/gases.md", status: "modified" }]); // a source pointer is never listed
    expect((await catchUp(c, "d".repeat(40))).status).toBe(400); // not in the course's history
  });

  it("[K1.54] a digest answered in part stays open; each answer keeps its first value and comes back with the person and their words; decisions on proposals come back too", async () => {
    const c = await ctx();
    await handIn(c, { changesetId: "cs-digest-54", digest: { questions: [
      { id: "plan-gases", text: "Approve the plan for Gases?", choices: ["Approve", "Not yet"], recommended: "Approve", detail: "Concept map and assessment guide, version 2.", refs: ["concepts/gases.md"], words: "required", wordsSuggested: "I approve the Gases plan." },
      { id: "sig-figs", text: "Three significant figures?", choices: ["Yes", "No"] },
    ] } });
    const item = (await db.query<{ id: string }>(`select id::text from public.needs_you where dedupe_key = 'digest:cs-digest-54' and package_id = $1`, [pkg])).rows[0]!.id;
    const ans = (a: string, words?: string) => ({ answer: a, ...(words ? { words } : {}), by: co, at: "2026-11-02T10:00:00Z" });
    // Someone else can't answer it; the asker answers one question: it stays open.
    expect(await recordDigestAnswers(c.sql, { id: item, packageId: pkg, userId: owner, answers: { "sig-figs": ans("No") } })).toBe(false);
    expect(await recordDigestAnswers(c.sql, { id: item, packageId: pkg, userId: co, answers: { "plan-gases": ans("Approve", "I approve the plan as it is.") } })).toBe(true);
    expect((await db.query<{ state: string }>(`select state from public.needs_you where id = $1::uuid`, [item])).rows[0]!.state).toBe("shown");
    // A second answer to the same question doesn't replace the first; the last question closes the digest.
    await recordDigestAnswers(c.sql, { id: item, packageId: pkg, userId: co, answers: { "plan-gases": ans("Not yet"), "sig-figs": ans("Yes") } });
    expect((await db.query<{ state: string }>(`select state from public.needs_you where id = $1::uuid`, [item])).rows[0]!.state).toBe("answered");
    await db.query(`update public.profiles set display_name = 'Co Author' where id = $1`, [co]);
    // A decision on a proposed course change.
    await handIn(c, { changesetId: "cs-op-54", courseOps: [{ op: "renameChapter", slug: "gases", title: "Gas Laws" }] });
    await db.query(`update public.needs_you set state = 'answered', answer = '{"decision":"declined"}', answered_by = $2, answered_at = now() where dedupe_key like 'agent-op:cs-op-54:%' and package_id = $1`, [pkg, owner]);
    const up = await catchUp(c, null);
    const mine = (up.body["answers"] as Array<Record<string, unknown>>).filter((a) => a["changesetId"] === "cs-digest-54");
    expect(mine).toEqual(expect.arrayContaining([
      expect.objectContaining({ question: "plan-gases", answer: "Approve", words: "I approve the plan as it is.", by: { id: co, name: "Co Author" } }),
      expect.objectContaining({ question: "sig-figs", answer: "Yes" }),
    ]));
    expect(up.body["decisions"]).toEqual(expect.arrayContaining([expect.objectContaining({ changesetId: "cs-op-54", decision: "declined", by: expect.objectContaining({ id: owner }) })]));
  });

  it("[FC16-G] a grouped question is one question in the digest; its answer comes back with the exceptions given", async () => {
    const c = await ctx();
    const group = { v: 1, places: [{ id: "p1", text: "Gases: pages 10-12", ref: "study-guide/gases.md" }, { id: "p2", text: "Liquids: 1-3 atm" }], more: 4 };
    await handIn(c, { changesetId: "cs-group-01", digest: { questions: [{ id: "dash", text: "En dash in ranges?", choices: ["Apply", "Keep"], recommended: "Apply", group }] } });
    const row = (await db.query<{ id: string; payload: { questions: Array<Record<string, unknown>> } }>(`select id::text, payload from public.needs_you where dedupe_key = 'digest:cs-group-01' and package_id = $1`, [pkg])).rows[0]!;
    expect(row.payload.questions).toHaveLength(1);
    expect(row.payload.questions[0]!["group"]).toEqual(group);
    expect(await recordDigestAnswers(c.sql, { id: row.id, packageId: pkg, userId: co, answers: { dash: { answer: "Apply", exceptions: { p2: "Keep" }, by: co, at: "2026-11-17T10:00:00Z" } } })).toBe(true);
    expect((await db.query<{ state: string }>(`select state from public.needs_you where id = $1::uuid`, [row.id])).rows[0]!.state).toBe("answered");
    const up = await catchUp(c, null);
    const mine = (up.body["answers"] as Array<Record<string, unknown>>).filter((a) => a["changesetId"] === "cs-group-01");
    expect(mine).toEqual([expect.objectContaining({ question: "dash", answer: "Apply", exceptions: { p2: "Keep" } })]);
  });

  it("[SQ-1] a chapter's hand-in replaces that chapter's and the course-wide open questions (and any it asks again); other chapters' stay; answered ones are never touched; a course hand-in replaces all", async () => {
    const c = await ctx();
    await db.query(`update public.needs_you set state = 'superseded' where package_id = $1 and dedupe_key like 'digest:%' and state in ('waiting','shown')`, [pkg]);
    const q = (id: string, refs?: string[], extra: Record<string, unknown> = {}) => ({ id, text: `Question ${id}?`, ...(refs ? { refs } : {}), ...extra });
    const G = "study-guide/gases.md", L = "study-guide/liquids.md";
    const openOf = async (key: string) => (await db.query<{ id: string; state: string; payload: { questions: Array<{ id: string }>; replaced?: Array<{ id: string; by: string }> } }>(
      `select id::text, state, payload from public.needs_you where package_id = $1 and dedupe_key = $2`, [pkg, `digest:${key}`])).rows[0]!;
    const ids = (r: { payload: { questions: Array<{ id: string }> } }) => r.payload.questions.map((x) => x.id);
    const setTask = (t: string) => db.query(`update public.agent_jobs set task = $2 where id = $1`, [JOB, t]);
    try {
      // A job with no scope (the whole course, as before): every kind of question.
      await handIn(c, { changesetId: "cs-scope-01", digest: { questions: [
        q("gas-1", [G]), q("liq-1", [L]), q("course-1"), q("both-1", [G, L]), q("gas-asset", [G, "assets/fig.png"]), q("ans-gas", [G], { choices: ["Yes", "No"] }),
        q("grp-gas", undefined, { choices: ["Apply", "Keep"], group: { v: 1, places: [{ id: "p1", text: "Gases page 3", ref: G }], more: 0 } }),
        q("c.fix-liq", [L], { choices: ["Keep", "Undo"] }),
      ] } });
      const first = await openOf("cs-scope-01");
      expect(await recordDigestAnswers(c.sql, { id: first.id, packageId: pkg, userId: co, answers: { "ans-gas": { answer: "Yes", by: co, at: "2026-12-03T10:00:00Z" } } })).toBe(true);

      // The Gases check: it hands in Gases' questions, a course-wide one, and the Liquids correction again.
      await setTask("Task from the course type: Quick check.\n\nScope: chapter gases (Gases)\n\nCheck it.");
      const chapterDigest = { questions: [q("gas-2", [G]), q("course-2"), q("c.fix-liq", [L], { choices: ["Keep", "Undo"] })] };
      await handIn(c, { changesetId: "cs-scope-02", digest: chapterDigest });
      let old = await openOf("cs-scope-01");
      // Liquids' own question and the one about both chapters stay; the answered one stays with its answer.
      expect(ids(old)).toEqual(["liq-1", "both-1", "ans-gas"]);
      expect(old.state).toBe("shown");
      expect(old.payload.replaced!.map((x) => x.id).sort()).toEqual(["c.fix-liq", "course-1", "gas-1", "gas-asset", "grp-gas"]);
      expect(old.payload.replaced!.every((x) => x.by === "cs-scope-02")).toBe(true);
      expect((await openOf("cs-scope-02")).state).toBe("waiting");

      // The same check again: it replaces its own earlier hand-in whole; the other chapter's questions are as they were.
      await handIn(c, { changesetId: "cs-scope-03", digest: chapterDigest });
      expect((await openOf("cs-scope-02")).state).toBe("superseded");
      expect(ids(await openOf("cs-scope-03"))).toEqual(["gas-2", "course-2", "c.fix-liq"]);
      old = await openOf("cs-scope-01");
      expect([ids(old), old.state]).toEqual([["liq-1", "both-1", "ans-gas"], "shown"]);

      // A check of another chapter leaves Gases' open questions alone.
      await setTask("Task from the course type: Quick check.\n\nScope: chapter liquids (Liquids)\n\nCheck it.");
      await handIn(c, { changesetId: "cs-scope-04", digest: { questions: [q("liq-2", [L])] } });
      // course-2 was course-wide and the Liquids correction is Liquids': re-stated by that check, or no longer open
      expect(ids(await openOf("cs-scope-03"))).toEqual(["gas-2"]);
      expect(ids(await openOf("cs-scope-01"))).toEqual(["both-1", "ans-gas"]);

      // The whole course: every unanswered question is replaced; the answer still comes back.
      await setTask("Task from the course type: Quick check.\n\nScope: the whole course\n\nCheck it.");
      await handIn(c, { changesetId: "cs-scope-05", digest: { questions: [q("all-1")] } });
      const live = await db.query<{ dedupe_key: string }>(`select dedupe_key from public.needs_you where package_id = $1 and dedupe_key like 'digest:cs-scope-%' and state in ('waiting','shown')`, [pkg]);
      expect(live.rows.map((r) => r.dedupe_key)).toEqual(["digest:cs-scope-05"]);
      expect(ids(await openOf("cs-scope-01"))).toEqual(["both-1", "ans-gas"]); // superseded as a whole, as before
      const up = await catchUp(c, null);
      expect((up.body["answers"] as Array<Record<string, unknown>>).filter((a) => a["changesetId"] === "cs-scope-01")).toEqual([expect.objectContaining({ question: "ans-gas", answer: "Yes" })]);
    } finally {
      await setTask("Check chapter 6");
    }
  });

  it("[SQ-2] a digest left with only answered questions by a chapter's hand-in is superseded, not answered", async () => {
    const c = await ctx();
    await db.query(`update public.needs_you set state = 'superseded' where package_id = $1 and dedupe_key like 'digest:%' and state in ('waiting','shown')`, [pkg]);
    try {
      await handIn(c, { changesetId: "cs-scope-11", digest: { questions: [{ id: "g1", text: "One?", refs: ["concepts/gases.md"] }, { id: "g2", text: "Two?", choices: ["Yes", "No"], refs: ["slides/gases.slides.md"] }] } });
      const id = (await db.query<{ id: string }>(`select id::text from public.needs_you where package_id = $1 and dedupe_key = 'digest:cs-scope-11'`, [pkg])).rows[0]!.id;
      await recordDigestAnswers(c.sql, { id, packageId: pkg, userId: co, answers: { g2: { answer: "No", by: co, at: "2026-12-03T10:00:00Z" } } });
      await db.query(`update public.agent_jobs set task = $2 where id = $1`, [JOB, "Scope: chapter gases (Gases)\n\nCheck it."]);
      await handIn(c, { changesetId: "cs-scope-12", digest: { questions: [{ id: "g3", text: "Three?", refs: ["study-guide/gases.md"] }] } });
      const r = (await db.query<{ state: string; payload: { questions: Array<{ id: string }> }; answer: { answers: Record<string, unknown> } }>(`select state, payload, answer from public.needs_you where id = $1::uuid`, [id])).rows[0]!;
      expect([r.state, r.payload.questions.map((x) => x.id), Object.keys(r.answer.answers)]).toEqual(["superseded", ["g2"], ["g2"]]);
    } finally {
      await db.query(`update public.agent_jobs set task = 'Check chapter 6' where id = $1`, [JOB]);
    }
  });

  it("[K1.41] a log append lands on the version read; a stale one refuses the hand-in", async () => {
    const c = await ctx();
    files.set("private/coursewerk/LOG.jsonl", "{\"a\":1}\n");
    expect(await handIn(c, { changesetId: "cs-log-0001", appends: [{ path: "private/coursewerk/LOG.jsonl", baseVersion: sha("{\"a\":1}\n"), append: "{\"b\":2}" }] })).toMatchObject({ body: { status: "queued" } });
    const row = await db.query<{ payload: { files: Array<{ text: string }> } }>(`select payload from public.write_queue where idem_key = 'changeset:cs-log-0001'`);
    expect(row.rows[0]!.payload.files[0]!.text).toBe("{\"a\":1}\n{\"b\":2}\n");
    expect(await handIn(c, { changesetId: "cs-log-0002", appends: [{ path: "private/coursewerk/LOG.jsonl", baseVersion: sha("old"), append: "x" }] })).toMatchObject({ status: 409, body: { status: "refused" } });
  });

  it("[K1.41] events: a question or a newer kind is only a log line (never a Needs-you item or an approval), at most 120 a minute; a paused session takes no hand-in", async () => {
    const c = await ctx();
    // [ES-7] extension-seams-v3 §3: the database's kinds (question included); a newer kind is kept as progress.
    const items = async () => (await db.query<{ n: number }>(`select count(*)::int as n from public.needs_you`)).rows[0]!.n;
    const before = await items();
    expect((await postEvent(c, { kind: "question", payload: { text: "Which?" } })).status).toBe(201);
    expect((await postEvent(c, { kind: "approve", payload: { text: "x" } })).status).toBe(201);
    const last = await db.query<{ kind: string; payload: { kind?: string } }>(`select kind, payload from public.agent_session_events where session_id = $1 order by seq desc limit 2`, [SESSION]);
    expect(last.rows.map((r) => [r.kind, r.payload.kind ?? null])).toEqual([["progress", "approve"], ["question", null]]);
    expect(await items()).toBe(before);
    expect((await postEvent(c, { kind: "Not A Kind", payload: {} })).status).toBe(400);
    expect((await postEvent(c, { kind: "progress", payload: { text: "Reading chapter 6" } })).status).toBe(201);
    await db.query(`insert into public.agent_session_events (session_id, kind) select $1, 'tool' from generate_series(1, 130)`, [SESSION]);
    expect((await postEvent(c, { kind: "progress", payload: {} })).status).toBe(429);
    await db.query(`update public.agent_sessions set state = 'paused:owner' where id = $1`, [SESSION]);
    expect(await handIn(await ctx(), { changesetId: "cs-paused-01", files: [{ path: "practice/x.md", baseVersion: null, text: "x" }] })).toMatchObject({ status: 409, body: { status: "refused" } });
  });
});

describe("the C4 attack round's budgets and re-checks (agent-runtime §14–§15)", () => {
  it("[K1.44] at run time an agent changeset is refused on a paused or read-only course; a read-only course takes no hand-in", async () => {
    const store = new SqlQueueStore({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) });
    const row = { id: "x", packageId: pkg, kind: "changeset" as const, actorId: null, invokerId: co, attempts: 1, payload: { files: [] } };
    await db.query(`update public.agent_sessions set state = 'running' where id = $1`, [SESSION]);
    expect(await store.changesetBlocked(row)).toBeNull();
    await db.query(`update public.agent_sessions set state = 'paused:owner' where id = $1`, [SESSION]);
    expect(await store.changesetBlocked(row)).toBe("the assistant is paused for this course");
    await db.query(`update public.agent_sessions set state = 'running' where id = $1`, [SESSION]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [pkg]);
    expect(await store.changesetBlocked(row)).toBe("the course is read-only");
    expect(await handIn(await ctx(), { changesetId: "cs-archived-1", files: [{ path: "practice/a.md", baseVersion: null, text: "a" }] })).toMatchObject({ status: 409, body: { reason: "the course is read-only" } });
    await db.query(`update public.packages set archived_at = null where id = $1`, [pkg]);
  });

  it("[K1.44] proposals waiting for the owner are capped per job; another job's hand-ins can't be named as a dependency", async () => {
    const c = await ctx();
    const ops = (n: number) => Array.from({ length: n }, (_, k) => ({ op: "renameChapter", slug: "gases", title: `Gas ${k}` }));
    expect((await handIn(c, { changesetId: "cs-props-01", courseOps: ops(10) })).status).toBe(202);
    expect(await handIn(c, { changesetId: "cs-props-02", courseOps: ops(10) })).toMatchObject({ status: 409, body: { status: "refused" } }); // 1 + 10 + 10 > 20 open
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ('aj-otherjob0001', $1, $2, $3, 'invoker', 't', 'done', 5)`, [SESSION, pkg, co]);
    await db.query(`insert into public.agent_changesets (id, package_id, job_id, invoker_id, status) values ('cs-other-job1', $1, 'aj-otherjob0001', $2, 'done')`, [pkg, co]);
    const r = await handIn(c, { changesetId: "cs-dep-00001", dependsOn: "cs-other-job1", files: [{ path: "practice/b.md", baseVersion: null, text: "b" }] });
    expect(r.body["reason"]).toBe("hand in the change this one depends on first"); // the same answer as for an unknown id
  });

  it("[K1.44] public records stay within 1 MB in all", async () => {
    const c = await ctx();
    files.set("provenance/coursewerk/ATTRIBUTION.md", "x".repeat(900_000));
    expect(await handIn(c, { changesetId: "cs-pubrec-01", files: [{ path: "provenance/coursewerk/CHECKED.json", baseVersion: null, text: "y".repeat(200_000) }] }))
      .toMatchObject({ status: 409, body: { reason: "the public records would be larger than 1 MB in all" } });
    files.delete("provenance/coursewerk/ATTRIBUTION.md");
  });

  it("[K1.44] a sandbox with more jobs running than it may hold acts for none of them", async () => {
    const SB = "sbk_" + "z".repeat(40), SECRET = "jsk_" + "q".repeat(40);
    await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ('instabox:m_two', $1, 1)`, [sandboxKeyHash(SB)]);
    const p2 = await seedPackage(db, { owner });
    await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [p2, co]);
    await db.query(`insert into public.agent_sessions (id, package_id, state, sandbox_ref) values ('as-twotwotwotwo', $1, 'running', 'instabox:m_two')`, [p2]);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, job_secret_hash) values ('aj-twotwotwo001', 'as-twotwotwotwo', $1, $2, 'invoker', 't', 'running', 5, $3)`, [p2, co, sandboxKeyHash(SECRET)]);
    const sreq = new Request("https://x/api/agent/file", { headers: { "x-alembic-sandbox": SB, "x-alembic-job": "aj-twotwotwo001", "x-alembic-job-secret": SECRET } });
    expect((await agentAuth(sreq)).ok).toBe(true);
    const p3 = await seedPackage(db, { owner });
    await db.query(`insert into public.agent_sessions (id, package_id, state, sandbox_ref) values ('as-threethreeth', $1, 'running', 'instabox:m_two')`, [p3]);
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ('aj-threethree01', 'as-threethreeth', $1, $2, 'invoker', 't', 'running', 5)`, [p3, owner]);
    expect((await agentAuth(sreq)).ok).toBe(false);
  });
});

describe("figures in a hand-in (agent-runtime §11.1, R.20)", () => {
  it("[K1.45] a figure goes through a person's upload path: checked, stored, in the ledger under the asker, then queued as a blob; an unsafe one is refused", async () => {
    await db.query(`update public.agent_sessions set state = 'running' where id = $1`, [SESSION]);
    const c = await ctx();
    // A real 1×1 PNG.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const r = await handIn(c, { changesetId: "cs-figure-01", files: [{ path: "assets/gases/one.png", encoding: "base64", content: png.toString("base64") }] });
    expect(r).toMatchObject({ status: 202, body: { status: "queued" } });
    const ledger = await db.query<{ uploaded_by: string; kind: string; size: number }>(`select uploaded_by::text, kind, size from public.course_blobs where package_id = $1 and path = 'assets/gases/one.png'`, [pkg]);
    expect(ledger.rows[0]).toMatchObject({ uploaded_by: co, kind: "png", size: png.length });
    const row = await db.query<{ payload: { files: Array<{ blob?: { sha: string } }> } }>(`select payload from public.write_queue where idem_key = 'changeset:cs-figure-01'`);
    expect(row.rows[0]!.payload.files[0]!.blob?.sha).toMatch(/^[0-9a-f]{40}$/);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect/></svg>').toString("base64");
    expect(await handIn(c, { changesetId: "cs-figure-02", files: [{ path: "assets/gases/bad.svg", encoding: "base64", content: svg }] })).toMatchObject({ status: 409, body: { status: "refused" } });
    const fake = Buffer.from("not really a png").toString("base64");
    expect(await handIn(c, { changesetId: "cs-figure-03", files: [{ path: "assets/gases/fake.png", encoding: "base64", content: fake }] })).toMatchObject({ status: 409, body: { status: "refused" } });
    expect((await db.query(`select 1 from public.course_blobs where package_id = $1 and path in ('assets/gases/bad.svg', 'assets/gases/fake.png')`, [pkg])).rows).toHaveLength(0);
  });
});


describe("a hand-in waits while a person types (agent-runtime §4.1, §14.5)", () => {
  it("[K1.46] a change to a page someone is typing in waits; a records-only one never does; it goes in once they pause, in order", async () => {
    const { promotePending } = await import("@alembic/package-ops");
    const sqlc = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
    const c = await ctx();
    // The co-author is typing in practice/typing.md (their editor saved it just now).
    await db.query(`select public.queue_insert($1, 'sync', 'typing-1', $2::jsonb, $3::uuid, null, null, 0::smallint, null)`,
      [pkg, JSON.stringify({ files: [{ path: "practice/typing.md", baseVersion: null, text: "draft" }], fromOpenEditor: true }), co]);
    const a = await handIn(c, { changesetId: "cs-typing-01", files: [{ path: "practice/typing.md", baseVersion: null, text: "assistant" }] });
    expect(a).toMatchObject({ status: 202, body: { status: "pending" } });
    const b = await handIn(c, { changesetId: "cs-typing-02", dependsOn: "cs-typing-01", files: [{ path: "practice/other.md", baseVersion: null, text: "x" }] });
    expect(b).toMatchObject({ body: { status: "pending" } }); // after a pending one: it waits too
    expect(await handIn(c, { changesetId: "cs-typing-03", files: [{ path: "private/coursewerk/notes.json", baseVersion: null, text: "{}" }] })).toMatchObject({ body: { status: "queued" } });
    expect(await promotePending(sqlc)).toBe(0); // still typing
    await db.query(`update public.write_queue set created_at = now() - interval '5 minutes' where idem_key = 'sync:typing-1'`);
    expect(await promotePending(sqlc)).toBe(2); // they paused: both go in, the first first
    const q = await db.query<{ idem_key: string; depends_on: string | null; id: string }>(`select idem_key, depends_on::text, id::text from public.write_queue where idem_key in ('changeset:cs-typing-01', 'changeset:cs-typing-02') order by seq`);
    expect(q.rows.map((r) => r.idem_key)).toEqual(["changeset:cs-typing-01", "changeset:cs-typing-02"]);
    expect(q.rows[1]!.depends_on).toBe(q.rows[0]!.id);
    expect(await changesetStatus(c, "cs-typing-01")).toMatchObject({ body: { status: "queued" } });
  });
});

describe("progress lines from the job (`alembic progress`, owner 2026-12-01)", () => {
  it("[OM.7] [PL-2] one plain, bounded line per call, only from the running job, rate-limited; the course's members read them, others don't", async () => {
    const JOB2 = "aj-progress0001";
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where id = $1`, [JOB]);
    await db.query(`update public.agent_sessions set state = 'running' where id = $1`, [SESSION]);
    await db.query(`update public.agent_session_events set at = now() - interval '2 minutes' where session_id = $1`, [SESSION]); // the earlier test's burst
    await db.query(`insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits) values ($1, $2, $3, $4, 'invoker', 'Check the course', 'running', 5)`, [JOB2, SESSION, pkg, co]);
    const c = await ctx(token({ job: JOB2 }));
    const lines = async () => (await db.query<{ payload: { text: string; line?: boolean } }>(`select payload from public.agent_session_events where job_id = $1 and kind = 'progress' order by seq`, [JOB2])).rows.map((r) => r.payload);
    expect((await postProgress(c, { text: "Chapter 5 Gases:\n checked\u202e" })).status).toBe(201);
    expect(await lines()).toEqual([{ text: "Chapter 5 Gases: checked", line: true }]);
    // Bounded: cut to 200 characters; a very long one or one that isn't text is refused.
    expect((await postProgress(c, { text: "x".repeat(500) })).status).toBe(201);
    expect([...(await lines()).at(-1)!.text]).toHaveLength(200);
    expect((await postProgress(c, { text: "x".repeat(5000) })).status).toBe(400);
    expect((await postProgress(c, { text: "  \n " })).status).toBe(400);
    expect((await postProgress(c, { text: 5 })).status).toBe(400);
    // The general events route can't make a line (no bypass of these bounds).
    expect((await postEvent(c, { kind: "progress", payload: { text: "sneaky", line: true } })).status).toBe(201);
    expect((await lines()).filter((l) => l.line === true)).toHaveLength(2);
    // At most 12 a minute.
    for (let i = 0; i < 10; i++) expect((await postProgress(c, { text: `Chapter ${i}: checked` })).status).toBe(201);
    expect((await postProgress(c, { text: "one too many" })).status).toBe(429);
    await db.query(`update public.agent_session_events set at = now() - interval '2 minutes' where job_id = $1`, [JOB2]);
    expect((await postProgress(c, { text: "the next minute" })).status).toBe(201);
    // Only the running job: once it ended, its token gets nothing in.
    await db.query(`update public.agent_jobs set status = 'done', ended_at = now() where id = $1`, [JOB2]);
    expect((await agentAuth(req(token({ job: JOB2 })))).ok).toBe(false);
    // Read as the events are read: a member of the course yes, anyone else no.
    const read = (uid: string) => asRole(db, "authenticated", async () => (await db.query<{ n: number }>(`select count(*)::int as n from public.agent_session_events where job_id = $1 and payload->>'line' = 'true'`, [JOB2])).rows[0]!.n, uid);
    expect(await read(owner)).toBe(13);
    expect(await read(await seedUser(db, "stranger"))).toBe(0);
  });
});
