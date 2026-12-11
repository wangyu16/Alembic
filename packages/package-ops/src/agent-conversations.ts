/**
 * Conversations with the course assistant (docs/specs/v3/assistant-sessions-v3.md, phase 1): the durable logic, over
 * SQL only (no sandbox, no framework), shared by the web's person and agent endpoints and the worker's orchestrator.
 *
 * A conversation belongs to one person and one course; under the hood it is one long `agent_jobs` row (kind
 * 'conversation', task a fixed text), so the sandbox's auth, the gateway key, the hold and "one live job per course"
 * are unchanged. A turn is one message and its reply. The relay in the sandbox reads its inbox (messages, Stop,
 * set_model, revert, end) by cursor and posts batches of events back. One message is in flight at a time: the next
 * queued turn is handed out only after the current one ends (§5, phase 0). A turn's credits are the gateway's usage
 * rows of the conversation's AI job, by time (one call at a time per key, so the calls are strictly ordered; §8).
 *
 * Who sees what (owner, Q6; §7.1): only the starter reads a conversation, its turns, events and drafts; every person
 * call here checks the caller is the starter and still an editor. Nothing here reads or judges content (FD-09/FD-10).
 */
import { randomBytes } from "node:crypto";
import { ASSISTANT_MODEL, ASSISTANT_STRONG_MODEL } from "@alembic/ai-assist";
import { can, normalizePath, type Role } from "@alembic/package-contract";
import type { SqlClient } from "./sql-queue-store";
import { CONVERSATION_DEFAULT_BUDGET, conversationDefaultBudget, jobCeiling, jobLimit, notEnoughCreditLine } from "./job-credit";
import { keptApplied, noteKept, type KeptItem } from "./agent-drafts";

/** The fixed task text of a conversation's job (members read `task`; the first message never goes there). */
export const CONVERSATION_TASK = "Conversation with the assistant";

/** The owner's numbers (2026-11-29, §13 Q1, Q5, Q7) and the bounds around them. */
export const CONVERSATION_LIMITS = {
  /** Idle window after the last turn (Q1). */
  idleMinutes: 10,
  /** … when someone waits for the box (Q1). */
  idleWaitingMinutes: 2,
  /** A warmed conversation nobody wrote in, and whose panel isn't open (§2.1 pre-warm). */
  unusedMinutes: 2,
  /** Warm limit (Q1). */
  warmMinutes: 120,
  /** … when someone waits (Q1). */
  warmWaitingMinutes: 60,
  /** One turn's limit (§7); capped by the operator's longest single job (`conversationLimitsUnder`). */
  turnMinutes: 30,
  /** A Stop the relay never answered: the turn is ended by the server after this (a dead relay). */
  stopGraceSeconds: 60,
  /**
   * The default budget (Q5), one click raises it by this much. Both are bounded by the operator's ceiling for one job
   * (job-credit.ts, owner 2026-12-01): the default is the lower of the two, a raise never goes past the ceiling.
   */
  budget: CONVERSATION_DEFAULT_BUDGET,
  raiseStep: 200,
  messageChars: 8000,
  /** Messages waiting behind the one being answered. */
  queuedTurns: 5,
  /** Unkept changes wait this long in Needs you, then are discarded (Q7). */
  draftDays: 7,
  /** The relay's long poll (well under Cloudflare's 100 s). */
  inboxWaitSeconds: 25,
  /** Events stored per conversation per minute (deltas are never stored). */
  eventsPerMinute: 600,
  eventsPerBatch: 40,
  deltasPerBatch: 200,
  batchBytes: 512 * 1024,
  /**
   * Flood bounds on the relay's stream (phase 4 attack round M1), counted on the server per conversation (the relay's
   * own, lower limits are its courtesy, not the guard): stream POSTs (delta-only ones too: each is a Broadcast) at most
   * `postsPerWindow` in `postsWindowSeconds` (about 5 a second; the relay posts about 4); the stored events' bytes at
   * most 1 MiB a minute and 8 MiB per turn (past that a reply's lines are no longer stored, its end still is); the
   * Broadcast's text at most 2 MiB a minute. A refusal is a 429 with Retry-After, which the relay waits out.
   */
  postsPerWindow: 25,
  postsWindowSeconds: 5,
  storedBytesPerMinute: 1024 * 1024,
  storedBytesPerTurn: 8 * 1024 * 1024,
  deltaBytesPerMinute: 2 * 1024 * 1024,
} as const;

export type ConversationState = "warming" | "ready" | "working" | "waiting" | "resting" | "ended";
export type EndReason = "person" | "idle" | "limit" | "role" | "handout" | "credit" | "failed" | "rest" | "start";
/** `elsewhere`: the person's own conversation open on another course (one at a time, phase 4 attack round M2). */
export interface Elsewhere { conversationId: string; packageId: string; title: string }
export type Outcome<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string; elsewhere?: Elsewhere };

const hex12 = () => randomBytes(6).toString("hex");
export const newConversationId = () => `ac-${hex12()}`;
const newTurnId = () => `at-${hex12()}`;
const newJobId = () => `aj-${hex12()}`;
const newSessionId = () => `as-${hex12()}`;
export const newDraftId = () => `draft-${hex12()}`;
const no = (status: number, message: string) => ({ ok: false as const, status, message });

/** The model names a turn may use; both are on the conversation key's list (named only in ai-assist, rule 6). */
export const modelFor = (m: "default" | "strong") => (m === "strong" ? ASSISTANT_STRONG_MODEL : ASSISTANT_MODEL);

export type ConvRow = {
  id: string; session_id: string; package_id: string; invoker_id: string | null; job_id: string | null; state: ConversationState;
  budget_credits: string; careful: boolean; ended_at: string | null; session_state: string; job_status: string | null; ai_job_id: string | null;
};

const CONV_COLS = `c.id, c.session_id, c.package_id, c.invoker_id::text as invoker_id, c.job_id, c.state, c.budget_credits::text as budget_credits, c.careful,
  c.ended_at::text as ended_at, s.state as session_state, j.status as job_status, j.ai_job_id::text as ai_job_id`;

async function convOf(sql: SqlClient, id: string): Promise<ConvRow | null> {
  if (!/^ac-[a-z0-9]{12}$/.test(id)) return null;
  const { rows } = await sql.query<ConvRow>(
    `select ${CONV_COLS} from public.agent_conversations c join public.agent_sessions s on s.id = c.session_id
       left join public.agent_jobs j on j.id = c.job_id where c.id = $1`, [id]);
  return rows[0] ?? null;
}

async function roleOf(sql: SqlClient, packageId: string, userId: string): Promise<Role> {
  const { rows } = await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [packageId, userId]);
  return (rows[0]?.r ?? "none") as Role;
}

/** The starter's own conversation, they still an editor of its course; or the refusal in plain words. */
export async function ownConversation(sql: SqlClient, conversationId: string, userId: string) { return mine(sql, conversationId, userId); }
async function mine(sql: SqlClient, conversationId: string, userId: string): Promise<{ ok: true; conv: ConvRow; role: Role } | { ok: false; status: number; message: string }> {
  const conv = await convOf(sql, conversationId);
  // Someone else's conversation reads exactly like none at all (owner, Q6).
  if (!conv || conv.invoker_id !== userId) return no(404, "No such conversation.");
  const role = await roleOf(sql, conv.package_id, userId);
  if (!can(role, "agent.talk")) return no(403, "Only the course's editors can talk with the assistant.");
  return { ok: true, conv, role };
}

/** An archived (read-only) course: said where a conversation would start (the panel shows the same words). */
export const ARCHIVED_WORDS = "This course is archived: the assistant can't change it.";

export const pausedWords = (state: string) =>
  state === "paused:handout"
    ? "The course is on its owner's computer; the assistant waits until it comes back. Editing works as usual."
    : "The assistant is paused for this course. The owner can let it go on.";

export async function nameOf(sql: SqlClient, userId: string | null): Promise<string> {
  if (!userId) return "Someone";
  const { rows } = await sql.query<{ n: string | null }>(`select coalesce(nullif(display_name, ''), github_username) as n from public.profiles where id = $1::uuid`, [userId]);
  return rows[0]?.n?.trim() || "Someone";
}

/** The person's spendable balance (the ledger's own sum). */
async function balanceOf(sql: SqlClient, userId: string): Promise<number> {
  const { rows } = await sql.query<{ b: string | null }>(
    `select public.ledger_balance(a.id)::text as b from public.ledger_accounts a where a.kind = 'user' and a.user_id = $1::uuid`, [userId]);
  return Number(rows[0]?.b ?? 0);
}

// ---------------------------------------------------------------------------------------------------------------
// The person's side.
// ---------------------------------------------------------------------------------------------------------------

/**
 * Start (or pre-warm) a conversation (§2.1): its job waits for the box; nothing is held or charged until warm-up
 * (the hold is taken after prepare, as for jobs). Asking again while the person's own conversation is live answers
 * with it. `tools`: the job's grant (every command; agent_jobs.tools).
 */
