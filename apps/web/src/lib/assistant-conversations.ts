import "server-only";
/**
 * The person's side of a conversation with the assistant (assistant-sessions-v3 §6, §8, §10), beyond what
 * `@alembic/package-ops` does over SQL alone: Keep (the draft becomes one changeset through the hand-in's landing,
 * the queue and the committer's re-check), the diff of a drafted file (served only here, after re-checking the person:
 * the draft's payload has no column grant, §7.1), "Undo this assistant change" (History's restore rows, one per file),
 * and the Broadcast of text deltas on the conversation's private channel (never stored).
 */
import { randomUUID } from "node:crypto";
import {
  agentMayWrite, diffLines, discardFromDraft, draftPathShown, saveToDraft, draftPaths, HANDIN_LIMITS, nameOf, noteKept, ownConversation, pausedWords, readDraft, settleUnsavedItem, SqlQueueStore, undoEntries,
  type DraftPayload, type KeptResult, type SqlClient,
} from "@alembic/package-ops";
import { can, canWritePath, fileKind, normalizePath, type Role } from "@alembic/package-contract";
import { landFiles, type AgentCtx, type Reply } from "@/lib/agent-endpoint";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { pageName } from "@alembic/package-ops";
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };
const no = (status: number, message: string) => ({ ok: false as const, status, message });

/** The course's files as the landing step reads them (its appends, its records budgets); a seam for tests. */
export interface KeepDeps { land?: typeof landFiles }

/** A Keep's claim on the draft older than this is a request that died part-way: the next Keep takes it over (L5). */
export const KEEP_CLAIM_STALE_SECONDS = 120;

/**
 * Keep changes (§6): the conversation's draft, without the files the person leaves out, goes through the same landing
 * as a hand-in (records' budgets, the typing wait, the queue) as ONE changeset, and the committer checks it again at
 * execution. Idempotent: the draft is claimed (`keeping`) in one statement with a token of this request (phase 4 attack
 * round L5), and only the claimer lands it: a second click while it lands answers "being kept"; one after answers with
 * what happened; a claim left by a request that died part-way is taken over once it is stale. A refusal puts the draft
 * back for the person to leave files out or discard.
 *
 * Every file must be one the assistant may write for the person NOW, by the hand-in's own rule (`agentMayWrite`:
 * their rights, or Coursewerk's records, which no person's right covers; phase 4 attack round H1), and the proposals
 * waiting for the owner or deputy stay within the hand-in's bound (L2).
 */
