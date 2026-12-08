/**
 * Drafts (docs/specs/v3/assistant-sessions-v3.md §6): during a conversation nothing the assistant writes lands in the
 * course. Every change it hands in is checked on arrival (the hand-in's own checks, in the web endpoint) and folded
 * into ONE rolling draft changeset per conversation (`agent_changesets.status = 'draft'`, its entries in
 * `pending_payload`). The person keeps it (one changeset through the queue and the committer), leaves files out, or
 * discards it. Undoing a kept change restores each of its files as it was before, one restore row per file (History,
 * never combined).
 *
 * The draft's payload is readable by nobody through the API (0107: no column grant); diffs are served by the server
 * after re-checking the person. Nothing here reads or judges content (FD-09/FD-10).
 */
import type { CourseOp } from "./course-ops";
import type { RowFile } from "./course-committer";
import type { SqlClient } from "./sql-queue-store";
import { normalizePath } from "@alembic/package-contract";
import { nameOf, newDraftId, ownConversation, settleUnsavedItem } from "./agent-conversations";

export interface DraftAppend { path: string; baseVersion: string; append: string }
export interface DraftPayload {
  v: 1;
  /** The write path's entries, one per path: the latest text (or blob, delete, move) over the FIRST base it was made from. */
  files: RowFile[];
  /** Lines to add to records logs (`.jsonl`), applied to the course's copy at Keep (agent-runtime §21). */
  appends: DraftAppend[];
  /** Course operations stay proposals (§11.2): raised for the owner or deputy at Keep, never applied by it. */
  courseOps: CourseOp[];
}

/** The most a draft holds (a changeset's own limits, the same as a hand-in's together). */
export const DRAFT_LIMITS = { files: 250, updatesPerHour: 600 } as const;

export const emptyDraft = (): DraftPayload => ({ v: 1, files: [], appends: [], courseOps: [] });

export function readDraft(raw: unknown): DraftPayload {
  const o = raw && typeof raw === "object" ? (raw as Partial<DraftPayload>) : {};
  return { v: 1, files: Array.isArray(o.files) ? o.files : [], appends: Array.isArray(o.appends) ? o.appends : [], courseOps: Array.isArray(o.courseOps) ? o.courseOps : [] };
}

/**
 * Fold a hand-in into the draft: a path's newest content wins, over the base it FIRST had in this draft (the version the
 * person compares against, and the committer's merge base at Keep). Appends to the same log made from the same
 * version join; from a newer version, the newer replaces them. Course operations add up (deduplicated).
 */
export function mergeIntoDraft(d: DraftPayload, add: { files: readonly RowFile[]; appends: readonly DraftAppend[]; courseOps: readonly CourseOp[] }): DraftPayload {
  const files = new Map(d.files.map((f) => [f.path, f]));
  for (const f of add.files) {
    const was = files.get(f.path);
    files.set(f.path, was ? { ...f, baseVersion: was.baseVersion, ...(was.baseBlob !== undefined ? { baseBlob: was.baseBlob } : {}) } : f);
  }
  const appends = [...d.appends];
  for (const a of add.appends) {
    const i = appends.findIndex((x) => x.path === a.path);
    if (i < 0) appends.push(a);
    else if (appends[i]!.baseVersion === a.baseVersion) appends[i] = { ...a, append: `${appends[i]!.append.replace(/\n?$/, "\n")}${a.append}` };
    else appends[i] = a;
  }
  const ops = [...d.courseOps];
  for (const op of add.courseOps) if (!ops.some((o) => JSON.stringify(o) === JSON.stringify(op))) ops.push(op);
  return { v: 1, files: [...files.values()], appends, courseOps: ops };
}

/** The draft without these paths ("Leave this file out", owner Q3): their entries and appends go. */
export function withoutPaths(d: DraftPayload, paths: readonly string[]): DraftPayload {
  const out = new Set(paths);
  return { v: 1, files: d.files.filter((f) => !out.has(f.path) && !(f.movedFrom && out.has(f.movedFrom))), appends: d.appends.filter((a) => !out.has(a.path)), courseOps: d.courseOps };
}

/** The paths a draft changes (each once), for the tray, the count and the revert. */
export const draftPaths = (d: DraftPayload): string[] => [...new Set([...d.files.map((f) => f.path), ...d.appends.map((a) => a.path)])];
export const draftEmpty = (d: DraftPayload) => d.files.length === 0 && d.appends.length === 0 && d.courseOps.length === 0;

/**
 * Fold entries into the conversation's draft (creating it when there is none), by compare-and-set on the row's
 * `updated_at` so a Keep or Discard meanwhile is never overwritten (a few tries, then the caller says "try again").
 * The stamp goes back as text (`$n::text::timestamptz`): a parameter typed timestamptz is serialised by postgres.js
 * through a JS Date, which drops the microseconds, so the compare never matched on the server (found live on testing).
 */
