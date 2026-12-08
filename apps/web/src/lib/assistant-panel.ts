import "server-only";
/**
 * What the conversation panel reads (assistant-sessions-v3 phase 3), over the server's database, for the starter alone
 * (owner Q6, §7.1): the panel's opening snapshot (the person's live conversation, someone else's busy line without
 * content, the person's ended conversations), one conversation by cursor (its state, turns, the events after the
 * cursor, the draft's file names, the box), the recap that seeds "Continue", and the content-free Needs-you item for a
 * question asked while the panel is closed.
 *
 * Every read here goes through `ownConversation` (the starter, still an editor) or filters by the caller's own id: a
 * co-author learns only that the course is busy and by whom (the same line the start refusal gives, §2.1).
 */
import { isRecordsPath, repoForPath, type Role } from "@alembic/package-contract";
import {
  draftPaths, draftPathShown, jobCeiling, nameOf, ownConversation, pageName, parseCourseOp, readDraft, someoneWaiting, startConversation,
  type SqlClient,
} from "@alembic/package-ops";
import { describeOp } from "./course-op-words";
import type { ConversationView, ConvState, EndedItem, PanelSnapshot, TurnStatus, ViewEvent, ViewTurn } from "./assistant-thread";
export type { EndedItem, PanelSnapshot } from "./assistant-thread";

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };
const no = (status: number, message: string) => ({ ok: false as const, status, message });

/** At most this many events per read (the panel asks again from the cursor while `more`). */
export const EVENTS_PER_READ = 300;

const isPrivate = (p: string) => { try { return repoForPath(p) === "private"; } catch { return false; } };
/** A path's name in the tray: its page's name; the type package's records as such (phase 4 attack round H1). */
export const RECORDS_LABEL = "the course type's records";
const labelOf = (p: string) => { try { return isRecordsPath(p) ? RECORDS_LABEL : pageName(p); } catch { return p.split("/").pop() ?? p; } };

async function balanceOf(sql: SqlClient, userId: string): Promise<number> {
  const { rows } = await sql.query<{ b: string | null }>(
    `select public.ledger_balance(a.id)::text as b from public.ledger_accounts a where a.kind = 'user' and a.user_id = $1::uuid`, [userId]);
  return Number(rows[0]?.b ?? 0);
}

// ---------------------------------------------------------------------------------------------------------------
// The panel's opening snapshot.
// ---------------------------------------------------------------------------------------------------------------

export async function panelSnapshot(sql: SqlClient, i: { packageId: string; userId: string }): Promise<PanelSnapshot> {
  const live = (await sql.query<{ id: string; state: ConvState; invoker_id: string | null }>(
    `select id, state, invoker_id::text as invoker_id from public.agent_conversations where package_id = $1 and state <> 'ended' limit 1`, [i.packageId])).rows[0];
  const mine = live && live.invoker_id === i.userId ? { id: live.id, state: live.state } : null;
  const busy = live && live.invoker_id !== i.userId ? { name: await nameOf(sql, live.invoker_id) } : null;
  const { rows } = await sql.query<{ id: string; started_at: string; ended_at: string | null; end_reason: string | null; title: string | null; first: string | null; turns: number; credits: string; unsaved: number | null }>(
    `select c.id, c.started_at::text as started_at, c.ended_at::text as ended_at, c.end_reason, c.title,
            (select t.message from public.agent_turns t where t.conversation_id = c.id order by t.seq limit 1) as first,
            (select count(*)::int from public.agent_turns t where t.conversation_id = c.id) as turns,
            (select coalesce(sum(t.credits), 0)::text from public.agent_turns t where t.conversation_id = c.id) as credits,
            (select ch.files from public.agent_changesets ch where ch.conversation_id = c.id and ch.status = 'draft' limit 1) as unsaved
       from public.agent_conversations c
      where c.package_id = $1 and c.invoker_id = $2::uuid and c.state = 'ended'
      order by c.started_at desc limit 10`, [i.packageId, i.userId]);
  const ended = rows
    // A pre-warmed conversation nobody wrote in is not worth listing.
    .filter((r) => r.turns > 0 || (r.unsaved ?? 0) > 0)
    .map((r) => ({
      id: r.id, title: titleOf(r.title, r.first), startedAt: r.started_at, endedAt: r.ended_at, endReason: r.end_reason,
      turns: r.turns, credits: Number(r.credits), unsaved: r.unsaved ?? 0, ...(r.title ? { continued: true } : {}),
    }));
  // An archived course is read-only (§19.3 #5): the panel starts nothing on it (the server refuses too).
  const archived = (await sql.query<{ archived: boolean }>(`select archived_at is not null as archived from public.packages where id = $1`, [i.packageId])).rows[0]?.archived === true;
  return { mine, busy, ended, archived };
}