export async function keepDraft(sql: SqlClient, i: { conversationId: string; userId: string; draftId?: string; leaveOut?: readonly string[] }, deps: KeepDeps = {}): Promise<Result<{ changesetId: string; status: string; reason?: string; again?: boolean }>> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const { conv, role } = m;
  if (conv.session_state.startsWith("paused")) return no(409, pausedWords(conv.session_state));
  const archived = (await sql.query<{ a: boolean }>(`select archived_at is not null as a from public.packages where id = $1`, [conv.package_id])).rows[0]?.a;
  if (archived !== false) return no(409, "The course is read-only, so nothing can be kept.");
  // A Keep that landed since the last look moves the draft's entries onto the kept versions first (§20), so this Keep
  // is made over them (never over a version an Undo or a co-author has since replaced).
  if (conv.state !== "ended") await noteKept(sql, conv.id);
  if (i.leaveOut?.length) {
    const left = await discardFromDraft(sql, { conversationId: conv.id, userId: i.userId, paths: i.leaveOut });
    if (!left.ok) return left;
  }
  // The draft the person sees (its id, from the tray; none: the conversation's current draft).
  type Row = { id: string; job_id: string; status: string; reason: string | null; payload: unknown };
  const find = async (): Promise<Row | undefined> => (await sql.query<Row>(
    i.draftId
      ? `select id, job_id, status, reason, pending_payload as payload from public.agent_changesets where id = $3 and conversation_id = $1 and invoker_id = $2::uuid`
      : `select id, job_id, status, reason, pending_payload as payload from public.agent_changesets where conversation_id = $1 and invoker_id = $2::uuid and status in ('draft', 'keeping') order by status limit 1`,
    i.draftId ? [conv.id, i.userId, i.draftId] : [conv.id, i.userId])).rows[0];
  const target = await find();
  if (!target) return no(404, "There are no changes to keep.");
  // This request's claim: from a draft, or over a stale claim (a Keep that died part-way). Only the claimer lands.
  const token = randomUUID();
  const claim = (await sql.query<Row>(
    `update public.agent_changesets set status = 'keeping', reason = case when status = 'draft' then null else reason end,
            keep_token = $2, keep_claimed_at = clock_timestamp(), updated_at = clock_timestamp()
      where id = $1 and (status = 'draft'
             or (status = 'keeping' and coalesce(keep_claimed_at, updated_at) < clock_timestamp() - make_interval(secs => $3)))
      returning id, job_id, status, reason, pending_payload as payload`, [target.id, token, KEEP_CLAIM_STALE_SECONDS])).rows[0];
  if (!claim) {
    const now = (await find()) ?? target;
    if (now.status === "keeping") return { ok: true, changesetId: now.id, status: "keeping", again: true };
    if (now.status === "discarded" || now.status === "purged" || now.status === "draft") return no(409, "Those changes were discarded.");
    return { ok: true, changesetId: now.id, status: now.status, ...(now.reason ? { reason: now.reason } : {}), again: true };
  }
  const claimed = claim;
  const d: DraftPayload = readDraft(claimed.payload);
  const putBack = async (reason: string): Promise<Reply> => {
    // Back to a draft the person can change (one draft per conversation: a newer draft meanwhile takes this one's
    // entries, newest last). Only while this request still holds the claim.
    try {
      await sql.query(`update public.agent_changesets set status = 'draft', reason = $2, keep_token = null, updated_at = clock_timestamp() where id = $1 and status = 'keeping' and keep_token = $3`, [claimed.id, reason.slice(0, 500), token]);
    } catch (e) {
      if ((e as { code?: string }).code !== "23505") throw e;
      await sql.query(`update public.agent_changesets set status = 'discarded', reason = $2, pending_payload = null, keep_token = null, updated_at = clock_timestamp() where id = $1 and status = 'keeping' and keep_token = $3`, [claimed.id, "joined the newer draft", token]);
      await saveToDraft(sql, { conversationId: conv.id, packageId: conv.package_id, jobId: claimed.job_id, invokerId: i.userId }, { files: d.files, appends: d.appends, courseOps: d.courseOps });
    }
    return { status: 409, body: { changesetId: claimed.id, status: "refused", reason } };
  };
  // The person's rights now, not when the assistant drafted (a role can change in between): every file must still be
  // one the assistant may write for them, by the hand-in's rule. The committer checks again at execution.
  const notNow = [...draftPaths(d), ...d.files.flatMap((f) => (f.movedFrom ? [f.movedFrom] : []))].find((p) => !agentMayWrite(p, role as Role));
  if (notNow) {
    const r = await putBack(`You can no longer change ${notNow}. Leave it out to keep the rest.`);
    return no(r.status, String(r.body["reason"]));
  }
  const ctx: AgentCtx = { claims: { package_id: conv.package_id, session_id: conv.session_id, job_id: claimed.job_id, invoker_id: i.userId }, invoker: role, rightsCap: null, sessionState: conv.session_state, sql, conversationId: null };
  // Proposals (course operations) are raised for the owner or deputy, deduplicated per draft (never applied by Keep),
  // within the hand-in's bound on those waiting (L2; this draft's own, raised by an earlier try, don't count twice).
  if (d.courseOps.length) {
    const waiting = (await sql.query<{ n: number }>(
      `select count(*)::int as n from public.needs_you y where y.package_id = $1 and y.kind = 'approve' and y.state in ('waiting','shown')
          and y.payload->>'from' = 'assistant' and y.payload->>'jobId' = $2 and coalesce(y.payload->>'changesetId', '') <> $3`, [conv.package_id, claimed.job_id, claimed.id])).rows[0]?.n ?? 0;
    if (waiting + d.courseOps.length > HANDIN_LIMITS.openProposals) {
      const r = await putBack("Too many of the assistant's proposals are waiting for the owner or deputy. Once they decide some, keep again, or discard.");
      return no(r.status, String(r.body["reason"]));
    }
    await raiseKeptProposals(sql, ctx, claimed.id, d.courseOps);
  }
  await sql.query(`update public.agent_changesets set files = $2, record_bytes = $3 where id = $1`,
    [claimed.id, draftPaths(d).length, d.appends.reduce((n, a) => n + Buffer.byteLength(a.append, "utf8"), 0)]);
  const land = deps.land ?? landFiles;
  const r = await land(ctx, claimed.id, { files: d.files, appends: d.appends, proposals: d.courseOps.length, dependsOn: null, keptBy: i.userId }, putBack);
  if (r.status >= 400) return no(r.status, String(r.body["reason"] ?? r.body["error"] ?? "That couldn't be kept."));
  await sql.query(`update public.agent_changesets set pending_payload = case when status = 'pending' then pending_payload else null end where id = $1 and status <> 'keeping'`, [claimed.id]);
  await settleUnsavedItem(sql, conv.package_id, claimed.id);
  if (conv.state !== "ended") {
    const who = await nameOf(sql, i.userId);
    await sql.query(`update public.agent_conversations set pending_note = left(coalesce(pending_note || '; ', '') || $2, 4000) where id = $1`,
      [conv.id, `${who} kept your changes to ${draftPaths(d).length} ${draftPaths(d).length === 1 ? "file" : "files"}; they go into the course now, so build on them`]);
  }
  return { ok: true, changesetId: claimed.id, status: String(r.body["status"] ?? "queued"), ...(r.body["reason"] ? { reason: String(r.body["reason"]) } : {}) };
}

