/**
 * What the conversation panel reads (assistant-sessions-v3 phase 3), on real Postgres (PGlite, every migration): a
 * co-author's view of a busy course (a name, nothing of the conversation), the starter's conversation by cursor (the
 * catch-up after a reconnect), the draft's file names, the content-free question item while the panel is closed,
 * Continue with a recap (never a file's text), and History's versions that a Keep made (Undo).
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  saveToDraft, endByPerson, inboxPoll, orchestratorPass, sendMessage, signAgentToken, startConversation, streamBatch,
  type SandboxExec, type SqlClient,
} from "@alembic/package-ops";
import { ASSISTANT_HARNESS_VERSION } from "@alembic/ai-assist";
import { grantedAgentTools } from "@alembic/package-contract";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
let db: PGlite;
vi.mock("@/lib/db", () => ({
  directDb: () => ({ query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows }) }),
}));
vi.mock("@/lib/course-v3", async () => {
  const { createHash: h } = await import("node:crypto");
  return {
    textVersion: (t: string) => h("sha256").update(t, "utf8").digest("hex"),
    courseRepo: async () => ({ owner: "o", name: "r", repo: { head: async () => "f".repeat(40), readFile: async () => null }, client: { listTreeEntries: async () => ({ truncated: false, entries: [] }) } }),
  };
});
const KEY = { kid: "t1", secret: new Uint8Array(32).fill(5) };
process.env["ALEMBIC_AGENT_KEYS"] = `t1:${Buffer.from(KEY.secret).toString("base64")}`;
const { agentAuth, handIn } = await import("./agent-endpoint");
const { keepDraft } = await import("./assistant-conversations");
const { changesSection, conversationState, conversationView, continueConversation, recapChanges, EVENTS_PER_READ, keptChangesBySha, panelSnapshot, raiseQuestionIfAway, settleQuestionItem, questionKey, undoStateOf } = await import("./assistant-panel");

const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const TOOLS = grantedAgentTools(undefined);
let sql: SqlClient;
let owner: string, ana: string, ben: string, other: string, pkg: string, pkg2: string;
const sandbox: SandboxExec = {
  ref: "instabox:m_panel",
  async exec({ cmd }) {
    if (cmd.includes("claude --version")) return { exitCode: 0, stdout: `HARNESS ${ASSISTANT_HARNESS_VERSION}\n`, stderr: "" };
    if (/\/(?:jobs|conv)\/(aj-[a-z0-9]{12})\/exit\.code/.test(cmd)) return { exitCode: 0, stdout: "BEGIN\nrunning\n---\n\n---\n\nEND\n", stderr: "" };
    return { exitCode: 0, stdout: cmd.includes("echo started") ? "started\n" : "ok\n", stderr: "" };
  },
};
const pass = () => orchestratorPass({ sql, sandbox, keys: [KEY], host: "https://alembic-test.orz.how", models: ["claude-haiku-5-5", "claude-sonnet-5-5"], maxMinutes: 30, holder: "w1" });
const agentOf = async (id: string) => {
  const j = (await db.query<Record<string, unknown>>(`select j.* from public.agent_jobs j join public.agent_conversations c on c.job_id = j.id where c.id = $1`, [id])).rows[0]!;
  return { jobId: String(j["id"]), sessionId: String(j["session_id"]), packageId: String(j["package_id"]), invokerId: String(j["invoker_id"]) };
};
async function warm(packageId: string, userId: string): Promise<string> {
  const s = await startConversation(sql, { packageId, userId, tools: TOOLS });
  if (!s.ok) throw new Error(s.message);
  await pass();
  await inboxPoll(sql, await agentOf(s.conversationId), 0);
  return s.conversationId;
}
const turnsOf = async (id: string) => (await db.query<{ id: string; status: string }>(`select id, status from public.agent_turns where conversation_id = $1 order by seq`, [id])).rows;

let c: string;
let turnId: string;
beforeAll(async () => {
  db = await freshDatabase();
  sql = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
  owner = await seedUser(db, "owner");
  ana = await seedUser(db, "ana");
  ben = await seedUser(db, "ben");
  other = await seedUser(db, "other");
  pkg = await seedPackage(db, { owner });
  pkg2 = await seedPackage(db, { owner });
  await db.query(`update public.profiles set is_admin = true where id = $1`, [owner]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author'), ($1, $3, 'co-author'), ($4, $5, 'co-author')`, [pkg, ana, ben, pkg2, other]);
  for (const u of [ana, ben, other]) await db.query(`select public.ledger_grant($1, $2, 900, null, 'test')`, [owner, u]);
  await db.query(`insert into public.agent_sandboxes (ref, key_hash, max_jobs) values ('instabox:m_panel', repeat('d', 64), 1)`);
  // Ana's conversation: one reply with a step, its text and a drafted file (a page and a private record).
  c = await warm(pkg, ana);
  expect((await sendMessage(sql, { conversationId: c, userId: ana, text: "Context: the teacher has Gases · Slides (slides/gases.slides.md) open.\n\nTighten the Gases slides" })).ok).toBe(true);
  const a = await agentOf(c);
  await inboxPoll(sql, a, 0);
  turnId = (await turnsOf(c))[0]!.id;
  expect((await streamBatch(sql, a, { events: [
    { kind: "step", turnId, payload: { tool: "Read", input: { file_path: "/home/cX/conv/aj-x/course/study-guide/gases.md" }, id: "s1" } },
    { kind: "step-done", turnId, payload: { id: "s1", ok: true } },
    { kind: "text", turnId, payload: { text: "Four slides write the gas constant differently." } },
    { kind: "file", turnId, payload: { path: "slides/gases.slides.md", added: 2, removed: 1 } },
  ] })).status).toBe(201);
  const ctx = await agentAuth(new Request("https://x/api/agent/draft", { headers: { authorization: `Bearer ${signAgentToken({ package_id: pkg, session_id: a.sessionId, job_id: a.jobId, invoker_id: ana }, KEY)}` } }));
  if (!ctx.ok) throw new Error(JSON.stringify(ctx.reply));
  const r = await handIn(ctx.ctx, { changesetId: "cset-panel-1", files: [{ path: "slides/gases.slides.md", baseVersion: sha("# Gases\n"), text: "# Gases\n\nA SECRET DRAFT LINE.\n" }] });
  expect(r.body["status"]).toBe("draft");
}, 400_000);
afterAll(async () => { await db?.close(); });

describe("[AS.P5] a co-author's view: busy, and nothing of the conversation (owner Q6, §7.1)", () => {
  it("[AS.P5a] [AS.P5] the panel's snapshot: the starter gets their conversation; a co-author gets only who is talking; another course nothing", async () => {
    expect(await panelSnapshot(sql, { packageId: pkg, userId: ana })).toEqual({ mine: { id: c, state: expect.any(String) }, busy: null, ended: [], archived: false });
    const b = await panelSnapshot(sql, { packageId: pkg, userId: ben });
    expect(b).toEqual({ mine: null, busy: { name: "ana" }, ended: [], archived: false });
    expect(JSON.stringify(b)).not.toMatch(/Gases|SECRET|ac-/);
    expect(await panelSnapshot(sql, { packageId: pkg2, userId: other })).toEqual({ mine: null, busy: null, ended: [], archived: false });
  });

  it("[AS.P5d] [AS.P5] an archived (read-only) course: the snapshot says so (the panel starts nothing there, §19.3 #5); restored, it doesn't", async () => {
    await db.query(`update public.packages set archived_at = now() where id = $1`, [pkg2]);
    try {
      expect(await panelSnapshot(sql, { packageId: pkg2, userId: other })).toEqual({ mine: null, busy: null, ended: [], archived: true });
      expect((await panelSnapshot(sql, { packageId: pkg, userId: ana })).archived).toBe(false); // another course: untouched
    } finally {
      await db.query(`update public.packages set archived_at = null where id = $1`, [pkg2]);
    }
    expect((await panelSnapshot(sql, { packageId: pkg2, userId: other })).archived).toBe(false);
  });

  it("[AS.P5b] [AS.P5] the conversation by cursor: its starter reads it all; a co-author, the owner and another course's member read it as one that doesn't exist", async () => {
    const v = await conversationView(sql, { conversationId: c, userId: ana, after: 0 });
    if (!v.ok) throw new Error(v.message);
    expect(v.view.turns.map((t) => [t.message, t.status])).toEqual([["Context: the teacher has Gases · Slides (slides/gases.slides.md) open.\n\nTighten the Gases slides", "working"]]);
    // (The orchestrator's warm-up line first, then the turn's.)
    expect(v.view.events.map((e) => e.kind)).toEqual(["progress", "turn-start", "step", "step-done", "text", "file"]);
    expect(v.view.events.map((e) => e.seq)).toEqual([...v.view.events.map((e) => e.seq)].sort((x, y) => x - y));
    // The step as the panel shows it: a verb, the course path and its page's name; never the sandbox's layout.
    expect(v.view.events[2]!.payload).toMatchObject({ verb: "Reading", path: "study-guide/gases.md", label: expect.any(String), private: false });
    expect(JSON.stringify(v.view.events)).not.toContain("/home/");
    expect(v.view.draft).toMatchObject({ status: "draft", files: [{ path: "slides/gases.slides.md", private: false }] });
    expect(JSON.stringify(v.view)).not.toContain("SECRET"); // file text only through the diff endpoint
    expect(v.view.conversation).toMatchObject({ id: c, budget: 200 });
    // [AS.P12o] A reply's text comes rendered (the one parser, a closed list of elements) beside its plain text (§22.5).
    expect(v.view.events[4]!.payload).toEqual({ text: "Four slides write the gas constant differently.", html: "<p>Four slides write the gas constant differently.</p>" });
    // [AS.P12p] The balance: what the conversation set aside (its open hold) is said apart, part of the balance (§22.5).
    expect(v.view.setAside).toBe(200);
    expect(v.view.balance).toBe(700);
    // [AS.P12q] The Assistant button's look: a reply runs; for anyone else, no such conversation.
    expect(await conversationState(sql, { conversationId: c, userId: ana })).toEqual({ ok: true, state: "working", working: true });
    expect(await conversationState(sql, { conversationId: c, userId: ben })).toMatchObject({ ok: false, status: 404 });
    for (const who of [ben, owner, other]) expect(await conversationView(sql, { conversationId: c, userId: who, after: 0 }), who).toMatchObject({ ok: false, status: 404 });
    expect(await conversationView(sql, { conversationId: "ac-000000000000", userId: ana, after: 0 })).toMatchObject({ ok: false, status: 404 });
    expect(await conversationView(sql, { conversationId: c, userId: ana, after: -1 })).toMatchObject({ ok: false, status: 400 });
  });

  it("[AS.P5c] [AS.P5] catch-up after a reconnect: only the events after the cursor, page by page (none lost, none twice)", async () => {
    const first = await conversationView(sql, { conversationId: c, userId: ana, after: 0 });
    if (!first.ok) throw new Error(first.message);
    const cursor = first.view.cursor;
    expect(first.view.more).toBe(false);
    // While the panel was away: more events than one read carries.
    const a = await agentOf(c);
    await db.query(`insert into public.agent_session_events (session_id, job_id, conversation_id, turn_id, kind, payload)
                    select $1, $2, $3, $4, 'progress', jsonb_build_object('text', 'line ' || g) from generate_series(1, $5::int) g`,
      [a.sessionId, a.jobId, c, turnId, EVENTS_PER_READ + 20]);
    const seen: number[] = [];
    let after = cursor, more = true, reads = 0;
    while (more && reads < 5) {
      const r = await conversationView(sql, { conversationId: c, userId: ana, after });
      if (!r.ok) throw new Error(r.message);
      seen.push(...r.view.events.map((e) => e.seq));
      ({ cursor: after, more } = r.view);
      reads++;
    }
    expect(reads).toBe(2);
    expect(seen).toHaveLength(EVENTS_PER_READ + 20);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.every((s) => s > cursor)).toBe(true);
    const again = await conversationView(sql, { conversationId: c, userId: ana, after });
    expect(again.ok && again.view.events).toEqual([]);
    await db.query(`delete from public.agent_session_events where conversation_id = $1 and kind = 'progress'`, [c]);
  });
});

describe("[AS.P6] a question while the panel is closed (§5 Q8, §16.2 #3)", () => {
  it("[AS.P6a] [AS.P6] one Needs-you item for the starter alone, naming nothing of the question; none while the panel is open; it goes when the panel opens", async () => {
    const a = await agentOf(c);
    await db.query(`update public.agent_conversations set panel_seen_at = now() where id = $1`, [c]);
    await streamBatch(sql, a, { events: [{ kind: "question", turnId, payload: { questions: [{ id: "q1", text: "Keep the SECRET tire example?", choices: ["Yes", "No"] }] } }] });
    expect(await raiseQuestionIfAway(sql, c)).toBe(false); // the panel is open: the question is inline
    await db.query(`update public.agent_conversations set panel_seen_at = now() - interval '5 minutes' where id = $1`, [c]);
    expect(await raiseQuestionIfAway(sql, c)).toBe(true);
    expect(await raiseQuestionIfAway(sql, c)).toBe(false); // one item, not one per batch
    const item = (await db.query<{ kind: string; addressed_to: string[]; payload: Record<string, unknown>; state: string }>(
      `select kind, addressed_to::text[] as addressed_to, payload, state from public.needs_you where dedupe_key = $1`, [questionKey(c)])).rows;
    expect(item).toHaveLength(1);
    expect(item[0]).toMatchObject({ kind: "question", addressed_to: [ana], payload: { from: "conversation", conversationId: c } });
    expect(JSON.stringify(item[0]!.payload)).not.toMatch(/SECRET|tire|Gases|choices|questions/);
    await settleQuestionItem(sql, c);
    expect((await db.query<{ state: string }>(`select state from public.needs_you where dedupe_key = $1`, [questionKey(c)])).rows[0]!.state).toBe("obsolete");
    // No question asked lately: nothing raised.
    await db.query(`update public.agent_session_events set at = now() - interval '10 minutes' where conversation_id = $1 and kind = 'question'`, [c]);
    expect(await raiseQuestionIfAway(sql, c)).toBe(false);
  });
});

describe("[AS.P7] Continue with a recap; History's Undo (owner Q2, §6)", () => {
  it("[AS.P7a] [AS.P7] [AS.49] Continue: a new conversation whose first message carries what was said and what became of the changes, never a file's text; only for its starter", async () => {
    const a = await agentOf(c);
    await streamBatch(sql, a, { events: [{ kind: "text", turnId, payload: { text: "Done: the slides now use R = 0.08206." } }, { kind: "done", turnId, payload: {} }] });
    expect(await continueConversation(sql, { fromId: c, userId: ana, tools: TOOLS })).toMatchObject({ ok: false, status: 409 }); // still going on
    expect((await endByPerson(sql, { conversationId: c, userId: ana })).ok).toBe(true);
    await pass();
    // The ended conversation in Ana's list (its unsaved file counted), nobody else's.
    const snap = await panelSnapshot(sql, { packageId: pkg, userId: ana });
    expect(snap.mine).toBeNull();
    expect(snap.ended).toEqual([expect.objectContaining({ id: c, title: "Tighten the Gases slides", turns: 1, unsaved: 1 })]);
    expect((await panelSnapshot(sql, { packageId: pkg, userId: ben })).ended).toEqual([]);
    expect(await continueConversation(sql, { fromId: c, userId: ben, tools: TOOLS })).toMatchObject({ ok: false, status: 404 });
    // The panel pre-warmed a conversation when it opened (nobody wrote in it yet): Continue gives that one the recap.
    const pre = await startConversation(sql, { packageId: pkg, userId: ana, tools: TOOLS });
    if (!pre.ok) throw new Error(pre.message);
    const r = await continueConversation(sql, { fromId: c, userId: ana, tools: TOOLS });
    if (!r.ok) throw new Error(r.message);
    expect(r.existing).toBe(false);
    expect(r.conversationId).toBe(pre.conversationId);
    const note = String((await db.query<{ pending_note: string }>(`select pending_note from public.agent_conversations where id = $1`, [r.conversationId])).rows[0]!.pending_note);
    expect(note).toMatch(/They asked: Tighten the Gases slides/);
    expect(note).toMatch(/You answered: Done: the slides now use R = 0\.08206\./);
    // [AS.P12n] What became of the changes, by path (§22.5).
    expect(note).toMatch(/What happened to the changes you made \(paths only\):\n- Still unsaved, waiting for them to keep or discard \(read the course as it is now\): slides\/gases\.slides\.md/);
    expect(note).not.toMatch(/SECRET|Context:/);
    expect(note.length).toBeLessThanOrEqual(3600);
    // [AS.49a] It says what it continues (blind check 2026-12-08, §22: a Continue that worked looked like nothing
    // happened): the earlier one's name, read by its starter only; a plain start or pre-warm continues nothing.
    const v = await conversationView(sql, { conversationId: r.conversationId, userId: ana, after: 0 });
    expect(v.ok && v.view.conversation.continues).toBe("Tighten the Gases slides");
    // [AS.P12e] The list knows the current conversation went on from it (no second Continue offered there).
    expect(v.ok && v.view.conversation.continuesId).toBe(c);
    expect((await panelSnapshot(sql, { packageId: pkg, userId: ana })).ended.find((e) => e.id === c)).toMatchObject({ continuedIn: "current" });
    expect(await conversationView(sql, { conversationId: r.conversationId, userId: ben, after: 0 })).toMatchObject({ ok: false, status: 404 });
    // A live conversation already written in goes on as it is: no recap pushed into it.
    await db.query(`update public.agent_conversations set pending_note = null where id = $1`, [r.conversationId]);
    expect((await sendMessage(sql, { conversationId: r.conversationId, userId: ana, text: "Hello" })).ok).toBe(true);
    expect(await continueConversation(sql, { fromId: c, userId: ana, tools: TOOLS })).toMatchObject({ ok: true, existing: true, conversationId: r.conversationId });
    expect((await db.query<{ pending_note: string | null }>(`select pending_note from public.agent_conversations where id = $1`, [r.conversationId])).rows[0]!.pending_note).toBeNull();
    await endByPerson(sql, { conversationId: r.conversationId, userId: ana });
    // Listed under the same name, marked as a continuation.
    const listed = (await panelSnapshot(sql, { packageId: pkg, userId: ana })).ended.find((e) => e.id === r.conversationId);
    expect(listed).toMatchObject({ title: "Tighten the Gases slides", continued: true });
    expect((await panelSnapshot(sql, { packageId: pkg, userId: ana })).ended.find((e) => e.id === c)).toMatchObject({ continuedIn: "later" });
    // [AS.49b] Continue right after an End (no pre-warm in between: the blind check's path) makes a new conversation
    // with the recap and the name; its refusal (an archived course) comes back in words.
    await pass();
    const again = await continueConversation(sql, { fromId: c, userId: ana, tools: TOOLS });
    if (!again.ok) throw new Error(again.message);
    expect(again.existing).toBe(false);
    const v2 = await conversationView(sql, { conversationId: again.conversationId, userId: ana, after: 0 });
    expect(v2.ok && v2.view.conversation.continues).toBe("Tighten the Gases slides");
    expect(String((await db.query<{ n: string }>(`select pending_note as n from public.agent_conversations where id = $1`, [again.conversationId])).rows[0]!.n)).toMatch(/They asked: Tighten the Gases slides/);
    await endByPerson(sql, { conversationId: again.conversationId, userId: ana });
    await pass();
    await db.query(`update public.packages set archived_at = now() where id = $1`, [pkg]);
    try {
      expect(await continueConversation(sql, { fromId: c, userId: ana, tools: TOOLS })).toMatchObject({ ok: false, status: 409, message: "This course is archived: the assistant can't change it." });
    } finally { await db.query(`update public.packages set archived_at = null where id = $1`, [pkg]); }
  });

  it("[AS.P7b] [AS.P7] History: a version a conversation's Keep made is offered for Undo; a request's own hand-in and other versions are not", async () => {
    const d = (await db.query<{ id: string }>(`select id from public.agent_changesets where conversation_id = $1 and status = 'draft'`, [c])).rows[0]!;
    const [k, k2] = await Promise.all([keepDraft(sql, { conversationId: c, userId: ana, draftId: d.id }), keepDraft(sql, { conversationId: c, userId: ana, draftId: d.id })]);
    expect([k.ok, k2.ok]).toEqual([true, true]);
    expect((await db.query(`select 1 from public.write_queue where idem_key = $1`, [`changeset:${d.id}`])).rows).toHaveLength(1);
    // A Keep pressed again answers with what happened (the panel's second press sends nothing; the server is idempotent too).
    expect(await keepDraft(sql, { conversationId: c, userId: ana, draftId: d.id })).toMatchObject({ ok: true, again: true });
    const kept = "a".repeat(40), mine = "b".repeat(40), job = "c".repeat(40);
    const q = (await db.query<{ id: string }>(`insert into public.write_queue (package_id, kind, idem_key, payload, invoker_id, status, result) values ($1, 'changeset', 'changeset:panel-kept', '{"files":[]}', $2, 'done', $3::text::jsonb) returning id::text`,
      [pkg, ana, JSON.stringify({ base: "f".repeat(40), commits: [kept] })])).rows[0]!.id;
    await db.query(`update public.agent_changesets set queue_row_id = $2::uuid, status = 'done' where id = $1`, [d.id, q]);
    const qj = (await db.query<{ id: string }>(`insert into public.write_queue (package_id, kind, idem_key, payload, invoker_id, status, result) values ($1, 'changeset', 'changeset:panel-job', '{"files":[]}', $2, 'done', $3::text::jsonb) returning id::text`,
      [pkg, ben, JSON.stringify({ base: "f".repeat(40), commits: [job] })])).rows[0]!.id;
    const a = await agentOf(c);
    await db.query(`insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, queue_row_id) values ('cset-panel-job', $1, $2, $3, 'done', 1, $4::uuid)`, [pkg, a.jobId, ben, qj]);
    const m = await keptChangesBySha(sql, pkg, [kept, mine, job, "not-a-sha"]);
    expect([...m]).toEqual([[kept, { id: d.id, undo: "none" }]]);
    expect((await keptChangesBySha(sql, pkg2, [kept])).size).toBe(0);
  });

  it("[AS.P7c] [AS.P7] History never offers Undo twice (§19.3 #8): an undo on its way reads as undoing, a landed one as undone; one that didn't land, or another change's, leaves Undo offered", async () => {
    const d = (await db.query<{ id: string }>(`select id from public.agent_changesets where conversation_id = $1 and status = 'done'`, [c])).rows[0]!;
    const kept = "a".repeat(40);
    const undoOf = async () => (await keptChangesBySha(sql, pkg, [kept])).get(kept)?.undo;
    // Through queue_insert, as Undo queues them: it stores the key as `<kind>:<idem>` (live 2026-12-07: a match on the
    // bare `undo:` key never saw a landed Undo, so History kept offering it).
    const restore = async (idem: string, status: string, packageId = pkg) => {
      const id = (await db.query<{ id: string }>(`select public.queue_insert($1, 'restore', $2, '{"files":[]}'::jsonb, $3::uuid)::text as id`, [packageId, idem, ana])).rows[0]!.id;
      await db.query(`update public.write_queue set status = $2 where id = $1::uuid`, [id, status]);
      return id;
    };
    expect(await undoOf()).toBe("none");
    // Not this change's: a change whose id starts the same, the same key on another course, a plain restore.
    await restore(`undo:${d.id}0:slides/gases.slides.md:u1`, "done");
    await restore(`undo:${d.id}:slides/gases.slides.md:u2`, "done", pkg2);
    await restore(`restore-${d.id}`, "done");
    // An undo that didn't land: Undo offered again.
    await restore(`undo:${d.id}:slides/gases.slides.md:u3`, "refused");
    expect(await undoOf()).toBe("none");
    expect(await undoStateOf(sql, pkg, d.id)).toBe("none");
    // On its way: not offered (undoing); landed: undone.
    const row = await restore(`undo:${d.id}:slides/gases.slides.md:u4`, "queued");
    expect(await undoOf()).toBe("undoing");
    expect(await undoStateOf(sql, pkg, d.id)).toBe("undoing");
    await db.query(`update public.write_queue set status = 'done' where id = $1::uuid`, [row]);
    expect(await undoOf()).toBe("undone");
    expect(await undoStateOf(sql, pkg, d.id)).toBe("undone");
  });
});

describe("[AS.P12] Continue's recap: what became of every change (second blind check 2026-12-08, §22.5)", () => {
  it("[AS.P12n] [AS.P12] kept (History), kept then undone, left out, discarded, both kept, refused: each path with its outcome, oldest first", async () => {
    const a = await agentOf(c);
    const queueRow = async (key: string, status: string, files: string[], result: unknown) => (await db.query<{ id: string }>(
      `insert into public.write_queue (package_id, kind, idem_key, payload, invoker_id, status, result) values ($1, 'changeset', $2, $3::text::jsonb, $4, $5, $6::text::jsonb) returning id::text`,
      [pkg, key, JSON.stringify({ files: files.map((path) => ({ path, baseVersion: null, text: "x" })) }), ana, status, JSON.stringify(result)])).rows[0]!.id;
    const set = async (id: string, status: string, q: string | null, paths: string[] | null = null, reason: string | null = null) => db.query(
      `insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, queue_row_id, conversation_id, pending_paths, reason, updated_at)
       values ($1, $2, $3, $4, $5, 1, $6::uuid, $7, $8, $9, now() + interval '1 hour')`, [id, pkg, a.jobId, ana, status, q, c, paths, reason]);
    await set("cset-recap-k1", "done", await queueRow("changeset:recap-k1", "done", ["notes/kept.md", "notes/both.md"], { commits: ["e".repeat(40)], files: [{ path: "notes/kept.md", outcome: "landed" }, { path: "notes/both.md", outcome: "both-changed" }] }));
    await set("cset-recap-k2", "done", await queueRow("changeset:recap-k2", "refused", ["notes/refused.md"], {}));
    await set("cset-recap-d1", "discarded", null, ["notes/discarded-at-end.md"]);
    await set("cset-recap-d2", "discarded", null, ["notes/kept-meanwhile.md"], "kept meanwhile");
    for (const p of [{ paths: ["notes/left.md"], why: "left-out" }, { paths: ["notes/thrown.md"], why: "discarded" }, { paths: ["notes/old.md"] }]) {
      await db.query(`insert into public.agent_conversation_inbox (conversation_id, kind, payload) values ($1, 'revert', $2::text::jsonb)`, [c, JSON.stringify(p)]);
    }
    const got = await recapChanges(sql, [c]);
    expect(got).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "slides/gases.slides.md", outcome: "undone" }), // kept in P7b, undone from History in P7c
      expect.objectContaining({ path: "notes/kept.md", outcome: "kept" }),
      expect.objectContaining({ path: "notes/both.md", outcome: "both-kept" }),
      expect.objectContaining({ path: "notes/refused.md", outcome: "not-saved" }),
      expect.objectContaining({ path: "notes/discarded-at-end.md", outcome: "discarded" }),
      expect.objectContaining({ path: "notes/left.md", outcome: "left-out" }),
      expect.objectContaining({ path: "notes/thrown.md", outcome: "discarded" }),
      expect.objectContaining({ path: "notes/old.md", outcome: "put-back" }),
    ]));
    expect(got.map((x) => x.path)).not.toContain("notes/kept-meanwhile.md");
    // [AS.P13d] The panel's view names the Keeps undone from History (the one P7c undid), and only those (§22.6 #10).
    const undoneIds = (await db.query<{ id: string }>(`select ch.id from public.agent_changesets ch join public.write_queue u on u.kind = 'restore' and u.status = 'done' and u.idem_key like 'restore:undo:' || ch.id || ':%' where ch.conversation_id = $1`, [c])).rows.map((r) => r.id);
    expect(undoneIds.length).toBeGreaterThan(0);
    const cv = await conversationView(sql, { conversationId: c, userId: ana, after: 0 });
    expect(cv.ok && [...(cv.view.undone ?? [])].sort()).toEqual([...new Set(undoneIds)].sort());
    expect(cv.ok && cv.view.undone).not.toContain("cset-recap-k1");
    // Nobody else's conversation counts; nothing but paths and outcomes.
    expect(await recapChanges(sql, [])).toEqual([]);
    expect(JSON.stringify(got)).not.toMatch(/SECRET|"x"/);
  });

  it("[AS.P12r] [AS.52] three changes to ONE page (the third blind check): each told with the reply it came after, so kept / kept-then-undone / discarded can be told apart", async () => {
    // The blind check's conversation: reply 2 kept (stays), reply 3 kept then undone in History, reply 8 discarded.
    const id = "ac-recapwhen001";
    await db.query(`insert into public.agent_conversations (id, session_id, package_id, invoker_id, state, budget_credits, ended_at)
                    select $2, session_id, package_id, invoker_id, 'ended', 5, now() from public.agent_conversations where id = $1`, [c, id]);
    const t0 = Date.parse("2026-12-08T17:20:00Z");
    const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
    for (let k = 1; k <= 9; k++) await db.query(`insert into public.agent_turns (id, conversation_id, seq, message, status, created_at) values ($1, $2, $3, $4, 'done', $5)`, [`at-recapwhen00${k}`, id, k, `Message ${k}`, at(k * 2)]);
    const a = await agentOf(c);
    const page = "study-guide/gases.md";
    const kept = async (cs: string, keptAt: number) => {
      const q = (await db.query<{ id: string }>(`insert into public.write_queue (package_id, kind, idem_key, payload, invoker_id, status, result, created_at) values ($1, 'changeset', $2, $3::text::jsonb, $4, 'done', $5::text::jsonb, $6) returning id::text`,
        [pkg, `changeset:${cs}`, JSON.stringify({ files: [{ path: page, baseVersion: null, text: "x" }] }), ana, JSON.stringify({ commits: ["e".repeat(40)], files: [{ path: page, outcome: "landed" }] }), at(keptAt)])).rows[0]!.id;
      await db.query(`insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, queue_row_id, conversation_id, pending_paths, updated_at) values ($1, $2, $3, $4, 'done', 1, $5::uuid, $6, $7, $8)`,
        [cs, pkg, a.jobId, ana, q, id, [page], at(30)]);
    };
    await kept("draft-recapwhen01", 5); // after reply 2 (started at 4 min)
    await kept("draft-recapwhen02", 7); // after reply 3 (6 min)
    // Its Undo, as queue_insert stores it (`restore:undo:<id>:…`), landed.
    await db.query(`select public.queue_insert($1, 'restore', $2, $3::text::jsonb, $4)`, [pkg, `undo:draft-recapwhen02:${page}:u1`, JSON.stringify({ files: [{ path: page, baseVersion: null, text: "y" }] }), ana]);
    await db.query(`update public.write_queue set status = 'done' where idem_key = $1`, [`restore:undo:draft-recapwhen02:${page}:u1`]);
    await db.query(`insert into public.agent_conversation_inbox (conversation_id, kind, payload, created_at) values ($1, 'revert', $2::text::jsonb, $3)`, [id, JSON.stringify({ paths: [page], why: "discarded" }), at(17)]); // after reply 8 (16 min)
    const got = await recapChanges(sql, [id]);
    expect(got).toEqual([
      { path: page, outcome: "kept", after: 2 },
      { path: page, outcome: "undone", after: 3 },
      { path: page, outcome: "discarded", after: 8 },
    ]);
    const text = changesSection(got);
    expect(text).toContain(`- Kept (saved to the course; each in its History): ${page} (after your reply 2)`);
    expect(text).toContain(`- Kept, then undone by them from History (back as it was before): ${page} (after your reply 3)`);
    expect(text).toContain(`- Discarded by them (put back as it was): ${page} (after your reply 8)`);
    // A conversation it continued: its changes are "in an earlier conversation".
    expect((await recapChanges(sql, [c, id])).filter((x) => x.path === page && x.outcome === "undone")).toEqual([{ path: page, outcome: "undone", earlier: true }]);
  });
});

describe("[AS.P10] the tray's list (phase 4 attack round H1, L2)", () => {
  it("[AS.P10a] [AS.40] a Coursewerk records file in the draft is listed as the course type's records (the old list hid it), and proposed course changes in plain words", async () => {
    const job = (await db.query<{ job_id: string }>(`select job_id from public.agent_conversations where id = $1`, [c])).rows[0]!.job_id;
    expect(await saveToDraft(sql, { conversationId: c, packageId: pkg, jobId: job, invokerId: ana }, {
      files: [{ path: "provenance/coursewerk/summary.json", baseVersion: null, text: "{}\n" }],
      appends: [{ path: "private/coursewerk/runs.jsonl", baseVersion: sha("x"), append: "{}\n" }],
      courseOps: [{ op: "addChapters", titles: ["Gases"], startParts: false }],
    })).toMatchObject({ ok: true });
    const v = await conversationView(sql, { conversationId: c, userId: ana, after: 0 });
    if (!v.ok) throw new Error(v.message);
    expect(v.view.draft?.files).toEqual(expect.arrayContaining([
      { path: "provenance/coursewerk/summary.json", label: "the course type's records", private: false, records: true },
      { path: "private/coursewerk/runs.jsonl", label: "the course type's records", private: true, records: true },
    ]));
    expect(v.view.draft?.proposals).toEqual(["Add chapters: Gases"]);
  });
});