export async function saveToDraft(sql: SqlClient, c: { conversationId: string; packageId: string; jobId: string; invokerId: string }, add: Parameters<typeof mergeIntoDraft>[1]): Promise<{ ok: true; draftId: string; files: number } | { ok: false; reason: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = (await sql.query<{ id: string; payload: unknown; at: string }>(
      `select id, pending_payload as payload, updated_at::text as at from public.agent_changesets where conversation_id = $1 and status = 'draft'`, [c.conversationId])).rows[0];
    const next = mergeIntoDraft(readDraft(cur?.payload), add);
    const files = draftPaths(next).length;
    if (next.files.length > DRAFT_LIMITS.files) return { ok: false, reason: `a draft holds at most ${DRAFT_LIMITS.files} files; ask the person to keep or discard first` };
    try {
      if (!cur) {
        const id = newDraftId();
        const r = await sql.query<{ id: string }>(
          `insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, conversation_id, pending_payload, pending_paths)
           values ($1, $2, $3, $4::uuid, 'draft', $5, $6, $7::text::jsonb, $8) returning id`,
          [id, c.packageId, c.jobId, c.invokerId, files, c.conversationId, JSON.stringify(next), draftPaths(next)]);
        return { ok: true, draftId: r.rows[0]!.id, files };
      }
      const r = await sql.query<{ id: string }>(
        `update public.agent_changesets set pending_payload = $2::text::jsonb, pending_paths = $3, files = $4, updated_at = clock_timestamp()
          where id = $1 and status = 'draft' and updated_at = $5::text::timestamptz returning id`,
        [cur.id, JSON.stringify(next), draftPaths(next), files, cur.at]);
      if (r.rows.length) return { ok: true, draftId: cur.id, files };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "23514") return { ok: false, reason: "the draft is too large; ask the person to keep or discard first" };
      if (code !== "23505") throw e;
    }
  }
  return { ok: false, reason: "the draft changed meanwhile; hand it in again" };
}

/**
 * What undoing a kept assistant change restores (history-v3 §5, assistant-sessions §6 "Undo this assistant change"):
 * each file the change LANDED, as it was before the change (`result.base`), over the version the change wrote (so a
 * later edit by someone is never overwritten: the restore rule keeps both). A file the change created is removed. Files
 * that were kept aside (both changed) are left alone. One restore row per file, never combined.
 */
export interface KeptResult { base?: string; commits?: string[]; files?: Array<{ path: string; outcome: string }> }
export async function undoEntries(result: KeptResult, read: { text(ref: string, path: string): Promise<string | null>; version(text: string): string }): Promise<{ ok: true; rows: RowFile[] } | { ok: false; reason: string }> {
  const base = result.base;
  const last = result.commits?.at(-1);
  if (!base || !last) return { ok: false, reason: "This change can't be undone from here; use Restore on each page in History." };
  const rows: RowFile[] = [];
  for (const f of result.files ?? []) {
    if (f.outcome !== "landed") continue;
    const before = await read.text(base, f.path);
    const wrote = await read.text(last, f.path);
    if (before === wrote) continue;
    rows.push({ path: f.path, baseVersion: wrote === null ? null : read.version(wrote), text: before, restoreOf: base });
  }
  return rows.length ? { ok: true, rows } : { ok: false, reason: "Nothing of this change is left to undo." };
}

/**
 * Discard the draft, or leave some files out of it ("Leave this file out", owner Q3): those entries go, the relay is
 * told to put the files back as they were in its working copy, and the assistant hears of it with the next message.
 * By compare-and-set, so a hand-in arriving meanwhile is never lost (a few tries).
 */
export async function discardFromDraft(sql: SqlClient, i: { conversationId: string; userId: string; paths?: readonly string[] }): Promise<{ ok: true; left: number; draftId: string | null } | { ok: false; status: number; message: string }> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const paths = i.paths ? [...new Set(i.paths.map((p) => { try { return normalizePath(p); } catch { return null; } }))] : null;
  if (paths && paths.some((p) => p === null)) return { ok: false, status: 400, message: "That isn't a file of this course." };
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = (await sql.query<{ id: string; payload: unknown; at: string; package_id: string }>(
      `select id, pending_payload as payload, updated_at::text as at, package_id from public.agent_changesets where conversation_id = $1 and status = 'draft' and invoker_id = $2::uuid`,
      [m.conv.id, i.userId])).rows[0];
    if (!cur) return { ok: true, left: 0, draftId: null };
    const d = readDraft(cur.payload);
    const next = paths ? withoutPaths(d, paths as string[]) : emptyDraft();
    const gone = draftEmpty(next);
    const r = await sql.query<{ id: string }>(
      gone
        ? `update public.agent_changesets set status = 'discarded', pending_payload = null, pending_paths = null, files = 0, updated_at = clock_timestamp() where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id`
        : `update public.agent_changesets set pending_payload = $3::text::jsonb, pending_paths = $4, files = $5, updated_at = clock_timestamp() where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id`,
      gone ? [cur.id, cur.at] : [cur.id, cur.at, JSON.stringify(next), draftPaths(next), draftPaths(next).length]);
    if (!r.rows.length) continue;
    const out = paths ?? draftPaths(d);
    if (m.conv.state !== "ended") {
      await sql.query(`insert into public.agent_conversation_inbox (conversation_id, kind, payload) values ($1, 'revert', $2::text::jsonb)`, [m.conv.id, JSON.stringify(paths ? { paths } : {})]);
      const who = await nameOf(sql, i.userId);
      const note = paths ? `${who} left out ${out.join(", ")}: those files are back as they were; don't change them again unless asked` : `${who} discarded your unsaved changes: the files are back as they were`;
      await sql.query(`update public.agent_conversations set pending_note = left(coalesce(pending_note || '; ', '') || $2, 4000) where id = $1`, [m.conv.id, note]);
    }
    if (gone) await settleUnsavedItem(sql, cur.package_id, cur.id);
    return { ok: true, left: gone ? 0 : draftPaths(next).length, draftId: gone ? null : cur.id };
  }
  return { ok: false, status: 409, message: "The assistant changed the files meanwhile; please try again." };
}