async function raiseKeptProposals(sql: SqlClient, ctx: AgentCtx, changesetId: string, ops: DraftPayload["courseOps"]): Promise<void> {
  const leads = await sql.query<{ user_id: string; role: string }>(
    `select owner_id::text as user_id, 'owner' as role from public.packages where id = $1
     union select user_id::text, case when role = 'owner' then 'owner' else 'deputy' end from public.course_members
      where package_id = $1 and (role = 'owner' or (deputy_until is not null and deputy_until > now()))`, [ctx.claims.package_id]);
  for (const [k, op] of ops.entries()) {
    const to = leads.rows.filter((l) => op.op !== "setLicense" || l.role === "owner").map((l) => l.user_id);
    await sql.query(`select public.needs_you_raise($1, 'approve', 'platform', $2, $3::text::jsonb, null, null, false, $4::uuid[], false)`,
      [ctx.claims.package_id, `agent-op:${changesetId}:${k}`, JSON.stringify({ from: "assistant", action: op, changesetId, jobId: ctx.claims.job_id, invokerId: ctx.claims.invoker_id }), to]);
  }
}

/** Leave files out of the draft, or discard it all (§6): a thin re-export with the person's own checks. */
export async function discardDraft(sql: SqlClient, i: { conversationId: string; userId: string; paths?: readonly string[] }): Promise<Result<{ left: number }>> {
  const r = await discardFromDraft(sql, i);
  return r.ok ? { ok: true, left: r.left } : r;
}

/** What a drafted file's tray entry opens to (§6): before and after, and the line changes; the server reads both. */
export interface DraftDiff { path: string; kind: "text" | "figure" | "log"; before: string | null; after: string | null; added: number; removed: number; lines: ReturnType<typeof diffLines> | null }

/**
 * The diff of one drafted file, for its starter only, and only while they may still change that file (a private file:
 * while they hold its rights, §7.1). `read`: the course's text at a commit (a seam for tests).
 */