/** A conversation's name in the list: its title, else its first message (without the page context line), shortened. */
export function titleOf(title: string | null, first: string | null): string {
  const t = (title ?? first ?? "").replace(/^Context: [^\n]*(?:\n«[\s\S]*?»)?\n\n/, "").replace(/\s+/g, " ").trim();
  if (!t) return "A conversation with the assistant";
  return t.length > 90 ? `${t.slice(0, 88)}…` : t;
}

// ---------------------------------------------------------------------------------------------------------------
// One conversation, by cursor.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The conversation as its starter's panel shows it: its state and budget, every turn, the events after `after`
 * (at most EVENTS_PER_READ; `more` when there are further ones), the draft's file names (those the person may still
 * change: a private file only while they hold its rights), the box (another course holds it, it rests, someone waits),
 * and the person's balance. Someone else's conversation answers as one that doesn't exist.
 */
export async function conversationView(sql: SqlClient, i: { conversationId: string; userId: string; after: number }): Promise<Result<{ view: ConversationView }>> {
  if (!Number.isSafeInteger(i.after) || i.after < 0) return no(400, "That cursor isn't readable.");
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const { conv, role } = m;
  const c = (await sql.query<{ state: ConvState; budget: string; careful: boolean; end_reason: string | null; started_at: string; ended_at: string | null; sandbox_ref: string | null; job_status: string | null; title: string | null }>(
    `select c.state, c.budget_credits::text as budget, c.careful, c.end_reason, c.started_at::text as started_at, c.ended_at::text as ended_at, c.title,
            s.sandbox_ref, j.status as job_status
       from public.agent_conversations c join public.agent_sessions s on s.id = c.session_id left join public.agent_jobs j on j.id = c.job_id
      where c.id = $1`, [conv.id])).rows[0]!;
  const turns = (await sql.query<{ id: string; seq: number; message: string; status: TurnStatus; model: "default" | "strong"; credits: string; credits_estimated: boolean; credits_final: boolean; end_reason: string | null; started_at: string | null; ended_at: string | null }>(
    `select id, seq, message, status, model, credits::text as credits, credits_estimated, credits_final, end_reason, started_at::text as started_at, ended_at::text as ended_at
       from public.agent_turns where conversation_id = $1 order by seq limit 500`, [conv.id])).rows.map((t): ViewTurn => ({
    id: t.id, seq: t.seq, message: t.message, status: t.status, model: t.model, credits: Number(t.credits), estimated: t.credits_estimated,
    final: t.credits_final, endReason: t.end_reason, startedAt: t.started_at, endedAt: t.ended_at,
  }));
  const evRows = (await sql.query<{ n: string; turn_id: string | null; kind: string; payload: Record<string, unknown> | null; at: string }>(
    `select e.seq::text as n, e.turn_id, e.kind, e.payload, e.at::text as at from public.agent_session_events e
      where e.conversation_id = $1 and e.seq > $2 order by e.seq limit $3`, [conv.id, i.after, EVENTS_PER_READ + 1])).rows;
  const more = evRows.length > EVENTS_PER_READ;
  const events = evRows.slice(0, EVENTS_PER_READ).map((e): ViewEvent => ({ seq: Number(e.n), turnId: e.turn_id, kind: e.kind, payload: shownPayload(e.kind, e.payload ?? {}), at: e.at }));
  const cursor = events.length ? events[events.length - 1]!.seq : i.after;
  const usage = (await sql.query<{ credits: string; estimated: boolean | null }>(
    `select coalesce(sum(u.credits), 0)::text as credits, bool_or(u.estimated) as estimated
       from public.agent_conversations c join public.agent_jobs j on j.id = c.job_id join public.gateway_usage u on u.job_id = j.ai_job_id where c.id = $1`, [conv.id])).rows[0];
  const d = (await sql.query<{ id: string; status: "draft" | "keeping"; reason: string | null; payload: unknown }>(
    `select id, status, reason, pending_payload as payload from public.agent_changesets
      where conversation_id = $1 and invoker_id = $2::uuid and status in ('draft', 'keeping') order by status limit 1`, [conv.id, i.userId])).rows[0];
  // The draft's files the person may be shown (the hand-in's rule: their rights, or Coursewerk's records; a private
  // path while they hold its rights), and its proposed course operations (L2: proposals, raised for the owner or
  // deputy at Keep, never applied by it).
  const draft = d ? readDraft(d.payload) : null;
  const files = draft ? draftPaths(draft).filter((p) => draftPathShown(p, role as Role)) : [];
  const proposals = draft ? draft.courseOps.flatMap((o) => { const op = parseCourseOp(o); return op ? [describeOp(op)] : []; }) : [];
  // The box (§2.1): another course holds it while this one waits; it rests; someone waits for it while this one holds it.
  const otherCourse = c.state === "waiting"
    ? Number((await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where status = 'running' and package_id <> $1`, [conv.package_id])).rows[0]?.n ?? 0) > 0
    : false;
  const restingUntil = c.state === "resting" || c.state === "waiting"
    ? (await sql.query<{ r: string | null }>(
      `select max(resting_until)::text as r from public.agent_sandboxes where retired_at is null and resting_until > now() and ($1::text is null or ref = $1)`, [c.sandbox_ref])).rows[0]?.r ?? null
    : null;
  const waiting = (c.state === "ready" || c.state === "working") && c.sandbox_ref ? await someoneWaiting(sql, c.sandbox_ref).catch(() => false) : false;
  const view: ConversationView = {
    conversation: {
      id: conv.id, state: c.state, budget: Number(c.budget), careful: c.careful, credits: Number(usage?.credits ?? 0), estimated: usage?.estimated === true,
      endReason: c.end_reason, startedAt: c.started_at, endedAt: c.ended_at,
      // Set only by Continue (the earlier conversation's name): the panel says this one goes on from it.
      continues: c.title ?? null,
    },
    turns, events, cursor, more,
    draft: d && (files.length || proposals.length) ? { id: d.id, status: d.status, reason: d.reason, files: files.map((p) => ({ path: p, label: labelOf(p), private: isPrivate(p), ...(isRecordsPath(p) ? { records: true } : {}) })), proposals } : null,
    box: { otherCourse, restingUntil, someoneWaiting: waiting },
    balance: await balanceOf(sql, i.userId),
    ceiling: await jobCeiling(sql),
  };
  return { ok: true, view };
}

/** An event's payload as the panel needs it: only the fields it shows, a page's name beside its path. */
function shownPayload(kind: string, p: Record<string, unknown>): Record<string, unknown> {
  const path = typeof p["path"] === "string" ? p["path"] : null;
  if ((kind === "step" || kind === "file") && path) return { ...p, label: labelOf(path), private: isPrivate(path) };
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Continue with a recap (§2.1, owner Q2).
// ---------------------------------------------------------------------------------------------------------------

/** What fits in the note the next message carries (agent_conversations.pending_note holds at most 4000 characters). */
export const RECAP_CHARS = 3600;

export interface RecapTurn { message: string; reply: string | null; status: string }
/**
 * The recap of an ended conversation: what was shown (the person's messages, the assistant's final words of each
 * reply) and what became of its changes; never a file's text (the harness's own session, which holds every file it
 * read, is gone with its home). Newest turns are kept first when it doesn't all fit.
 */
export function buildRecap(i: { turns: readonly RecapTurn[]; kept: number; discarded: number; unsaved: number }): string {
  const clip = (s: string, n: number) => { const t = s.replace(/^Context: [^\n]*(?:\n«[\s\S]*?»)?\n\n/, "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const head = "This continues an earlier conversation with the same teacher. What was said there, in short:";
  const changes = [
    i.kept ? `they kept your changes ${i.kept === 1 ? "once" : `${i.kept} times`} (now in the course)` : "",
    i.discarded ? `they discarded changes ${i.discarded === 1 ? "once" : `${i.discarded} times`}` : "",
    i.unsaved ? `${i.unsaved} changed ${i.unsaved === 1 ? "file is" : "files are"} still unsaved and waiting for them; read the course as it is now` : "",
  ].filter(Boolean);
  const tail = changes.length ? `\nChanges: ${changes.join("; ")}.` : "";
  const lines: string[] = [];
  let used = head.length + tail.length + 2;
  const turns = [...i.turns].reverse();
  let dropped = 0;
  for (const [k, t] of turns.entries()) {
    const n = i.turns.length - k;
    const line = `${n}. They asked: ${clip(t.message, 500)}${t.reply ? `\n   You answered: ${clip(t.reply, 700)}` : t.status === "stopped" ? "\n   (They stopped that reply.)" : ""}`;
    if (used + line.length + 1 > RECAP_CHARS) { dropped = turns.length - k; break; }
    lines.unshift(line);
    used += line.length + 1;
  }
  return `${head}\n${dropped ? `(${dropped} earlier ${dropped === 1 ? "message" : "messages"} left out.)\n` : ""}${lines.join("\n")}${tail}`.slice(0, RECAP_CHARS);
}

/** The recap of the person's own ended conversation, read on the server (the starter only). */
export async function recapOf(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Result<{ recap: string; packageId: string; title: string }>> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  if (m.conv.state !== "ended") return no(409, "That conversation is still going on.");
  const turns = (await sql.query<{ id: string; message: string; status: string }>(`select id, message, status from public.agent_turns where conversation_id = $1 order by seq`, [m.conv.id])).rows;
  const replies = new Map((await sql.query<{ turn_id: string; text: string | null }>(
    `select distinct on (turn_id) turn_id, payload->>'text' as text from public.agent_session_events
      where conversation_id = $1 and kind = 'text' and turn_id is not null order by turn_id, seq desc`, [m.conv.id])).rows.map((r) => [r.turn_id, r.text]));
  const sets = (await sql.query<{ status: string; files: number }>(`select status, files from public.agent_changesets where conversation_id = $1`, [m.conv.id])).rows;
  const own = (await sql.query<{ title: string | null }>(`select title from public.agent_conversations where id = $1`, [m.conv.id])).rows[0]?.title ?? null;
  return {
    ok: true, packageId: m.conv.package_id, title: titleOf(own, turns[0]?.message ?? null),
    recap: buildRecap({
      turns: turns.map((t) => ({ message: t.message, reply: replies.get(t.id) ?? null, status: t.status })),
      kept: sets.filter((s) => ["queued", "pending", "done", "keeping"].includes(s.status)).length,
      discarded: sets.filter((s) => s.status === "discarded").length,
      unsaved: sets.find((s) => s.status === "draft")?.files ?? 0,
    }),
  };
}

/**
 * Continue (§2.1): a new conversation on the same course, its first message carrying the recap of the ended one, and
 * the earlier one's name as its title (the panel says "Continues …": found in the blind check 2026-12-08, §22, that a
 * Continue that worked looked like nothing happened). A live conversation of the person's own answers as itself (its
 * note untouched); any refusal comes back with its words.
 */
export async function continueConversation(sql: SqlClient, i: { fromId: string; userId: string; tools: readonly string[] }): Promise<Result<{ conversationId: string; state: ConvState; existing: boolean }>> {
  const r = await recapOf(sql, { conversationId: i.fromId, userId: i.userId });
  if (!r.ok) return r;
  const s = await startConversation(sql, { packageId: r.packageId, userId: i.userId, tools: i.tools });
  if (!s.ok) return s;
  // The panel pre-warms a conversation as soon as it opens (Q9), so the person's own live one is usually there, still
  // unused: it takes the recap as a new one would (found live on testing: Continue was otherwise never possible).
  // One already written in goes on as it is.
  const set = await sql.query<{ id: string }>(
    `update public.agent_conversations c set pending_note = $2, title = $4 where c.id = $1 and c.invoker_id = $3::uuid and c.state <> 'ended'
        and not exists (select 1 from public.agent_turns t where t.conversation_id = c.id) returning c.id`, [s.conversationId, r.recap, i.userId, r.title.slice(0, 200)]);
  return set.rows.length ? { ...s, existing: false } : s;
}

// ---------------------------------------------------------------------------------------------------------------
// A question while the panel is closed (§5 Q8, §16.2 #3): one content-free item for the starter.
// ---------------------------------------------------------------------------------------------------------------

/** The panel says it is open every minute (`seen`); older than this, it is closed. */
export const PANEL_OPEN_SECONDS = 90;
export const questionKey = (conversationId: string) => `conv-question:${conversationId}`;

/**
 * The assistant asked a question (a stored `question` event in the last two minutes) and the starter's panel isn't
 * open: one Needs-you item, addressed to them alone, that says only that there is a question and opens the assistant.
 * Its words never carry the question (Needs-you rows are read by every member; the conversation is the starter's).
 */
export async function raiseQuestionIfAway(sql: SqlClient, conversationId: string): Promise<boolean> {
  const c = (await sql.query<{ package_id: string; invoker_id: string | null; open: boolean; asked: boolean }>(
    `select c.package_id, c.invoker_id::text as invoker_id,
            coalesce(c.panel_seen_at > now() - make_interval(secs => $2), false) as open,
            exists (select 1 from public.agent_session_events e where e.conversation_id = c.id and e.kind = 'question' and e.at > now() - interval '2 minutes') as asked
       from public.agent_conversations c where c.id = $1 and c.state <> 'ended'`, [conversationId, PANEL_OPEN_SECONDS])).rows[0];
  if (!c || !c.invoker_id || c.open || !c.asked) return false;
  const id = (await sql.query<{ id: string | null }>(
    `select public.needs_you_raise($1, 'question', 'platform', $2, $3::text::jsonb, null, null, false, array[$4::uuid], false)::text as id`,
    [c.package_id, questionKey(conversationId), JSON.stringify({ from: "conversation", conversationId }), c.invoker_id])).rows[0]?.id;
  return Boolean(id);
}

/** The panel is open again, or the person wrote: the item has done its work. */
export async function settleQuestionItem(sql: SqlClient, conversationId: string): Promise<void> {
  if (!/^ac-[a-z0-9]{12}$/.test(conversationId)) return;
  await sql.query(`update public.needs_you set state = 'obsolete' where dedupe_key = $1 and state in ('waiting', 'shown')`, [questionKey(conversationId)]);
}

// ---------------------------------------------------------------------------------------------------------------
// History: which versions a conversation's Keep made (their "Undo this assistant change" button, §6).
// ---------------------------------------------------------------------------------------------------------------

/** A kept change's Undo (§19.3 #8): none yet, one on its way (its restore rows queued), or done. */
export type UndoState = "none" | "undoing" | "undone";
export interface KeptChange { id: string; undo: UndoState }

/**
 * Of the given versions (commit ids), those one Keep of a conversation landed, with the kept change's id and whether it
 * was undone. History is everyone's (§7.1: kept changes show for all), so this names no conversation and no person
 * beyond what History says.
 *
 * Undone, from the data: Undo queues one `restore` row per file with the idem key `undo:<change id>:<path>:<uuid>`, stored by queue_insert as `restore:undo:…`
 * (undoAssistantChange). A row of that change that landed (`done`) makes it "undone"; one still on its way (queued,
 * processing, retry) makes it "undoing"; either way History doesn't offer Undo again. Rows that didn't land (refused,
 * bounced, failed) don't count: Undo is offered again.
 */
export async function keptChangesBySha(sql: SqlClient, packageId: string, shas: readonly string[]): Promise<Map<string, KeptChange>> {
  const want = shas.filter((s) => /^[0-9a-f]{40}$/.test(s));
  if (!want.length) return new Map();
  const { rows } = await sql.query<{ id: string; sha: string; done: boolean; pending: boolean }>(
    `select c.id, x.sha,
            exists (select 1 from public.write_queue u where u.package_id = c.package_id and u.kind = 'restore'
                       and left(u.idem_key, length('restore:undo:' || c.id || ':')) = 'restore:undo:' || c.id || ':' and u.status = 'done') as done,
            exists (select 1 from public.write_queue u where u.package_id = c.package_id and u.kind = 'restore'
                       and left(u.idem_key, length('restore:undo:' || c.id || ':')) = 'restore:undo:' || c.id || ':' and u.status in ('queued', 'processing', 'retry')) as pending
       from public.agent_changesets c join public.write_queue q on q.id = c.queue_row_id
       cross join lateral jsonb_array_elements_text(case when jsonb_typeof(q.result->'commits') = 'array' then q.result->'commits' else '[]'::jsonb end) as x(sha)
      where c.package_id = $1 and c.conversation_id is not null and q.kind = 'changeset' and q.status = 'done' and x.sha = any($2::text[])`,
    [packageId, want]);
  return new Map(rows.map((r) => [r.sha, { id: r.id, undo: r.done ? "undone" : r.pending ? "undoing" : "none" }]));
}

/** One kept change's Undo state (the same rule as keptChangesBySha), for the Undo action's guard against a stale page. */
export async function undoStateOf(sql: SqlClient, packageId: string, changesetId: string): Promise<UndoState> {
  const r = (await sql.query<{ done: boolean; pending: boolean }>(
    `select coalesce(bool_or(u.status = 'done'), false) as done, coalesce(bool_or(u.status in ('queued', 'processing', 'retry')), false) as pending
       from public.write_queue u
      where u.package_id = $1 and u.kind = 'restore' and left(u.idem_key, length($2)) = $2`, [packageId, `restore:undo:${changesetId}:`])).rows[0];
  return r?.done ? "undone" : r?.pending ? "undoing" : "none";
}