export async function startConversation(sql: SqlClient, i: { packageId: string; userId: string; tools: readonly string[]; scope?: Record<string, unknown>; budget?: number }): Promise<Outcome<{ conversationId: string; state: ConversationState; existing: boolean }>> {
  const who = (await sql.query<{ r: string | null; archived: boolean | null }>(
    `select public.course_role_of($1, $2::uuid) as r, (select archived_at is not null from public.packages where id = $1) as archived`, [i.packageId, i.userId])).rows[0];
  const role = (who?.r ?? "none") as Role;
  if (!can(role, "agent.talk")) return no(403, "Only the course's editors can talk with the assistant.");
  // An archived course is read-only (§19.3 #5): nothing the assistant did could be kept, so it doesn't start.
  if (who?.archived !== false) return no(409, ARCHIVED_WORDS);
  // One ceiling for every job (owner 2026-12-01): a budget asked for is at most the ceiling; none asked for is the
  // default under the ceiling, or the person's free credit when that is lower (checked below, with the balance).
  const ceiling = await jobCeiling(sql);
  if (i.budget !== undefined && (!Number.isInteger(i.budget) || i.budget < 1 || i.budget > ceiling)) return no(400, `A conversation's budget is between 1 and ${ceiling} credits.`);
  const scope = scopeOf(i.scope);
  await sql.query(`insert into public.agent_sessions (id, package_id) values ($1, $2) on conflict (package_id) do nothing`, [newSessionId(), i.packageId]);
  // One live conversation per person (phase 4 attack round M2; 0114's index): one on another course is ended here when
  // nobody wrote in it and it holds no unsaved changes (a pre-warm the person walked away from); else they are told
  // where it is, with what they need to go there or end it.
  const other = await openElsewhere(sql, i.userId, i.packageId);
  if (other) return other;
  const live = async (): Promise<Outcome<{ conversationId: string; state: ConversationState; existing: boolean }> | null> => {
    const { rows } = await sql.query<{ id: string; invoker_id: string | null; state: ConversationState }>(
      `select id, invoker_id::text as invoker_id, state from public.agent_conversations where package_id = $1 and state <> 'ended'`, [i.packageId]);
    const c = rows[0];
    if (c && c.invoker_id === i.userId) return { ok: true, conversationId: c.id, state: c.state, existing: true };
    if (c) return no(409, `${await nameOf(sql, c.invoker_id)} is talking with the assistant on this course. You can start a conversation when they finish.`);
    const job = await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where package_id = $1 and status in ('starting', 'running')`, [i.packageId]);
    if ((job.rows[0]?.n ?? 0) > 0) return no(409, "The assistant is working on a request for this course. You can start a conversation when it finishes, or stop it on the assistant page.");
    return null;
  };
  const before = await live();
  if (before) return before;
  const st = (await sql.query<{ state: string }>(`select state from public.agent_sessions where package_id = $1`, [i.packageId])).rows[0]?.state ?? "idle";
  if (st.startsWith("paused")) return no(409, pausedWords(st));
  const balance = await balanceOf(sql, i.userId);
  let budget: number;
  if (i.budget !== undefined) {
    budget = i.budget;
    if (balance < budget) return no(402, `A conversation sets aside up to ${budget} credits, and you have ${Math.floor(balance)}. Add credit on the credit page, then try again.`);
  } else {
    const limit = jobLimit(conversationDefaultBudget(ceiling), balance);
    if (limit === null) return no(402, notEnoughCreditLine(balance));
    budget = limit;
  }
  const conversationId = newConversationId();
  const jobId = newJobId();
  try {
    // One statement: the conversation and its job, only while the session isn't paused (a hand-out starting meanwhile
    // can't leave a conversation that would run after the course comes back). The foreign keys between the two rows
    // are checked at the statement's end.
    const ins = await sql.query<{ id: string }>(
      `with s as (select id from public.agent_sessions where package_id = $2 and state not like 'paused%'),
            c as (insert into public.agent_conversations (id, session_id, package_id, invoker_id, job_id, state, scope, budget_credits)
                  select $1, s.id, $2, $3::uuid, $4, 'waiting', $5::text::jsonb, $6 from s returning id),
            j as (insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, tools, kind, conversation_id)
                  select $4, s.id, $2, $3::uuid, 'invoker', $7, 'starting', $6, $8::text[], 'conversation', $1 from s returning id)
       select c.id from c, j`,
      [conversationId, i.packageId, i.userId, jobId, JSON.stringify(scope), budget, CONVERSATION_TASK, [...i.tools]]);
    if (!ins.rows.length) return no(409, "The assistant is paused for this course, so nothing was started or charged.");
  } catch (e) {
    if ((e as { code?: string }).code !== "23505") throw e;
    return (await live()) ?? (await openElsewhere(sql, i.userId, i.packageId)) ?? no(409, "The assistant is busy with this course. Please try again in a moment.");
  }
  return { ok: true, conversationId, state: "waiting", existing: false };
}

/** The words for a conversation open elsewhere (the panel adds its link and End). */
export const elsewhereWords = (title: string) => `You have a conversation with the assistant open in ${title || "another course"}; end it first to start one here.`;

/**
 * The person's own live conversation on another course: none (or an unused one, ended now) → null; else the refusal
 * that names it. An unused one: no message sent, no unsaved changes; ending it costs nothing (a pre-warm holds no
 * credit until it is claimed, and one claimed was never charged a call).
 */
async function openElsewhere(sql: SqlClient, userId: string, packageId: string): Promise<{ ok: false; status: number; message: string; elsewhere: Elsewhere } | null> {
  const { rows } = await sql.query<{ id: string; package_id: string; job_id: string | null; title: string | null; used: boolean }>(
    `select c.id, c.package_id, c.job_id, p.title,
            exists (select 1 from public.agent_turns t where t.conversation_id = c.id)
              or exists (select 1 from public.agent_changesets ch where ch.conversation_id = c.id and ch.status in ('draft', 'keeping')) as used
       from public.agent_conversations c join public.packages p on p.id = c.package_id
      where c.invoker_id = $1::uuid and c.state <> 'ended' and c.package_id <> $2`, [userId, packageId]);
  for (const r of rows) {
    if (!r.used) { await endConversationNow(sql, { id: r.id, job_id: r.job_id }, "person"); continue; }
    return { ok: false, status: 409, message: elsewhereWords(r.title ?? ""), elsewhere: { conversationId: r.id, packageId: r.package_id, title: r.title ?? "" } };
  }
  return null;
}

/** The scope chip (workspace UI §5): the whole course, or one page by its path. Never a permission, only words. */
export function scopeOf(raw: unknown): { kind: "course" } | { kind: "page"; path: string } {
  if (raw && typeof raw === "object" && (raw as { kind?: unknown }).kind === "page") {
    try { return { kind: "page", path: normalizePath(String((raw as { path?: unknown }).path ?? "")) }; } catch { /* a bad path: the whole course */ }
  }
  return { kind: "course" };
}

/** Send a message (§5): a queued turn; the relay is handed it once no turn is working. */
export async function sendMessage(sql: SqlClient, i: { conversationId: string; userId: string; text: string }): Promise<Outcome<{ turnId: string; seq: number; afterCurrent: boolean }>> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const { conv } = m;
  if (conv.state === "ended") return no(409, "This conversation has ended. Start a new one to go on.");
  if (conv.session_state.startsWith("paused")) return no(409, pausedWords(conv.session_state));
  const text = i.text.trim();
  if (!text) return no(400, "Write a message first.");
  if (text.length > CONVERSATION_LIMITS.messageChars) return no(400, `Please keep a message under ${CONVERSATION_LIMITS.messageChars} characters.`);
  const q = await sql.query<{ queued: number; working: number }>(
    `select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'working')::int as working from public.agent_turns where conversation_id = $1`, [conv.id]);
  if ((q.rows[0]?.queued ?? 0) >= CONVERSATION_LIMITS.queuedTurns) return no(429, "Wait for the assistant to answer before sending more.");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { rows } = await sql.query<{ id: string; seq: number }>(
        `insert into public.agent_turns (id, conversation_id, seq, message, model)
         select $1, $2, coalesce(max(seq), 0) + 1, $3, case when c.careful then 'strong' else 'default' end
           from public.agent_conversations c left join public.agent_turns t on t.conversation_id = c.id
          where c.id = $2 and c.state <> 'ended' group by c.id, c.careful
         returning id, seq`,
        [newTurnId(), conv.id, text]);
      if (!rows.length) return no(409, "This conversation has ended. Start a new one to go on.");
      await sql.query(`update public.agent_conversations set panel_seen_at = now() where id = $1`, [conv.id]);
      await sql.query(`select pg_notify('alembic_agent_inbox', $1)`, [conv.id]).catch(() => {});
      return { ok: true, turnId: rows[0]!.id, seq: rows[0]!.seq, afterCurrent: (q.rows[0]?.working ?? 0) > 0 };
    } catch (e) {
      if ((e as { code?: string }).code !== "23505" || attempt === 2) throw e;
    }
  }
  return no(409, "Please send that again.");
}

/**
 * Stop (§5): the turn being answered is interrupted by the relay (the control message, never a signal: phase 0);
 * messages sent after it come back to the composer, in order, unsent: their turns are taken back (deleted: never
 * handed out, so nothing of them exists anywhere else), so the thread never shows them as sent (blind check 2026-12-08,
 * §22). A follow-up the server had already handed out is the turn being answered: it is the one stopped, shown as
 * sent, and not returned. Asking twice sends one Stop.
 */
export async function stopTurn(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Outcome<{ stopping: boolean; returned: string[] }>> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  // Only turns still queued (never started): a hand-out racing this (promoteTurn locks the row) wins or loses whole.
  const back = await sql.query<{ message: string }>(
    `delete from public.agent_turns where conversation_id = $1 and status = 'queued' and started_at is null returning message, seq`, [m.conv.id]);
  const working = await sql.query<{ id: string }>(
    `insert into public.agent_conversation_inbox (conversation_id, kind, turn_id)
     select t.conversation_id, 'stop', t.id from public.agent_turns t
      where t.conversation_id = $1 and t.status = 'working'
        and not exists (select 1 from public.agent_conversation_inbox x where x.turn_id = t.id and x.kind = 'stop')
     returning turn_id as id`, [m.conv.id]);
  const any = await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_turns where conversation_id = $1 and status = 'working'`, [m.conv.id]);
  return { ok: true, stopping: (any.rows[0]?.n ?? 0) > 0 || working.rows.length > 0, returned: (back.rows as Array<{ message: string; seq?: number }>).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).map((r) => r.message) };
}