export async function draftDiff(sql: SqlClient, i: { conversationId: string; userId: string; path: string }, read?: (commit: string, path: string) => Promise<string | null>): Promise<Result<{ diff: DraftDiff }>> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  let path: string;
  try { path = normalizePath(i.path); } catch { return no(400, "That isn't a file of this course."); }
  // The tray's own rule (H1): what the hand-in let the assistant write for them (records too), a private path only
  // while they hold its rights.
  if (!draftPathShown(path, m.role as Role)) return no(404, "No such change.");
  const row = (await sql.query<{ payload: unknown }>(
    `select pending_payload as payload from public.agent_changesets where conversation_id = $1 and invoker_id = $2::uuid and status = 'draft'`, [m.conv.id, i.userId])).rows[0];
  if (!row) return no(404, "No such change.");
  const d = readDraft(row.payload);
  const entry = d.files.find((f) => f.path === path);
  const append = d.appends.find((a) => a.path === path);
  if (!entry && !append) return no(404, "No such change.");
  const readAt = read ?? (async (commit: string, p: string) => { const c = await courseRepo(m.conv.package_id); return c ? c.repo.readFile(commit, p) : null; });
  if (append && !entry) {
    return { ok: true, diff: { path, kind: "log", before: null, after: append.append, added: append.append.split("\n").filter(Boolean).length, removed: 0, lines: null } };
  }
  if (entry!.blob || fileKind(path) !== "text") return { ok: true, diff: { path, kind: "figure", before: null, after: null, added: 0, removed: 0, lines: null } };
  let before: string | null = null;
  if (entry!.baseVersion) {
    const at = (await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [m.conv.package_id, path, entry!.baseVersion])).rows[0];
    before = at ? await readAt(at.commit_sha, path) : null;
    if (before !== null && textVersion(before) !== entry!.baseVersion) before = null;
  }
  const after = entry!.text;
  const lines = diffLines(before ?? "", after ?? "");
  return { ok: true, diff: { path, kind: "text", before, after, added: lines.ok ? lines.added : 0, removed: lines.ok ? lines.removed : 0, lines } };
}

/**
 * "Undo this assistant change" (§6; the History button is phase 3): each file a kept change landed comes back as it
 * was before it, as one restore row per file through the queue (never combined); a later edit by someone is kept
 * beside it, as any restore. Any editor who may restore those pages may undo (History is everyone's).
 */
export async function undoAssistantChange(sql: SqlClient, i: { packageId: string; changesetId: string; userId: string }, reader?: { text(ref: string, path: string): Promise<string | null> }): Promise<Result<{ queued: string[]; byPath: Record<string, string> }>> {
  const role = ((await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [i.packageId, i.userId])).rows[0]?.r ?? "none") as Role;
  if (!can(role, "history.restore-doc")) return no(403, "You can't change this course's pages.");
  const row = (await sql.query<{ result: KeptResult | null; status: string; conversation_id: string | null; invoker_id: string | null }>(
    `select q.result, q.status, c.conversation_id, c.invoker_id::text as invoker_id from public.agent_changesets c join public.write_queue q on q.id = c.queue_row_id
      where c.id = $1 and c.package_id = $2 and q.kind = 'changeset'`, [i.changesetId, i.packageId])).rows[0];
  if (!row || row.status !== "done" || !row.result) return no(404, "That change isn't in the course.");
  const read = reader ?? await (async () => {
    const c = await courseRepo(i.packageId);
    if (!c) return null;
    return { text: (ref: string, p: string) => c.repo.readFile(ref, p) };
  })();
  if (!read) return no(503, "This course can't be reached right now.");
  const plan = await undoEntries(row.result, { text: read.text, version: textVersion });
  if (!plan.ok) return no(409, plan.reason);
  const refused = plan.rows.find((f) => !canWritePath(role, f.path));
  if (refused) return no(403, `You can't change ${refused.path}.`);
  const store = new SqlQueueStore(sql);
  const queued: string[] = [];
  // Each file's restore row, so History can follow the one for the page it shows (phase 3's button).
  const byPath: Record<string, string> = {};
  for (const f of plan.rows) {
    const id = await store.insert({ packageId: i.packageId, kind: "restore", idem: `undo:${i.changesetId}:${f.path}:${randomUUID()}`, actorId: i.userId, payload: { files: [f], summary: `Undid the assistant's change to ${pageName(f.path)}` } });
    queued.push(id);
    byPath[f.path] = id;
  }
  if (row.conversation_id && row.invoker_id && plan.rows.length) {
    await noteUndoToLive(sql, { packageId: i.packageId, conversationId: row.conversation_id, invokerId: row.invoker_id, byUserId: i.userId, paths: plan.rows.map((f) => f.path) })
      .catch((e) => console.error("[assistant] telling the conversation about an Undo failed", (e as Error).message));
  }
  return { ok: true, queued, byPath };
}

