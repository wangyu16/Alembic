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
import { renderChatMarkdown } from "@alembic/renderer";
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
  // Which of them a later conversation of the person's continued (Continue sets `scope.continues`): the live one
  // ("Continued in the current conversation", second blind check 2026-12-08, §22.5), or a later ended one.
  const by = new Map((await sql.query<{ from_id: string; state: string }>(
    `select scope ->> 'continues' as from_id, state from public.agent_conversations
      where package_id = $1 and invoker_id = $2::uuid and scope ? 'continues' order by started_at`, [i.packageId, i.userId])).rows.map((r) => [r.from_id, r.state]));
  const ended = rows
    // A pre-warmed conversation nobody wrote in is not worth listing.
    .filter((r) => r.turns > 0 || (r.unsaved ?? 0) > 0)
    .map((r): EndedItem => {
      const next = by.get(r.id);
      return {
        id: r.id, title: titleOf(r.title, r.first), startedAt: r.started_at, endedAt: r.ended_at, endReason: r.end_reason,
        turns: r.turns, credits: Number(r.credits), unsaved: r.unsaved ?? 0, ...(r.title ? { continued: true } : {}),
        ...(next ? { continuedIn: next === "ended" ? "later" as const : "current" as const } : {}),
      };
    });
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
  const c = (await sql.query<{ state: ConvState; budget: string; careful: boolean; end_reason: string | null; started_at: string; ended_at: string | null; sandbox_ref: string | null; job_status: string | null; title: string | null; continues_id: string | null; drawn: string | null; captured: string | null; hold_open: boolean | null; usd: string | null }>(
    `select c.state, c.budget_credits::text as budget, c.careful, c.end_reason, c.started_at::text as started_at, c.ended_at::text as ended_at, c.title,
            c.scope ->> 'continues' as continues_id, s.sandbox_ref, j.status as job_status,
            h.drawn::text as drawn, h.captured::text as captured, h.status = 'open' as hold_open,
            (select p.usd_per_credit::text from public.credit_prices p where p.valid_from <= now() order by p.valid_from desc limit 1) as usd
       from public.agent_conversations c join public.agent_sessions s on s.id = c.session_id left join public.agent_jobs j on j.id = c.job_id
            left join public.holds h on h.job_id = j.ai_job_id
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
  // Kept changes of this conversation whose Undo in History landed (the key queue_insert stores: `restore:undo:<id>:`).
  const undone = (await sql.query<{ id: string }>(
    `select ch.id from public.agent_changesets ch
      where ch.conversation_id = $1 and ch.queue_row_id is not null
        and exists (select 1 from public.write_queue u where u.package_id = ch.package_id and u.kind = 'restore' and u.status = 'done'
                       and left(u.idem_key, length('restore:undo:' || ch.id || ':')) = 'restore:undo:' || ch.id || ':')`, [conv.id])).rows.map((r) => r.id);
  const view: ConversationView = {
    conversation: {
      id: conv.id, state: c.state, budget: Number(c.budget), careful: c.careful, credits: Number(usage?.credits ?? 0), estimated: usage?.estimated === true,
      endReason: c.end_reason, startedAt: c.started_at, endedAt: c.ended_at,
      // Set only by Continue (the earlier conversation's name): the panel says this one goes on from it.
      continues: c.title ?? null,
      continuesId: c.continues_id && /^ac-[a-z0-9]{12}$/.test(c.continues_id) ? c.continues_id : null,
    },
    turns, events, cursor, more,
    // The credit set aside for this conversation and not used (yet): part of the person's balance, shown as such
    // (second blind check 2026-12-08, §22.5: the balance seemed to drop by 200 on merely opening the panel).
    setAside: c.hold_open ? Math.max(0, Number(c.drawn ?? 0) - Math.max(Number(c.captured ?? 0), Number(usage?.credits ?? 0))) : 0,
    usdPerCredit: c.usd !== null && Number(c.usd) > 0 ? Number(c.usd) : null,
    draft: d && (files.length || proposals.length) ? { id: d.id, status: d.status, reason: d.reason, files: files.map((p) => ({ path: p, label: labelOf(p), private: isPrivate(p), ...(isRecordsPath(p) ? { records: true } : {}) })), proposals } : null,
    box: { otherCourse, restingUntil, someoneWaiting: waiting },
    balance: await balanceOf(sql, i.userId),
    ceiling: await jobCeiling(sql),
    undone,
  };
  return { ok: true, view };
}

/**
 * Is a reply of the person's own conversation running? (The Assistant button's working mark while the panel is closed,
 * §22.5.) One small read: the state and whether a turn works; someone else's conversation answers as none.
 */
export async function conversationState(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Result<{ state: ConvState; working: boolean }>> {
  if (!/^ac-[a-z0-9]{12}$/.test(i.conversationId)) return no(404, "This conversation can't be opened.");
  const r = (await sql.query<{ state: ConvState; working: boolean }>(
    `select c.state, exists (select 1 from public.agent_turns t where t.conversation_id = c.id and t.status in ('working', 'queued')) as working
       from public.agent_conversations c where c.id = $1 and c.invoker_id = $2::uuid`, [i.conversationId, i.userId])).rows[0];
  if (!r) return no(404, "This conversation can't be opened.");
  return { ok: true, state: r.state, working: r.state !== "ended" && r.working };
}

/** An event's payload as the panel needs it: only the fields it shows, a page's name beside its path. */
function shownPayload(kind: string, p: Record<string, unknown>): Record<string, unknown> {
  const path = typeof p["path"] === "string" ? p["path"] : null;
  if ((kind === "step" || kind === "file") && path) return { ...p, label: labelOf(path), private: isPrivate(path) };
  // A reply's text, rendered on the server by the one Markdown parser into a closed list of plain elements (§22.5):
  // raw HTML shown as text, links http(s)/mailto with noopener, no image loaded. The panel shows `html` once stored;
  // the streaming tail stays plain text until its block is stored.
  if (kind === "text" && typeof p["text"] === "string") { try { return { ...p, html: renderChatMarkdown(p["text"]) }; } catch { return p; } }
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Continue with a recap (§2.1, owner Q2).
// ---------------------------------------------------------------------------------------------------------------

/** What fits in the note the next message carries (agent_conversations.pending_note holds at most 4000 characters). */
export const RECAP_CHARS = 3600;

export interface RecapTurn { message: string; reply: string | null; status: string }

/**
 * What became of one changed file (second blind check 2026-12-08, §22.5: the recap said only "they kept your changes
 * once", so a change kept and then undone read as still in the course): paths and outcomes only, never a file's text.
 */
export type ChangeOutcome = "kept" | "undone" | "both-kept" | "saving" | "not-saved" | "left-out" | "discarded" | "put-back" | "unsaved";
export interface RecapChange {
  path: string;
  outcome: ChangeOutcome;
  /**
   * When it happened, so several changes to one page can be told apart (third blind check, §22.6 #2: three changes to
   * one page read as "kept; kept, then undone; discarded" and the assistant said "I can't tell which"): the number of
   * replies of the recapped conversation before it (`after`), or `earlier` for a conversation it continued.
   */
  after?: number;
  earlier?: boolean;
}

/** The outcomes in the recap's order, each in plain words for the assistant. */
export const OUTCOME_WORDS: ReadonlyArray<[ChangeOutcome, string]> = [
  ["kept", "Kept (saved to the course; each in its History)"],
  ["undone", "Kept, then undone by them from History (back as it was before)"],
  ["both-kept", "Kept, but someone had changed it meanwhile: both versions were kept, they choose in Needs you"],
  ["saving", "Kept, still on its way into the course"],
  ["not-saved", "Kept, but the course refused it (not saved)"],
  ["left-out", "Left out by them (put back as it was)"],
  ["discarded", "Discarded by them (put back as it was)"],
  ["put-back", "Left out or discarded by them (put back as it was)"],
  ["unsaved", "Still unsaved, waiting for them to keep or discard (read the course as it is now)"],
];
/** The changes part of a recap is at most this long, so the conversation itself always has room. */
export const RECAP_CHANGES_CHARS = 1400;

/** The structured "what happened to changes" part (paths and outcomes only). Empty when nothing was changed. */
export function changesSection(changes: readonly RecapChange[], max = RECAP_CHANGES_CHARS): string {
  const seen = new Set<string>();
  const by = new Map<ChangeOutcome, string[]>();
  for (const c of changes) {
    const when = c.earlier ? " (in an earlier conversation)" : c.after ? ` (after your reply ${c.after})` : "";
    const named = `${c.path}${when}`;
    const k = `${c.outcome}\u0000${named}`;
    if (seen.has(k)) continue;
    seen.add(k);
    by.set(c.outcome, [...(by.get(c.outcome) ?? []), named]);
  }
  if (!by.size) return "";
  const head = "What happened to the changes you made (paths only):";
  const lines: string[] = [];
  let used = head.length;
  const groups = OUTCOME_WORDS.filter(([o]) => by.has(o));
  for (const [g, [o, words]] of groups.entries()) {
    const paths = by.get(o)!;
    // Each group gets a fair share of what is left, so a long list never hides the other outcomes.
    const share = Math.floor((max - used) / (groups.length - g)) - words.length - 6;
    let list = "";
    let k = 0;
    for (; k < paths.length; k++) {
      const add = (k ? ", " : "") + paths[k]!;
      const more = paths.length - k - 1 ? ` and ${paths.length - k - 1} more` : "";
      if (list.length + add.length + more.length > share && k > 0) break;
      list += add;
    }
    if (k < paths.length) list += ` and ${paths.length - k} more`;
    const line = `- ${words}: ${list}`;
    lines.push(line);
    used += line.length + 1;
  }
  return `${head}\n${lines.join("\n")}`.slice(0, max);
}

const clipText = (s: string, n: number) => {
  const t = s.replace(/^Context: [^\n]*(?:\n«[\s\S]*?»)?\n\n/, "").replace(/\s+/g, " ").trim();
  if (n <= 0) return "";
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t;
};
/** How much of each message and reply a turn keeps at each level of detail (0: full, 3: the message's gist only). */
const LEVELS: ReadonlyArray<[number, number]> = [[500, 700], [200, 260], [100, 110], [60, 0]];

function turnLine(t: RecapTurn, n: number, level: number): string {
  const [m, r] = LEVELS[level]!;
  const reply = t.reply && r ? `\n   You answered: ${clipText(t.reply, r)}` : t.status === "stopped" && level < 3 ? "\n   (They stopped that reply.)" : "";
  return `${n}. They asked: ${clipText(t.message, m)}${reply}`;
}

/**
 * The recap of an ended conversation (Continue, §2.1): the WHOLE conversation within RECAP_CHARS (second blind check
 * 2026-12-08, §22.5: the newest turns were kept and the start was dropped, so the assistant said "my notes leave out the
 * first three messages"), oldest first. Older turns are told more briefly first (four levels of detail); past that, the
 * first message and the newest stay and the ones between are named by their gist on one line. Then, always, what became
 * of each changed file: kept (with History), undone, left out, discarded, still unsaved (paths and outcomes only).
 * Never a file's text, never the page-context line. `earlier`: the conversation this one itself continued (its name).
 */
export function buildRecap(i: { turns: readonly RecapTurn[]; changes: readonly RecapChange[]; earlier?: string | null }): string {
  const head = `This continues an earlier conversation with the same teacher${i.earlier ? ` (which itself went on from “${clipText(i.earlier, 120)}”)` : ""}. All of it, in short, oldest first:`;
  const changes = changesSection(i.changes);
  const room = RECAP_CHARS - head.length - (changes ? changes.length + 1 : 0) - 2;
  const n = i.turns.length;
  const level = i.turns.map(() => 0);
  // Each turn's line length at each level, once (linear in the conversation's length).
  const lens = i.turns.map((t, k) => LEVELS.map((_, l) => turnLine(t, k + 1, l).length + 1));
  let total = lens.reduce((sum, l) => sum + l[0]!, 0);
  // Oldest first, the newest two last: each round tells every turn more briefly until it fits.
  const order = [...Array(n).keys()].sort((a, b) => (a >= n - 2 ? 1 : 0) - (b >= n - 2 ? 1 : 0) || a - b);
  let fits = total <= room;
  for (let target = 1; target < LEVELS.length && !fits; target++) {
    for (const k of order) {
      if (level[k]! >= target) continue;
      total += lens[k]![target]! - lens[k]![level[k]!]!;
      level[k] = target;
      if ((fits = total <= room)) break;
    }
  }
  let body: string;
  if (fits) {
    body = i.turns.map((t, k) => turnLine(t, k + 1, level[k]!)).join("\n");
  } else {
    // Still too long (a very long conversation): the first message, then the middle by gist, then the newest ones.
    const first = turnLine(i.turns[0]!, 1, 3);
    const tail: string[] = [];
    let used = first.length + 1 + 120;
    for (let k = n - 1; k > 0 && tail.length < n - 2; k--) {
      const line = turnLine(i.turns[k]!, k + 1, k >= n - 2 ? 2 : 3);
      if (used + line.length + 1 > room * 0.6) break;
      tail.unshift(line);
      used += line.length + 1;
    }
    const from = 2, to = n - tail.length;
    let middle = "";
    if (to >= from) {
      const lead = from === to ? `${from}. In short: ` : `${from}–${to}. In short, they asked about: `;
      const left = room - used - lead.length;
      const gists = i.turns.slice(from - 1, to).map((t) => clipText(t.message, 40));
      let list = "";
      for (const g of gists) {
        const add = (list ? "; " : "") + g;
        if (list.length + add.length > left - 2) { list += list ? "; …" : "…"; break; }
        list += add;
      }
      middle = `${lead}${list}`;
    }
    body = [first, middle, ...tail].filter(Boolean).join("\n");
  }
  return `${head}\n${body}${changes ? `\n${changes}` : ""}`.slice(0, RECAP_CHARS);
}

/** The conversation another continued (`scope.continues`, set by Continue), or null. */
async function continuedFrom(sql: SqlClient, conversationId: string): Promise<string | null> {
  const r = (await sql.query<{ c: string | null }>(`select scope ->> 'continues' as c from public.agent_conversations where id = $1`, [conversationId])).rows[0]?.c ?? null;
  return r && /^ac-[a-z0-9]{12}$/.test(r) ? r : null;
}

/**
 * What became of the changes of these conversations, oldest first (paths and outcomes only): each Keep through its
 * queue row (landed, both kept, refused, on its way) and its Undo in History; each leave-out and discard (the relay's
 * revert items, and a discarded draft's paths); the draft still unsaved.
 */
export async function recapChanges(sql: SqlClient, conversationIds: readonly string[]): Promise<RecapChange[]> {
  if (!conversationIds.length) return [];
  const sets = (await sql.query<{ id: string; conv: string; status: string; reason: string | null; paths: string[] | null; q_status: string | null; result: { files?: Array<{ path: string; outcome: string }> } | null; q_paths: string[] | null; undone: boolean; at: string; kept_at: string | null }>(
    `select ch.id, ch.conversation_id as conv, ch.status, ch.reason, ch.pending_paths as paths, q.status as q_status, q.result, ch.updated_at::text as at,
            q.created_at::text as kept_at,
            (select coalesce(array_agg(f ->> 'path'), '{}') from jsonb_array_elements(
                case when jsonb_typeof(q.payload -> 'files') = 'array' then q.payload -> 'files' else '[]'::jsonb end
                || case when jsonb_typeof(q.payload -> 'appends') = 'array' then q.payload -> 'appends' else '[]'::jsonb end) f) as q_paths,
            exists (select 1 from public.write_queue u where u.package_id = ch.package_id and u.kind = 'restore' and u.status = 'done'
                       and left(u.idem_key, length('restore:undo:' || ch.id || ':')) = 'restore:undo:' || ch.id || ':') as undone
       from public.agent_changesets ch left join public.write_queue q on q.id = ch.queue_row_id
      where ch.conversation_id = any($1::text[]) order by coalesce(q.created_at, ch.updated_at)`, [conversationIds])).rows;
  const reverts = (await sql.query<{ conv: string; payload: { paths?: unknown; why?: unknown }; at: string }>(
    `select conversation_id as conv, payload, created_at::text as at from public.agent_conversation_inbox where conversation_id = any($1::text[]) and kind = 'revert' order by id`, [conversationIds])).rows;
  // The recapped conversation's replies, by when each started: a change is told as "after your reply N".
  const own = conversationIds[0]!;
  const starts = (await sql.query<{ at: string }>(`select created_at::text as at from public.agent_turns where conversation_id = $1 order by seq`, [own])).rows.map((r) => Date.parse(r.at));
  const when = (conv: string, at: string | null): Pick<RecapChange, "after" | "earlier"> => {
    if (conv !== own) return { earlier: true };
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t)) return {};
    const n = starts.filter((s) => s <= t).length;
    return n ? { after: n } : {};
  };
  const out: Array<RecapChange & { at: string }> = [];
  for (const r of reverts) {
    const paths = Array.isArray(r.payload.paths) ? r.payload.paths.filter((p): p is string => typeof p === "string") : [];
    const outcome: ChangeOutcome = r.payload.why === "left-out" ? "left-out" : r.payload.why === "discarded" ? "discarded" : "put-back";
    for (const path of paths) out.push({ path, outcome, ...when(r.conv, r.at), at: r.at });
  }
  for (const s of sets) {
    if (s.status === "draft") { for (const path of s.paths ?? []) out.push({ path, outcome: "unsaved", ...(s.conv === own ? {} : { earlier: true }), at: s.at }); continue; }
    if (s.status === "discarded") {
      // A draft emptied because its files were kept meanwhile, or joined into a newer draft, is no outcome of its own.
      if (s.reason === "kept meanwhile" || s.reason === "joined the newer draft") continue;
      for (const path of s.paths ?? []) out.push({ path, outcome: "discarded", ...when(s.conv, s.at), at: s.at });
      continue;
    }
    if (s.status === "purged") continue;
    const paths = s.q_paths?.length ? s.q_paths : s.paths ?? [];
    const at = s.kept_at ?? s.at;
    if (s.status === "keeping" || !s.q_status || ["queued", "processing", "retry"].includes(s.q_status) || s.status === "pending") {
      for (const path of paths) out.push({ path, outcome: "saving", ...when(s.conv, at), at });
      continue;
    }
    if (s.q_status !== "done") { for (const path of paths) out.push({ path, outcome: "not-saved", ...when(s.conv, at), at }); continue; }
    const landed = new Map((s.result?.files ?? []).map((f) => [f.path, f.outcome]));
    for (const path of paths) {
      const o = landed.get(path);
      out.push({ path, outcome: o === "both-changed" ? "both-kept" : s.undone && !isRecordsPath(path) ? "undone" : "kept", ...when(s.conv, at), at });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).map(({ at: _at, ...c }) => c);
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
  const own = (await sql.query<{ title: string | null }>(`select title from public.agent_conversations where id = $1`, [m.conv.id])).rows[0]?.title ?? null;
  // The chain this one continues (each Continue names the one before): their changes count too (a file kept two
  // conversations ago and undone since is still said), at most a few back, the person's own only.
  const chain = [m.conv.id];
  for (let k = 0, at: string | null = m.conv.id; k < 5 && at; k++) {
    at = await continuedFrom(sql, at);
    if (!at || chain.includes(at)) break;
    const mine = (await sql.query<{ ok: boolean }>(`select invoker_id = $2::uuid as ok from public.agent_conversations where id = $1`, [at, i.userId])).rows[0]?.ok === true;
    if (!mine) break;
    chain.push(at);
  }
  return {
    ok: true, packageId: m.conv.package_id, title: titleOf(own, turns[0]?.message ?? null),
    recap: buildRecap({
      turns: turns.map((t) => ({ message: t.message, reply: replies.get(t.id) ?? null, status: t.status })),
      changes: await recapChanges(sql, chain),
      earlier: own && chain.length > 1 ? own : null,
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
    `update public.agent_conversations c set pending_note = $2, title = $4, scope = c.scope || jsonb_build_object('continues', $5::text)
      where c.id = $1 and c.invoker_id = $3::uuid and c.state <> 'ended'
        and not exists (select 1 from public.agent_turns t where t.conversation_id = c.id) returning c.id`, [s.conversationId, r.recap, i.userId, r.title.slice(0, 200), i.fromId]);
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