/** "More careful" (Q10): the stronger model from the next turn on; the relay switches with `set_model` (no restart). */
export async function setCareful(sql: SqlClient, i: { conversationId: string; userId: string; on: boolean }): Promise<Outcome<{ careful: boolean }>> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  if (m.conv.state === "ended") return no(409, "This conversation has ended.");
  const changed = await sql.query<{ id: string }>(`update public.agent_conversations set careful = $2 where id = $1 and careful <> $2 returning id`, [m.conv.id, i.on]);
  if (changed.rows.length) {
    await sql.query(`insert into public.agent_conversation_inbox (conversation_id, kind, payload) values ($1, 'set_model', $2::text::jsonb)`,
      [m.conv.id, JSON.stringify({ model: modelFor(i.on ? "strong" : "default") })]);
  }
  return { ok: true, careful: i.on };
}

/** The panel is open (§2.1 "stays ready while open"): the idle clock counts from the later of this and the last turn. */
export async function markSeen(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Outcome> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  await sql.query(`update public.agent_conversations set panel_seen_at = now() where id = $1 and state <> 'ended'`, [m.conv.id]);
  return { ok: true };
}

/**
 * Raise the budget (§8): one click, by `raiseStep`, at most the ceiling for one job. The hold grows by the difference
 * (ledger_extend, idempotent per target), so a double click raises once. A balance that can't cover it raises nothing.
 */
export async function raiseBudget(sql: SqlClient, i: { conversationId: string; userId: string; to: number }): Promise<Outcome<{ budget: number }>> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  if (m.conv.state === "ended") return no(409, "This conversation has ended.");
  const to = i.to;
  const ceiling = await jobCeiling(sql);
  if (!Number.isInteger(to) || to > ceiling) return no(400, `A conversation's budget is at most ${ceiling} credits.`);
  // Claim the raise on the row first (from the value read), so two different raises can't both extend the hold.
  const claimed = await sql.query<{ old: string }>(
    `with old as (select budget_credits from public.agent_conversations where id = $1 for update)
     update public.agent_conversations c set budget_credits = $2 from old where c.id = $1 and old.budget_credits < $2 returning old.budget_credits::text as old`,
    [m.conv.id, to]);
  const old = claimed.rows[0] ? Number(claimed.rows[0].old) : null;
  if (old === null) {
    const now = Number((await convOf(sql, m.conv.id))?.budget_credits ?? 0);
    return now >= to ? { ok: true, budget: now } : no(409, "The budget changed meanwhile; please try again.");
  }
  const undo = async () => { await sql.query(`update public.agent_conversations set budget_credits = $2 where id = $1 and budget_credits = $3`, [m.conv.id, old, to]); };
  if (m.conv.ai_job_id) {
    const ok = (await sql.query<{ ok: boolean }>(`select public.ledger_extend($1::uuid, $2::numeric, $3) as ok`, [m.conv.ai_job_id, to - old, `budget:${old}:${to}`])).rows[0]?.ok;
    if (!ok) { await undo(); return no(402, "Your balance can't cover a larger budget. Add credit on the credit page, then raise it."); }
  } else if ((await balanceOf(sql, i.userId)) < to) {
    await undo();
    return no(402, "Your balance can't cover a larger budget. Add credit on the credit page, then raise it.");
  }
  if (m.conv.job_id) await sql.query(`update public.agent_jobs set budget_credits = $2 where id = $1 and budget_credits < $2`, [m.conv.job_id, to]);
  return { ok: true, budget: to };
}

/**
 * End the conversation (the person's End): every agent route refuses its job at once (no longer running); the
 * orchestrator ends its processes and frees the box at its next pass. A waiting conversation simply never starts.
 */
export async function endByPerson(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Outcome> {
  const m = await mine(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  if (m.conv.state === "ended") return { ok: true };
  await endConversationNow(sql, m.conv, "person");
  return { ok: true };
}

/** End a conversation and cancel its job (the orchestrator ends its processes and frees the box at its next pass). */
async function endConversationNow(sql: SqlClient, conv: { id: string; job_id: string | null }, reason: EndReason): Promise<void> {
  if (conv.job_id) {
    // Never started: nothing was held; settled at once (as a waiting request's Stop).
    await sql.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), settled_at = now(), spent_credits = 0, summary = 'Conversation ended.' where id = $1 and status = 'starting' and ai_job_id is null`, [conv.job_id]);
    await sql.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), summary = 'Conversation ended.' where id = $1 and status = 'starting'`, [conv.job_id]);
    await sql.query(`update public.agent_jobs set status = 'cancelled', summary = 'Conversation ended.' where id = $1 and status = 'running'`, [conv.job_id]);
  }
  await closeConversation(sql, conv.id, reason);
}

// ---------------------------------------------------------------------------------------------------------------
// Ending (shared by the person's End and the orchestrator's rules).
// ---------------------------------------------------------------------------------------------------------------

/**
 * Mark a conversation ended (idempotent): its working turn ends, queued ones too; an unkept draft stays and raises
 * one Needs-you item for the starter alone (Q7: Keep or Discard there; discarded after 7 days). The item carries no
 * file names or text: Needs you is read by every member, the draft by its starter only (§7.1).
 */
export async function closeConversation(sql: SqlClient, conversationId: string, reason: EndReason): Promise<boolean> {
  const { rows } = await sql.query<{ id: string; package_id: string; invoker_id: string | null }>(
    `update public.agent_conversations set state = 'ended', ended_at = now(), end_reason = $2 where id = $1 and state <> 'ended'
     returning id, package_id, invoker_id::text as invoker_id`, [conversationId, reason]);
  const c = rows[0];
  if (!c) return false;
  await sql.query(`update public.agent_turns set status = 'stopped', end_reason = 'ended', ended_at = now()
                    where conversation_id = $1 and status in ('working', 'queued')`, [conversationId]);
  await settleTurnCredits(sql, conversationId, true);
  await raiseUnsavedItem(sql, conversationId);
  return true;
}

/** The "Unsaved changes from the assistant" item for an ended conversation's draft (none when there is no draft). */
export async function raiseUnsavedItem(sql: SqlClient, conversationId: string): Promise<void> {
  const d = (await sql.query<{ id: string; package_id: string; invoker_id: string | null; files: number }>(
    `select ch.id, ch.package_id, ch.invoker_id::text as invoker_id, ch.files from public.agent_changesets ch
       join public.agent_conversations c on c.id = ch.conversation_id and c.state = 'ended'
      where ch.conversation_id = $1 and ch.status = 'draft' and ch.files > 0`, [conversationId])).rows[0];
  if (!d || !d.invoker_id) return;
  await sql.query(`select public.needs_you_raise($1, 'unsaved-changes', 'platform', $2, $3::text::jsonb, null, null, false, array[$4::uuid], false)`,
    [d.package_id, `unsaved:${d.id}`, JSON.stringify({ conversationId, changesetId: d.id, files: d.files, days: CONVERSATION_LIMITS.draftDays }), d.invoker_id]);
}

/** The draft's item is settled (kept, discarded or purged): it leaves Needs you. */
export async function settleUnsavedItem(sql: SqlClient, packageId: string, draftId: string): Promise<void> {
  await sql.query(`update public.needs_you set state = 'obsolete' where package_id = $1 and dedupe_key = $2 and state in ('waiting', 'shown')`, [packageId, `unsaved:${draftId}`]);
}