/** The note an Undo leaves for the live conversation (paths only, never text; §22.6 #2). */
export function undoNote(who: string, paths: readonly string[]): string {
  const shown = paths.slice(0, 8).join(", ") + (paths.length > 8 ? ` and ${paths.length - 8} more` : "");
  return `You kept a change to ${shown}; ${who} then undid it from History, so ${paths.length === 1 ? "that page is" : "those pages are"} back as before that change (your copy follows before this message). Don't make it again unless they ask`;
}

/**
 * Tell the person's live conversation that a change it kept was undone from History (third blind check, §22.6 #2: it
 * said the undone section "was never kept"): a note the next message carries, like Keep's. The conversation the change
 * was kept in, or the live one that continues it (Continue's chain, up to 5 back, the same person's). Nothing when no
 * conversation of theirs is live.
 */
export async function noteUndoToLive(sql: SqlClient, i: { packageId: string; conversationId: string; invokerId: string; byUserId: string; paths: readonly string[] }): Promise<string | null> {
  const live = (await sql.query<{ id: string }>(
    `with recursive live as (
       select id from public.agent_conversations where package_id = $1 and invoker_id = $2::uuid and state <> 'ended' limit 1
     ), chain(id, n) as (
       select id, 0 from live
       union all
       select c.scope ->> 'continues', chain.n + 1 from chain join public.agent_conversations c on c.id = chain.id
        where chain.n < 5 and c.invoker_id = $2::uuid and c.scope ->> 'continues' is not null
     )
     select (select id from live) as id where exists (select 1 from chain where id = $3)`,
    [i.packageId, i.invokerId, i.conversationId])).rows[0]?.id ?? null;
  if (!live) return null;
  const who = await nameOf(sql, i.byUserId);
  await sql.query(`update public.agent_conversations set pending_note = left(coalesce(pending_note || '; ', '') || $2, 4000) where id = $1 and state <> 'ended'`,
    [live, undoNote(who, i.paths)]);
  return live;
}

/**
 * Text deltas to the conversation's private Broadcast channel (§5): `assistant:<conversation id>`, readable only by
 * its starter (0107). Never stored. Without Realtime configured (tests, local), nothing is sent and the panel's 2 s
 * poll of the stored events is the fallback.
 */
export async function broadcastDeltas(conversationId: string, deltas: Array<{ turnId: string; kind: "text" | "thinking"; text: string }>, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const url = process.env["NEXT_PUBLIC_SUPABASE_URL"];
  const key = process.env["SUPABASE_SECRET_KEY"];
  if (!url || !key || !deltas.length || !/^ac-[a-z0-9]{12}$/.test(conversationId)) return false;
  try {
    const r = await fetchImpl(`${url.replace(/\/$/, "")}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ topic: `assistant:${conversationId}`, event: "delta", payload: { deltas }, private: true }] }),
      signal: AbortSignal.timeout(3000),
    });
    return r.ok;
  } catch {
    return false; // the stored text block reaches the panel anyway
  }
}

/** For the routes: a drafted file list (paths only), for its starter. */
export async function draftFiles(sql: SqlClient, i: { conversationId: string; userId: string }): Promise<Result<{ files: string[] }>> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const row = (await sql.query<{ payload: unknown }>(`select pending_payload as payload from public.agent_changesets where conversation_id = $1 and invoker_id = $2::uuid and status = 'draft'`, [m.conv.id, i.userId])).rows[0];
  return { ok: true, files: row ? draftPaths(readDraft(row.payload)).filter((p) => draftPathShown(p, m.role as Role)) : [] };
}