/** Drafts of conversations ended more than 7 days ago (Q7): purged (the row stays as `purged`), their items gone. */
export async function purgeUnkeptDrafts(sql: SqlClient, limit = 50): Promise<number> {
  const { rows } = await sql.query<{ id: string; package_id: string }>(
    `update public.agent_changesets ch set status = 'purged', pending_payload = null, pending_paths = null, updated_at = now()
       from public.agent_conversations c
      where c.id = ch.conversation_id and ch.status = 'draft' and c.state = 'ended'
        and c.ended_at < now() - make_interval(days => $1)
        and ch.id in (select ch2.id from public.agent_changesets ch2 join public.agent_conversations c2 on c2.id = ch2.conversation_id
                       where ch2.status = 'draft' and c2.state = 'ended' and c2.ended_at < now() - make_interval(days => $1) limit $2)
     returning ch.id, ch.package_id`, [CONVERSATION_LIMITS.draftDays, limit]);
  for (const r of rows) await settleUnsavedItem(sql, r.package_id, r.id);
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------------
// Metering (§8): a turn's credits are the gateway usage of the conversation's AI job between its start and the next
// turn's start (calls are strictly ordered; a stopped call's usage is written just after the Stop, so the window runs
// to the next turn, not to this one's end). Final once a later turn started or the conversation ended.
// ---------------------------------------------------------------------------------------------------------------

export async function turnCredits(sql: SqlClient, turnId: string): Promise<{ credits: number; estimated: boolean }> {
  const { rows } = await sql.query<{ credits: string; estimated: boolean | null }>(
    `select coalesce(sum(u.credits), 0)::text as credits, bool_or(u.estimated) as estimated
       from public.agent_turns t
       join public.agent_conversations c on c.id = t.conversation_id
       join public.agent_jobs j on j.id = c.job_id
       join public.gateway_usage u on u.job_id = j.ai_job_id
      where t.id = $1 and t.started_at is not null and u.created_at >= t.started_at
        and u.created_at < coalesce((select min(n.started_at) from public.agent_turns n where n.conversation_id = t.conversation_id and n.seq > t.seq and n.started_at is not null), 'infinity'::timestamptz)`,
    [turnId]);
  return { credits: Number(rows[0]?.credits ?? 0), estimated: rows[0]?.estimated === true };
}

/** The conversation's credits so far (every call of its AI job) and its budget. */
export async function conversationCredits(sql: SqlClient, conversationId: string): Promise<{ credits: number; budget: number; estimated: boolean }> {
  const { rows } = await sql.query<{ credits: string; budget: string; estimated: boolean | null }>(
    `select coalesce((select sum(u.credits) from public.gateway_usage u where u.job_id = j.ai_job_id), 0)::text as credits,
            c.budget_credits::text as budget,
            (select bool_or(u.estimated) from public.gateway_usage u where u.job_id = j.ai_job_id) as estimated
       from public.agent_conversations c left join public.agent_jobs j on j.id = c.job_id where c.id = $1`, [conversationId]);
  return { credits: Number(rows[0]?.credits ?? 0), budget: Number(rows[0]?.budget ?? 0), estimated: rows[0]?.estimated === true };
}

/** Recompute the ended turns' credits; `all`: the conversation ended (every turn's window is closed). */
export async function settleTurnCredits(sql: SqlClient, conversationId: string, all = false): Promise<void> {
  const { rows } = await sql.query<{ id: string; final: boolean }>(
    `select t.id, ($2 or exists (select 1 from public.agent_turns n where n.conversation_id = t.conversation_id and n.seq > t.seq and n.started_at is not null)) as final
       from public.agent_turns t where t.conversation_id = $1 and t.status in ('done', 'stopped', 'failed') and not t.credits_final and t.started_at is not null`,
    [conversationId, all]);
  for (const t of rows) {
    const c = await turnCredits(sql, t.id);
    await sql.query(`update public.agent_turns set credits = $2, credits_estimated = $3, credits_final = $4 where id = $1`, [t.id, c.credits, c.estimated, t.final]);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The relay's side (§5): the inbox and the stream. `a` is the agent's own context (agentAuth: the sandbox's key, the
// job's secret, a running job, an editor who asked); the job must be a conversation.
// ---------------------------------------------------------------------------------------------------------------

export interface ConvAgent { jobId: string; sessionId: string; packageId: string; invokerId: string }

async function convForJob(sql: SqlClient, a: ConvAgent): Promise<ConvRow | null> {
  const { rows } = await sql.query<ConvRow>(
    `select ${CONV_COLS} from public.agent_jobs j
       join public.agent_conversations c on c.id = j.conversation_id and c.job_id = j.id and c.package_id = j.package_id
       join public.agent_sessions s on s.id = c.session_id
      where j.id = $1 and j.kind = 'conversation' and j.session_id = $2 and j.package_id = $3`, [a.jobId, a.sessionId, a.packageId]);
  return rows[0] ?? null;
}

export type InboxItem =
  | { id: number; type: "message"; turnId: string; text: string; model: string }
  | { id: number; type: "stop"; turnId: string }
  | { id: number; type: "set_model"; model: string }
  | { id: number; type: "revert"; paths: string[] | null }
  | ({ id: number; type: "kept" } & KeptItem)
  | { id: number; type: "end" };

/**
 * Hand out the next queued turn, if none is working (one message in flight): in ONE statement the turn starts, the
 * person's notes since (left a file out, discarded, kept) go before its message and are forgotten, the relay's inbox
 * gets the message and the panel its `turn-start` (§19.3 #6: each round trip is ≈ 70 ms on testing). Returns whether
 * a turn was handed out.
 */
async function promoteTurn(sql: SqlClient, conv: ConvRow): Promise<boolean> {
  if (conv.state === "ended" || conv.session_state.startsWith("paused")) return false;
  let turn: { id: string } | undefined;
  try {
    turn = (await sql.query<{ id: string }>(
      `with next as (select t.id from public.agent_turns t where t.conversation_id = $1 and t.status = 'queued'
                      and not exists (select 1 from public.agent_turns w where w.conversation_id = $1 and w.status = 'working')
                      order by t.seq limit 1 for update skip locked),
            turn as (update public.agent_turns t set status = 'working', started_at = now() from next where t.id = next.id
                      returning t.id, t.message, t.model, t.seq),
            old as (select c.pending_note from public.agent_conversations c where c.id = $1 and exists (select 1 from turn) for update),
            conv as (update public.agent_conversations c set pending_note = null, state = 'working' from old where c.id = $1 returning old.pending_note as note),
            msg as (insert into public.agent_conversation_inbox (conversation_id, kind, turn_id, payload)
                    select $1, 'message', turn.id, jsonb_build_object(
                             'text', case when conv.note is not null then '(' || conv.note || E')\n\n' || turn.message else turn.message end,
                             'model', case when turn.model = 'strong' then $5 else $4 end)
                      from turn left join conv on true returning id),
            ev as (insert into public.agent_session_events (session_id, job_id, conversation_id, turn_id, kind, payload)
                   select $2, $3, $1, turn.id, 'turn-start', jsonb_build_object('seq', turn.seq) from turn returning seq)
       select turn.id from turn, msg, ev`,
      [conv.id, conv.session_id, conv.job_id, modelFor("default"), modelFor("strong")])).rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return false; // another poll handed it out
    throw e;
  }
  return Boolean(turn);
}

/** One look at the inbox: the conversation (as convForJob), whether a queued turn may start, the items after the cursor. */
type InboxLook = ConvRow & { promotable: boolean; items: Array<{ id: number | string; kind: InboxItem["type"]; turn_id: string | null; payload: Record<string, unknown> }> | null };

/**
 * `GET /api/agent/inbox?after=<cursor>&wait=<s>[&applied=<ids>]` (§5): what the relay must do next, after its cursor,
 * in order; waits up to `wait` seconds (25 at most) for something new. Every poll re-checks the job (the caller did,
 * through agentAuth) and marks the relay alive; the first poll of a warming conversation makes it ready. A Keep that
 * landed is noticed (a `kept` item) at the start of every poll and before a message is handed out, so the relay always
 * reads it before the next message (§20); `applied`: the `kept` items the relay's working copy took.
 * Each look is one query; a quiet poll costs one query every `pollMs` (§19.3 #6).
 */
export async function inboxPoll(sql: SqlClient, a: ConvAgent, after: number, opts: { waitMs?: number; pollMs?: number; aborted?: () => boolean; applied?: readonly number[] } = {}): Promise<{ status: number; body: Record<string, unknown>; retryAfter?: number }> {
  if (!Number.isSafeInteger(after) || after < 0) return { status: 400, body: { error: "after: the last item's id (0 to start)" } };
  const waitMs = Math.min(Math.max(opts.waitMs ?? 0, 0), CONVERSATION_LIMITS.inboxWaitSeconds * 1000);
  const until = Date.now() + waitMs;
  // At most one open long poll per conversation (phase 4 attack round M1): each holds a server handler and looks at
  // the database every `pollMs`, so a relay (or anything holding its job's headers) opening many at once could tie up
  // the web server. A long poll claims the conversation's poll slot (its token, until its deadline plus a margin, for a
  // server that died mid-poll) and frees it when it answers; a second one is answered at once with 429 and Retry-After
  // (never 409, which the relay reads as "not a running conversation"). A look without waiting (`wait=0`) holds nothing.
  if (waitMs > 0) {
    const token = randomBytes(9).toString("base64url");
    const claimed = (await sql.query<{ id: string }>(
      `insert into public.agent_conversation_meters as m (conversation_id, poll_token, poll_until)
       select c.id, $4, now() + make_interval(secs => $5) from public.agent_jobs j
         join public.agent_conversations c on c.id = j.conversation_id and c.job_id = j.id and c.package_id = j.package_id
        where j.id = $1 and j.kind = 'conversation' and j.session_id = $2 and j.package_id = $3
       on conflict (conversation_id) do update set poll_token = excluded.poll_token, poll_until = excluded.poll_until
        where m.poll_token is null or m.poll_until is null or m.poll_until < now()
       returning m.conversation_id as id`, [a.jobId, a.sessionId, a.packageId, token, Math.ceil(waitMs / 1000) + 15])).rows[0];
    if (!claimed) {
      const isConv = (await sql.query<{ id: string }>(`select conversation_id as id from public.agent_jobs where id = $1 and kind = 'conversation' and session_id = $2 and package_id = $3`, [a.jobId, a.sessionId, a.packageId])).rows[0];
      if (!isConv) return { status: 409, body: { error: "this job isn't a conversation" } };
      return { status: 429, body: { error: "another long poll of this inbox is open", retryAfter: 1 }, retryAfter: 1 };
    }
    try {
      return await inboxLooks(sql, a, after, until, opts);
    } finally {
      await sql.query(`update public.agent_conversation_meters set poll_token = null, poll_until = null where conversation_id = $1 and poll_token = $2`, [claimed.id, token]).catch(() => {});
    }
  }
  return inboxLooks(sql, a, after, until, opts);
}

/** The looks of one inbox poll (inboxPoll's body, after its claim). */
async function inboxLooks(sql: SqlClient, a: ConvAgent, after: number, until: number, opts: { pollMs?: number; aborted?: () => boolean; applied?: readonly number[] }): Promise<{ status: number; body: Record<string, unknown> }> {
  // The relay is marked alive once per poll, not on every 250 ms look inside it: each write is an UPDATE of the
  // conversation's row, which Realtime sends to the panel as a signal to read again (found live on testing: one
  // read of the panel's events every ~0.8 s while the conversation sat idle).
  let first = true;
  let settling: Promise<void> | null = null;
  for (;;) {
    const conv = (await sql.query<InboxLook>(
      `select ${CONV_COLS},
              exists (select 1 from public.agent_turns t where t.conversation_id = c.id and t.status = 'queued')
                and not exists (select 1 from public.agent_turns w where w.conversation_id = c.id and w.status = 'working') as promotable,
              (select jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'turn_id', x.turn_id, 'payload', x.payload) order by x.id)
                 from (select id, kind, turn_id, payload from public.agent_conversation_inbox where conversation_id = c.id and id > $4 order by id limit 20) x) as items
         from public.agent_jobs j
         join public.agent_conversations c on c.id = j.conversation_id and c.job_id = j.id and c.package_id = j.package_id
         join public.agent_sessions s on s.id = c.session_id
        where j.id = $1 and j.kind = 'conversation' and j.session_id = $2 and j.package_id = $3`, [a.jobId, a.sessionId, a.packageId, after])).rows[0];
    if (!conv) { await settling; return { status: 409, body: { error: "this job isn't a conversation" } }; }
    if (first) {
      first = false;
      // Independent writes, side by side (a pool runs them at once).
      const [, , added] = await Promise.all([
        sql.query(
          `update public.agent_conversations set relay_seen_at = now(),
                  ready_at = case when state = 'warming' then now() else ready_at end,
                  state = case when state = 'warming' then 'ready' else state end
            where id = $1 and state <> 'ended'`, [conv.id]),
        opts.applied?.length ? keptApplied(sql, conv.id, opts.applied) : null,
        conv.state === "ended" ? 0 : noteKept(sql, conv.id),
      ]);
      if (added) continue; // read again: the new items come in order
    }
    if (conv.state === "ended") { await settling; return { status: 200, body: { cursor: after, end: true, items: [{ id: after, type: "end" }] } }; }
    if (conv.promotable && !conv.session_state.startsWith("paused")) {
      // A Keep that landed goes before the message (its files are the course's now, §20).
      await noteKept(sql, conv.id);
      if (await promoteTurn(sql, conv)) {
        // The turns before it are final now (credits): beside the next look, not before it.
        settling = settleTurnCredits(sql, conv.id);
        continue;
      }
    }
    const rows = conv.items ?? [];
    if (rows.length || Date.now() >= until || opts.aborted?.()) {
      const items: InboxItem[] = rows.map((r) => {
        const id = Number(r.id);
        switch (r.kind) {
          case "message": return { id, type: "message", turnId: r.turn_id!, text: String(r.payload["text"] ?? ""), model: String(r.payload["model"] ?? ASSISTANT_MODEL) };
          case "stop": return { id, type: "stop", turnId: r.turn_id! };
          case "set_model": return { id, type: "set_model", model: String(r.payload["model"] ?? ASSISTANT_MODEL) };
          case "revert": return { id, type: "revert", paths: Array.isArray(r.payload["paths"]) ? (r.payload["paths"] as string[]) : null };
          case "kept": {
            const k = r.payload as unknown as KeptItem;
            return { id, type: "kept", changesetId: k.changesetId, key: k.key, part: k.part, status: k.status, commit: k.commit, files: k.files };
          }
          default: return { id, type: "end" };
        }
      });
      await settling;
      return { status: 200, body: { cursor: items.length ? items[items.length - 1]!.id : after, items } };
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 250));
  }
}

/**
 * The commands a step may name (§5, §17.3 #2): the relay reports which of these a Bash step runs, never the command
 * itself. One list for the relay and the server (agent-relay.ts splices it into the script).
 */
export const KNOWN_COMMANDS = Object.freeze([
  "alembic read", "alembic handin", "alembic push", "alembic figure", "alembic sync", "alembic pull", "alembic changes",
  "alembic status", "alembic fetch", "alembic event", "alembic progress", "node assistant/",
] as const);

/**
 * Any other command by its kind (second blind check 2026-12-08, §22.5: a continued conversation's steps all read
 * "Working…", because the assistant looked through the course with `cat`, `ls` and `grep`). The relay reports only the
 * kind (one of these names), never the command; the server turns it into words. One list for both (spliced into the
 * relay like KNOWN_COMMANDS). Matched on the first command of the first line, past `cd <folder> &&` and VAR=value.
 */
export const COMMAND_KINDS = Object.freeze({
  look: ["cat", "head", "tail", "less", "more", "ls", "find", "grep", "egrep", "fgrep", "rg", "wc", "tree", "stat", "file", "diff", "cmp", "du", "pwd", "sort", "uniq", "jq", "awk", "sed", "git", "echo", "printf", "test", "realpath", "basename", "dirname"],
  arrange: ["mkdir", "cp", "mv", "touch", "ln", "rm", "rmdir"],
  check: ["node", "python", "python3", "npx", "npm", "pnpm", "uv", "bash", "sh"],
} as const);
export type CommandKind = keyof typeof COMMAND_KINDS;
export const COMMAND_KIND_VERBS: Record<CommandKind, string> = {
  look: "Looking through the course",
  arrange: "Arranging files",
  check: "Running a check",
};
/** A step whose tool or command has no words of its own (§5: never the tool's own name). */
export const DEFAULT_STEP_VERB = "Working on it";

/** The kind of a command line (null: none of COMMAND_KINDS); as the relay's own copy. */
export function commandKind(raw: string): CommandKind | null {
  const line = raw.split("\n").find((l) => l.trim()) ?? "";
  for (const part of line.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    if (!words.length || words[0] === "cd") continue;
    const head = words[0]!.replace(/^.*\//, "");
    for (const [k, heads] of Object.entries(COMMAND_KINDS)) if ((heads as readonly string[]).includes(head)) return k as CommandKind;
    return null;
  }
  return null;
}

/** The fixed verbs of the `alembic` commands (§5; §19.3 #8: every common command has its words). */
const ALEMBIC_VERBS: Record<string, string> = {
  read: "Reading",
  handin: "Setting changes aside for you to keep",
  push: "Setting changes aside for you to keep",
  figure: "Setting a picture aside for you to keep",
  sync: "Bringing its copy up to date",
  pull: "Bringing its copy up to date",
  changes: "Looking at what changed in the course",
  status: "Checking on a change",
  fetch: "Reading a web page",
  event: "Noting what it is doing",
  progress: "Noting what it is doing",
};

/**
 * Which known command a command line runs (null: none, or something else): the first command of its first line,
 * past `cd <folder> &&` and `VAR=value` prefixes (the harness often writes `cd ~/course && alembic push .`). Nothing
 * else of the line is kept.
 */
export function knownCommand(raw: string): (typeof KNOWN_COMMANDS)[number] | null {
  const line = raw.split("\n").find((l) => l.trim()) ?? "";
  for (const part of line.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    if (!words.length) continue;
    if (words[0] === "cd") continue;
    const head = words[0]!.replace(/^.*\//, "");
    if (head === "alembic" && words[1]) {
      const k = `alembic ${words[1]}`;
      return (KNOWN_COMMANDS as readonly string[]).includes(k) ? (k as (typeof KNOWN_COMMANDS)[number]) : null;
    }
    if (head === "node" && words[1] && /^(\.\/)?assistant\//.test(words[1])) return "node assistant/";
    return null;
  }
  return null;
}

/** The step line's verb (§5): a fixed map; Bash commands, arguments and keys never reach the person. */
export function stepLine(tool: unknown, input: unknown): { verb: string; path?: string } {
  const t = typeof tool === "string" ? tool : "";
  const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const pathOf = (): string | undefined => {
    const raw = typeof o["file_path"] === "string" ? o["file_path"] : typeof o["path"] === "string" ? o["path"] : null;
    if (!raw) return undefined;
    // The working copy is ~/…/course/: only the course-relative part is ever shown (never the sandbox's layout).
    const at = raw.indexOf("/course/");
    const rel = at >= 0 ? raw.slice(at + "/course/".length) : raw.startsWith("/") ? null : raw;
    if (!rel) return undefined;
    try { return normalizePath(rel); } catch { return undefined; }
  };
  const withPath = (verb: string) => { const p = pathOf(); return p ? { verb, path: p } : { verb }; };
  switch (t) {
    case "Read": return withPath("Reading");
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": return withPath("Editing");
    case "Glob": case "Grep": case "LS": return { verb: "Looking through the course" };
    case "TodoWrite": return { verb: "Planning" };
    case "Bash": {
      const cmd = knownCommand(typeof o["command"] === "string" ? o["command"] : "");
      if (cmd === "node assistant/") return { verb: "Running the course type's check" };
      const sub = cmd?.startsWith("alembic ") ? cmd.slice("alembic ".length) : null;
      if (sub && ALEMBIC_VERBS[sub]) return { verb: ALEMBIC_VERBS[sub]! };
      if (cmd) return { verb: DEFAULT_STEP_VERB };
      // Any other command: its kind as the relay reported it (never the command itself), else read here from a line.
      const kind = typeof o["kind"] === "string" && Object.hasOwn(COMMAND_KIND_VERBS, o["kind"]) ? (o["kind"] as CommandKind)
        : typeof o["command"] === "string" ? commandKind(o["command"]) : null;
      return { verb: kind ? COMMAND_KIND_VERBS[kind] : DEFAULT_STEP_VERB };
    }
    case "WebFetch": case "WebSearch": return { verb: "Looking it up" };
    case "Task": case "Agent": return { verb: "Working on a part of it" };
    default: return { verb: DEFAULT_STEP_VERB };
  }
}

/** The kinds a relay may post (web's own: turn-start, cost). */
export const RELAY_EVENT_KINDS = ["text", "step", "step-done", "file", "question", "progress", "done", "stopped", "error"] as const;
type RelayKind = (typeof RELAY_EVENT_KINDS)[number];
const oneLine = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");

/** One event as stored: only the fields the panel shows, bounded (never a raw tool input). */
function storedPayload(kind: RelayKind, p: Record<string, unknown>): Record<string, unknown> | null {
  switch (kind) {
    case "text": return typeof p["text"] === "string" && p["text"].length <= 32_000 ? { text: p["text"] } : null;
    case "step": return { ...stepLine(p["tool"], p["input"]), ...(typeof p["id"] === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(p["id"]) ? { id: p["id"] } : {}) };
    case "step-done": return { ...(typeof p["id"] === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(p["id"]) ? { id: p["id"] } : {}), ok: p["ok"] !== false, ...(p["ok"] === false && p["error"] ? { error: oneLine(p["error"], 300) } : {}) };
    case "file": {
      let path: string;
      try { path = normalizePath(String(p["path"] ?? "")); } catch { return null; }
      const n = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
      return { path, added: n(p["added"]), removed: n(p["removed"]) };
    }
    case "question": return Array.isArray(p["questions"]) ? { questions: p["questions"] } : null;
    case "progress": return { text: oneLine(p["text"], 500) };
    default: return {};
  }
}

/** What an ended turn's line says (plain words; the relay's own reason is never shown). */
const END_WORDS = {
  done: "",
  stopped: "Stopped.",
  error: "The assistant stopped before it finished this reply. You can ask again.",
  budget: "Reached this conversation's budget.",
};

/**
 * An AI call that failed for good (blind check 2026-12-08, §22: the upstream unreachable, 5xx, 429, overloaded): one
 * plain line, never the harness's own words (they name the gateway's host and status codes). "Nothing was charged"
 * only when nothing was.
 */
export const unreachableWords = (charged: boolean) =>
  charged
    ? "The assistant couldn't reach the AI service just now. Try again in a minute."
    : "The assistant couldn't reach the AI service just now. Nothing was charged for this reply. Try again in a minute.";

/**
 * The harness's own text for a failed AI call ("API Error: 500 status code (no body) … check your inference gateway
 * (alembic-test.orz.how)"), as an older relay passes it on: never stored or shown; its turn's error end reads as
 * `unreachableWords` instead.
 */
export const HARNESS_API_ERROR = /^\s*(API Error\b|Request timed out\b|Connection error\b|Unable to connect to API\b)|check your inference gateway/i;
/**
 * What a harness API error text says (null: not one): `refused` for a call the gateway refused on purpose (a 4xx other
 * than 408/429: the budget, a field it doesn't take), whose turn keeps the plain error line (or the budget's);
 * `unreachable` for everything else (5xx, 429, 529 overloaded, a timeout, no connection).
 */
export function harnessApiError(text: string): "unreachable" | "refused" | null {
  if (!HARNESS_API_ERROR.test(text)) return null;
  const m = /API Error:?\s*(\d{3})\b/i.exec(text);
  const code = m ? Number(m[1]) : 0;
  return code >= 400 && code < 500 && code !== 408 && code !== 429 ? "refused" : "unreachable";
}

export type StreamDelta = { turnId: string; kind: "text" | "thinking"; text: string };

/**
 * `POST /api/agent/stream` (§5): a batch of the relay's events. Durable ones are stored (starter-only, §7.1); text
 * deltas are returned for the server to broadcast and never stored. A `done`/`stopped`/`error` ends its turn
 * (idempotent): its credits, the conversation ready again.
 * Round trips (§19.3 #6): one read (the conversation, its turns and the minute's count), then `onDeltas` (the
 * Broadcast, before any write: the text reaches the panel without waiting for the rows), one insert for every event of
 * the batch, and the turn's end when there is one.
 */
export async function streamBatch(sql: SqlClient, a: ConvAgent, raw: unknown, onDeltas?: (conversationId: string, deltas: StreamDelta[]) => void): Promise<{ status: number; body: Record<string, unknown>; deltas: StreamDelta[]; conversationId?: string; retryAfter?: number }> {
  const bad = (reason: string) => ({ status: 400, body: { error: reason }, deltas: [] });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("a batch is { events, deltas }");
  const b = raw as { events?: unknown; deltas?: unknown };
  const events = b.events === undefined ? [] : b.events;
  const deltas = b.deltas === undefined ? [] : b.deltas;
  if (!Array.isArray(events) || events.length > CONVERSATION_LIMITS.eventsPerBatch) return bad(`events: at most ${CONVERSATION_LIMITS.eventsPerBatch}`);
  if (!Array.isArray(deltas) || deltas.length > CONVERSATION_LIMITS.deltasPerBatch) return bad(`deltas: at most ${CONVERSATION_LIMITS.deltasPerBatch}`);
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > CONVERSATION_LIMITS.batchBytes) return bad("a batch is at most 512 KiB");
  // What this batch would send and store (before its checks: a refused or invalid batch counts too, so hammering with
  // bad batches is bounded as well).
  const deltaBytes = deltas.reduce((n: number, d) => n + (d && typeof d === "object" && typeof (d as { text?: unknown }).text === "string" ? Buffer.byteLength((d as { text: string }).text, "utf8") : 0), 0);
  const L = CONVERSATION_LIMITS;
  // One read, as before, with the conversation's meter counted in the same statement (phase 4 attack round M1): this
  // POST, the Broadcast's bytes, the minute's and the turn's stored bytes so far.
  const conv = (await sql.query<ConvRow & { turns: Record<string, string> | null; minute: number; posts: number | null; stored_bytes: string | null; delta_bytes: string | null; meter_turn: string | null; turn_bytes: string | null; minute_left: number | null }>(
    `with m as (
       insert into public.agent_conversation_meters as m (conversation_id, posts_at, posts, minute_at, delta_bytes)
       select c.id, now(), 1, now(), $4 from public.agent_jobs j join public.agent_conversations c on c.id = j.conversation_id and c.job_id = j.id and c.package_id = j.package_id
        where j.id = $1 and j.kind = 'conversation' and j.session_id = $2 and j.package_id = $3
       on conflict (conversation_id) do update set
         posts = case when m.posts_at > now() - make_interval(secs => $5) then m.posts + 1 else 1 end,
         posts_at = case when m.posts_at > now() - make_interval(secs => $5) then m.posts_at else now() end,
         stored_bytes = case when m.minute_at > now() - interval '1 minute' then m.stored_bytes else 0 end,
         delta_bytes = case when m.minute_at > now() - interval '1 minute' then m.delta_bytes else 0 end + $4,
         minute_at = case when m.minute_at > now() - interval '1 minute' then m.minute_at else now() end
       returning m.posts, m.stored_bytes, m.delta_bytes, m.turn_id, m.turn_bytes, m.minute_at)
     select ${CONV_COLS},
            (select jsonb_object_agg(t.id, t.status) from public.agent_turns t where t.conversation_id = c.id) as turns,
            (select count(*)::int from public.agent_session_events e where e.conversation_id = c.id and e.at > now() - interval '1 minute') as minute,
            m.posts, m.stored_bytes::text as stored_bytes, m.delta_bytes::text as delta_bytes, m.turn_id as meter_turn, m.turn_bytes::text as turn_bytes,
            greatest(1, ceil(extract(epoch from m.minute_at + interval '1 minute' - now())))::int as minute_left
       from public.agent_jobs j
       join public.agent_conversations c on c.id = j.conversation_id and c.job_id = j.id and c.package_id = j.package_id
       join public.agent_sessions s on s.id = c.session_id
       left join m on true
      where j.id = $1 and j.kind = 'conversation' and j.session_id = $2 and j.package_id = $3`, [a.jobId, a.sessionId, a.packageId, deltaBytes, L.postsWindowSeconds])).rows[0];
  if (!conv) return { status: 409, body: { error: "this job isn't a conversation" }, deltas: [] };
  if (conv.state === "ended") return { status: 409, body: { error: "the conversation has ended" }, deltas: [] };
  const slow = (error: string, retryAfter: number) => ({ status: 429, body: { error, retryAfter }, deltas: [] as StreamDelta[], retryAfter });
  if ((conv.posts ?? 0) > L.postsPerWindow) return slow(`at most ${L.postsPerWindow} stream posts in ${L.postsWindowSeconds} seconds`, 1);
  if (Number(conv.delta_bytes ?? 0) > L.deltaBytesPerMinute) return slow("at most 2 MiB of streamed text a minute", conv.minute_left ?? 60);
  const turns = new Map(Object.entries(conv.turns ?? {}));
  const outDeltas: StreamDelta[] = [];
  for (const d of deltas as Array<Record<string, unknown>>) {
    if (!d || typeof d !== "object" || typeof d["turnId"] !== "string" || turns.get(d["turnId"]) !== "working") continue;
    const kind = d["kind"] === "thinking" ? "thinking" : "text";
    // "Thinking…" only: its summarised text is never shown (§5).
    outDeltas.push({ turnId: d["turnId"], kind, text: kind === "thinking" ? "" : typeof d["text"] === "string" ? d["text"].slice(0, 8000) : "" });
  }
  // A batch over the minute's events is refused whole and posted again later (its deltas with it: not sent now, so
  // they are never shown twice).
  if ((conv.minute ?? 0) + events.length > CONVERSATION_LIMITS.eventsPerMinute) return slow(`at most ${CONVERSATION_LIMITS.eventsPerMinute} events a minute`, 5);
  const rows: Array<{ turn_id: string; kind: string; payload: Record<string, unknown> }> = [];
  const ended: Array<{ turnId: string; kind: "done" | "stopped" | "error"; unreachable: boolean }> = [];
  // Turns whose AI call failed for good, by the harness's own words in this batch (an older relay passes them on).
  const apiFailed = new Set<string>();
  for (const e of events as Array<Record<string, unknown>>) {
    if (!e || typeof e !== "object") return bad("an event is { kind, turnId, payload }");
    const kind = e["kind"];
    if (typeof kind !== "string" || !(RELAY_EVENT_KINDS as readonly string[]).includes(kind)) return bad(`kind: one of ${RELAY_EVENT_KINDS.join(", ")}`);
    const turnId = e["turnId"];
    if (typeof turnId !== "string" || !turns.has(turnId)) return bad("turnId: a turn of this conversation");
    const payload = e["payload"] ?? {};
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return bad("payload: an object");
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > 64 * 1024) return bad("payload: at most 64 KiB");
    if (kind === "done" || kind === "stopped" || kind === "error") { ended.push({ turnId, kind, unreachable: kind === "error" && (payload as Record<string, unknown>)["reason"] === "unreachable" }); continue; }
    // Only the turn being answered gets lines (a late batch for an ended turn is dropped, not refused).
    if (turns.get(turnId) !== "working") continue;
    const p = storedPayload(kind as RelayKind, payload as Record<string, unknown>);
    if (!p) return bad(`${kind}: not a valid payload`);
    if (kind === "text") {
      const api = harnessApiError(String(p["text"]));
      if (api) { if (api === "unreachable") apiFailed.add(turnId); continue; }
    }
    rows.push({ turn_id: turnId, kind, payload: p });
  }
  // The stored bytes (phase 4 attack round M1): a minute's over 1 MiB waits (429, its Retry-After the minute's end);
  // a turn's over 8 MiB stores no more of that reply's lines (waiting can't help it), its end line still is.
  const bytes = rows.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r.payload), "utf8"), 0);
  const turnNow = rows[0]?.turn_id ?? null;
  const turnSoFar = turnNow && conv.meter_turn === turnNow ? Number(conv.turn_bytes ?? 0) : 0;
  let dropped = 0;
  if (bytes && turnSoFar + bytes > L.storedBytesPerTurn) { dropped = rows.length; rows.length = 0; }
  else if (bytes && Number(conv.stored_bytes ?? 0) + bytes > L.storedBytesPerMinute) return slow("at most 1 MiB of stored lines a minute", conv.minute_left ?? 60);
  // Deltas are never stored, so they don't wait for the rows: the text reaches the panel as soon as it arrives.
  if (outDeltas.length && onDeltas) onDeltas(conv.id, outDeltas);
  // One insert for the whole batch, in the batch's order (the events' seq follows it), its bytes on the meter.
  if (rows.length) {
    await sql.query(
      `with ins as (
         insert into public.agent_session_events (session_id, job_id, conversation_id, turn_id, kind, payload)
         select $1, $2, $3, x.e ->> 'turn_id', x.e ->> 'kind', x.e -> 'payload' from jsonb_array_elements($4::text::jsonb) with ordinality as x(e, n) order by x.n
         returning 1)
       update public.agent_conversation_meters set stored_bytes = stored_bytes + $5,
              turn_bytes = case when turn_id = $6 then turn_bytes + $5 else $5 end, turn_id = $6
        where conversation_id = $3 and exists (select 1 from ins)`,
      [conv.session_id, conv.job_id, conv.id, JSON.stringify(rows), bytes, turnNow]);
  }
  for (const x of ended) {
    const unreachable = x.kind === "error" && (x.unreachable || apiFailed.has(x.turnId));
    await endTurn(sql, conv, x.turnId, x.kind === "done" ? "done" : x.kind === "stopped" ? "stopped" : "failed", unreachable ? "unreachable" : undefined);
  }
  return { status: 201, body: { stored: rows.length, ended: ended.length, ...(dropped ? { dropped, reason: "this reply's lines are past what is stored for one reply" } : {}) }, deltas: outDeltas, conversationId: conv.id };
}

/**
 * End a turn (idempotent: only a working one). Its credits so far (final later, §8), the cost line and the end line;
 * the conversation ready again (or still ended). A failed turn whose hold is nearly spent reads as the budget reached.
 */
export async function endTurn(sql: SqlClient, conv: Pick<ConvRow, "id" | "session_id" | "job_id" | "ai_job_id">, turnId: string, status: "done" | "stopped" | "failed", reason?: "limit" | "ended" | "unreachable"): Promise<boolean> {
  let endReason: "done" | "stopped" | "budget" | "limit" | "error" | "ended" | "unreachable" = reason ?? (status === "done" ? "done" : status === "stopped" ? "stopped" : "error");
  if (status === "failed" && (!reason || reason === "unreachable") && conv.ai_job_id) {
    const left = (await sql.query<{ left: string | null }>(
      `select (h.drawn - h.captured - coalesce((select sum(u.credits) from public.gateway_usage u where u.job_id = h.job_id and not u.captured), 0))::text as left
         from public.holds h where h.job_id = $1::uuid and h.status = 'open'`, [conv.ai_job_id])).rows[0]?.left;
    // The gateway refuses a call whose worst case exceeds what is left; under ~2 credits no ordinary call fits.
    if (left !== undefined && left !== null && Number(left) < 2) endReason = "budget";
  }
  const { rows } = await sql.query<{ id: string }>(
    `update public.agent_turns set status = $2, end_reason = $3, ended_at = now() where id = $1 and conversation_id = $4 and status = 'working' returning id`,
    // "unreachable" is the end line's word; the turn's row says error (its column's closed list).
    [turnId, status, endReason === "unreachable" ? "error" : endReason, conv.id]);
  if (!rows.length) return false;
  // Independent of each other: side by side (§19.3 #6).
  const [, c, total, ceiling] = await Promise.all([
    sql.query(`update public.agent_conversations set state = case when state in ('working', 'ready') then 'ready' else state end, last_turn_at = now() where id = $1 and state <> 'ended'`, [conv.id]),
    turnCredits(sql, turnId),
    conversationCredits(sql, conv.id),
    endReason === "budget" ? jobCeiling(sql) : Promise.resolve(0),
  ]);
  // One click up to the ceiling; at the ceiling there is nothing to raise (a new conversation starts afresh).
  const raiseTo = endReason === "budget" ? Math.min(total.budget + CONVERSATION_LIMITS.raiseStep, ceiling) : 0;
  const kind = status === "done" ? "done" : status === "stopped" ? "stopped" : "error";
  const words = endReason === "budget" ? END_WORDS.budget : endReason === "limit" ? "This reply ran past its time limit."
    : endReason === "unreachable" ? unreachableWords(c.credits > 0) : END_WORDS[kind === "error" ? "error" : kind];
  await Promise.all([
    sql.query(`update public.agent_turns set credits = $2, credits_estimated = $3 where id = $1`, [turnId, c.credits, c.estimated]),
    // The end line, then the cost line (in this order: one statement).
    sql.query(`insert into public.agent_session_events (session_id, job_id, conversation_id, turn_id, kind, payload)
               values ($1, $2, $3, $4, $5, $6::text::jsonb), ($1, $2, $3, $4, 'cost', $7::text::jsonb)`,
      [conv.session_id, conv.job_id, conv.id, turnId, kind,
        JSON.stringify({ reason: endReason, ...(words ? { text: words } : {}), ...(endReason === "budget" && raiseTo > total.budget ? { raiseTo } : {}) }),
        JSON.stringify({ credits: c.credits, about: true, conversation: total.credits, budget: total.budget })]),
  ]);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// The orchestrator's view (§2.1): which running conversations are due to end, and why.
// ---------------------------------------------------------------------------------------------------------------

/** Is anyone waiting for this box (a job or conversation queued that could run here)? */
export async function someoneWaiting(sql: SqlClient, sandboxRef: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where j.status = 'starting' and (s.sandbox_ref is null or s.sandbox_ref = $1 or not exists (select 1 from public.agent_sandboxes ob where ob.ref = s.sandbox_ref and ob.retired_at is null)) and s.state not like 'paused%'`, [sandboxRef]);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * A conversation's clocks under the operator's longest single job (owner 2026-12-01, `max_job_minutes()`): its own
 * warm limits and one turn's limit, each at most that many minutes. No cap: its own (§2.1).
 */
export function conversationLimitsUnder(capMinutes?: number | null): Record<keyof typeof CONVERSATION_LIMITS, number> {
  if (capMinutes === undefined || capMinutes === null || !Number.isFinite(capMinutes) || capMinutes <= 0) return CONVERSATION_LIMITS;
  const cap = Math.floor(capMinutes);
  return {
    ...CONVERSATION_LIMITS,
    warmMinutes: Math.min(CONVERSATION_LIMITS.warmMinutes, cap),
    warmWaitingMinutes: Math.min(CONVERSATION_LIMITS.warmWaitingMinutes, cap),
    turnMinutes: Math.min(CONVERSATION_LIMITS.turnMinutes, cap),
  };
}

/**
 * Why a running conversation should end now, or null (§2.1): the idle window (10 minutes after the last turn and the
 * panel's last sign of life; 2 when someone waits; 2 for a warmed conversation nobody wrote in), the warm limit
 * (2 hours; 60 minutes when someone waits; a turn in progress finishes first), a hand-out. Role loss and the person's
 * End are the job's own rules (checkRunning).
 */
export async function conversationDue(sql: SqlClient, jobId: string, waiting: boolean, capMinutes?: number): Promise<{ conversationId: string; reason: EndReason } | null> {
  const L = conversationLimitsUnder(capMinutes);
  const { rows } = await sql.query<{ id: string; minutes: number; idle: number | null; turns: number; working: number; queued: number; session_state: string; state: string; archived: boolean | null }>(
    `select c.id, extract(epoch from now() - j.started_at) / 60 as minutes,
            (select p.archived_at is not null from public.packages p where p.id = j.package_id) as archived,
            extract(epoch from now() - greatest(coalesce(c.last_turn_at, c.ready_at, j.started_at), case when $2 then null else c.panel_seen_at end)) / 60 as idle,
            (select count(*)::int from public.agent_turns t where t.conversation_id = c.id and t.started_at is not null) as turns,
            (select count(*)::int from public.agent_turns t where t.conversation_id = c.id and t.status = 'working') as working,
            (select count(*)::int from public.agent_turns t where t.conversation_id = c.id and t.status = 'queued') as queued,
            s.state as session_state, c.state
       from public.agent_jobs j join public.agent_conversations c on c.id = j.conversation_id join public.agent_sessions s on s.id = j.session_id
      where j.id = $1 and j.kind = 'conversation'`, [jobId, waiting]);
  const c = rows[0];
  if (!c) return null;
  if (c.state === "ended") return { conversationId: c.id, reason: "person" };
  if (c.session_state === "paused:handout") return { conversationId: c.id, reason: "handout" };
  // The course was archived (read-only, §20.2): nothing more can be kept, so the conversation ends at once (its turn
  // too) and its hold comes back (blind check 2026-12-08, §22). Said as "can no longer edit this course" (`role`).
  if (c.archived === true) return { conversationId: c.id, reason: "role" };
  if (c.working > 0 || c.queued > 0) {
    // A turn in progress finishes first; past the limit by a whole turn's time, it ends anyway.
    if (Number(c.minutes) > (waiting ? L.warmWaitingMinutes : L.warmMinutes) + L.turnMinutes) return { conversationId: c.id, reason: "limit" };
    return null;
  }
  if (Number(c.minutes) > (waiting ? L.warmWaitingMinutes : L.warmMinutes)) return { conversationId: c.id, reason: "limit" };
  // Only a ready conversation idles (warming hasn't finished: the start's own limits apply).
  if (c.state !== "ready" && c.state !== "working") return null;
  const window = waiting ? L.idleWaitingMinutes : c.turns === 0 ? L.unusedMinutes : L.idleMinutes;
  if (c.idle !== null && Number(c.idle) > window) return { conversationId: c.id, reason: "idle" };
  return null;
}

/**
 * Turns that outlived their limits (§7): a turn working past 30 minutes is told to stop; a Stop the relay didn't
 * answer within a minute (a dead relay) ends the turn as stopped. Returns how many were ended.
 */
export async function overdueTurns(sql: SqlClient, jobId: string, capMinutes?: number): Promise<number> {
  const L = conversationLimitsUnder(capMinutes);
  const conv = (await sql.query<ConvRow>(
    `select ${CONV_COLS} from public.agent_jobs j join public.agent_conversations c on c.id = j.conversation_id join public.agent_sessions s on s.id = c.session_id where j.id = $1`, [jobId])).rows[0];
  if (!conv) return 0;
  await sql.query(
    `insert into public.agent_conversation_inbox (conversation_id, kind, turn_id, payload)
     select t.conversation_id, 'stop', t.id, '{"why":"limit"}'::jsonb from public.agent_turns t
      where t.conversation_id = $1 and t.status = 'working' and t.started_at < now() - make_interval(mins => $2)
        and not exists (select 1 from public.agent_conversation_inbox x where x.turn_id = t.id and x.kind = 'stop')`, [conv.id, L.turnMinutes]);
  const stale = await sql.query<{ id: string; why: string | null }>(
    `select t.id, x.payload->>'why' as why from public.agent_turns t join public.agent_conversation_inbox x on x.turn_id = t.id and x.kind = 'stop'
      where t.conversation_id = $1 and t.status = 'working' and x.created_at < now() - make_interval(secs => $2)`, [conv.id, L.stopGraceSeconds]);
  let n = 0;
  for (const t of stale.rows) if (await endTurn(sql, conv, t.id, "stopped", t.why === "limit" ? "limit" : undefined)) n++;
  return n;
}
