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
import { createHash } from "node:crypto";
import type { CourseOp } from "./course-ops";
import type { RowFile } from "./course-committer";
import type { SqlClient } from "./sql-queue-store";
import { isRecordsPath, normalizePath } from "@alembic/package-contract";
import { nameOf, newDraftId, ownConversation, settleUnsavedItem } from "./agent-conversations";
import { HANDIN_LIMITS } from "./agent-api";

const textVersion = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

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

/**
 * The most a draft holds and takes (a changeset's own limits, the same as a hand-in's together). Phase 4 attack round
 * (M1): at most 120 hand-ins into the draft an hour (the relay sets files aside at most every 30 s during a reply and
 * once at its end; a refused set-aside is sent again later, never lost) and at most 10 MB of draft (its JSON), well
 * under the column's 50 MB, so a looping script can't make every fold rewrite tens of megabytes.
 */
export const DRAFT_LIMITS = { files: 250, updatesPerHour: 120, bytes: 10 * 1024 * 1024 } as const;

export const emptyDraft = (): DraftPayload => ({ v: 1, files: [], appends: [], courseOps: [] });

export function readDraft(raw: unknown): DraftPayload {
  const o = raw && typeof raw === "object" ? (raw as Partial<DraftPayload>) : {};
  return { v: 1, files: Array.isArray(o.files) ? o.files : [], appends: Array.isArray(o.appends) ? o.appends : [], courseOps: Array.isArray(o.courseOps) ? o.courseOps : [] };
}

/**
 * A kept change's new base for one file (assistant-sessions-v3 §6, §20): the file's text landed exactly as kept, so
 * whatever the working copy writes over it next is made from `to` (the kept version; null: the Keep removed the file),
 * not from `from` (the version the assistant first read). Applied to draft entries until the relay says its working
 * copy took the kept version (the `kept` item's `applied`), in the order the Keeps landed.
 */
export interface KeptRebase { path: string; from: string | null; to: string | null }

/** An entry made over `from` is made over `to` now; only text entries (a figure's or a move's base is its blob). */
export function rebased(f: RowFile, rebases: readonly KeptRebase[]): RowFile {
  if (f.blob || f.movedFrom || !rebases.length) return f;
  let base = f.baseVersion;
  for (const r of rebases) if (r.path === f.path && r.from === base) base = r.to;
  return base === f.baseVersion ? f : { ...f, baseVersion: base };
}

/** An entry that changes nothing: its text is its base's (e.g. the kept text again, or a file put back as it was). */
const noChange = (f: RowFile) => !f.blob && !f.movedFrom && f.text !== null && f.baseVersion !== null && textVersion(f.text) === f.baseVersion;

/**
 * Fold a hand-in into the draft: a path's newest content wins, over the base it FIRST had in this draft (the version the
 * person compares against, and the committer's merge base at Keep). Appends to the same log made from the same
 * version join; from a newer version, the newer replaces them. Course operations add up (deduplicated).
 * `rebases` (a Keep landed meanwhile, §20): entries, old and new, made over a kept file's earlier version are made over
 * the kept version; an entry that then changes nothing leaves the draft (the kept file is no longer a draft).
 */
export function mergeIntoDraft(d: DraftPayload, add: { files: readonly RowFile[]; appends: readonly DraftAppend[]; courseOps: readonly CourseOp[] }, rebases: readonly KeptRebase[] = []): DraftPayload {
  const files = new Map(d.files.map((f) => [f.path, rebased(f, rebases)]));
  for (const raw of add.files) {
    const f = rebased(raw, rebases);
    const was = files.get(f.path);
    files.set(f.path, was ? { ...f, baseVersion: was.baseVersion, ...(was.baseBlob !== undefined ? { baseBlob: was.baseBlob } : {}) } : f);
  }
  for (const [path, f] of files) if (noChange(f)) files.delete(path);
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

/** The draft with a landed Keep's new bases (no entry is dropped: what the person is shown stays as it is). */
const rebasedDraft = (d: DraftPayload, rebases: readonly KeptRebase[]): DraftPayload => (rebases.length ? { ...d, files: d.files.map((f) => rebased(f, rebases)) } : d);

/** The paths a draft changes (each once), for the tray, the count and the revert. */
export const draftPaths = (d: DraftPayload): string[] => [...new Set([...d.files.map((f) => f.path), ...d.appends.map((a) => a.path)])];
export const draftEmpty = (d: DraftPayload) => d.files.length === 0 && d.appends.length === 0 && d.courseOps.length === 0;
/** The paths a revert of these draft entries puts back in the working copy: each entry's path, and where a move came from. */
export const revertPathsOf = (d: DraftPayload): string[] => [...new Set([...d.files.flatMap((f) => (f.movedFrom ? [f.path, f.movedFrom] : [f.path])), ...d.appends.map((a) => a.path)])];

/** One `revert` inbox item holds at most this many paths and bytes (the relay reads 250 a item; the inbox row 64 KiB). */
export const REVERT_ITEM = { paths: 250, bytes: 60 * 1024 } as const;
/**
 * A list of paths to revert as `revert` items' payloads (phase 4 attack round L3): split into as many items as needed,
 * each within REVERT_ITEM, and never `{}` (the relay reads a revert without paths as "everything changed here", which
 * would put back files whose Keep is on its way to the course). A path longer than an item can hold is left out.
 */
export function revertItems(paths: readonly string[]): Array<{ paths: string[] }> {
  const out: Array<{ paths: string[] }> = [];
  let cur: string[] = [];
  let bytes = 12;
  for (const p of paths) {
    const n = Buffer.byteLength(JSON.stringify(p), "utf8") + 1;
    if (n + 12 > REVERT_ITEM.bytes) continue;
    if (cur.length && (cur.length >= REVERT_ITEM.paths || bytes + n > REVERT_ITEM.bytes)) { out.push({ paths: cur }); cur = []; bytes = 12; }
    cur.push(p);
    bytes += n;
  }
  if (cur.length) out.push({ paths: cur });
  return out;
}

/**
 * Fold entries into the conversation's draft (creating it when there is none), by compare-and-set on the row's
 * `updated_at` so a Keep or Discard meanwhile is never overwritten (a few tries, then the caller says "try again").
 * The stamp goes back as text (`$n::text::timestamptz`): a parameter typed timestamptz is serialised by postgres.js
 * through a JS Date, which drops the microseconds, so the compare never matched on the server (found live on testing).
 * A Keep that landed since (§20) is noted first, and its new bases apply to the draft's entries and to these.
 */
export async function saveToDraft(sql: SqlClient, c: { conversationId: string; packageId: string; jobId: string; invokerId: string }, add: Parameters<typeof mergeIntoDraft>[1], opts: FoldOpts = {}): Promise<{ ok: true; draftId: string | null; files: number } | { ok: false; reason: string }> {
  await noteKept(sql, c.conversationId);
  return foldDraft(sql, c, add, await keptRebases(sql, c.conversationId), opts);
}

/**
 * `openProposals`: the assistant's proposals (course operations) already waiting for the owner or deputy from this
 * conversation; with the draft's own they stay within the hand-in's bound (phase 4 attack round L2).
 */
export interface FoldOpts { openProposals?: number }

async function foldDraft(sql: SqlClient, c: { conversationId: string; packageId: string; jobId: string; invokerId: string }, add: Parameters<typeof mergeIntoDraft>[1], rebases: readonly KeptRebase[], opts: FoldOpts = {}): Promise<{ ok: true; draftId: string | null; files: number } | { ok: false; reason: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = (await sql.query<{ id: string; payload: unknown; at: string }>(
      `select id, pending_payload as payload, updated_at::text as at from public.agent_changesets where conversation_id = $1 and status = 'draft'`, [c.conversationId])).rows[0];
    const was = readDraft(cur?.payload);
    const next = mergeIntoDraft(was, add, rebases);
    const files = draftPaths(next).length;
    if (next.files.length > DRAFT_LIMITS.files) return { ok: false, reason: `a draft holds at most ${DRAFT_LIMITS.files} files; ask the person to keep or discard first` };
    if (next.courseOps.length > was.courseOps.length && (opts.openProposals ?? 0) + next.courseOps.length > HANDIN_LIMITS.openProposals) {
      return { ok: false, reason: "too many proposals are waiting for the owner; wait for them to be decided" };
    }
    const json = JSON.stringify(next);
    if (Buffer.byteLength(json, "utf8") > DRAFT_LIMITS.bytes && Buffer.byteLength(json, "utf8") > Buffer.byteLength(JSON.stringify(was), "utf8")) {
      return { ok: false, reason: "the draft is too large (over 10 MB); ask the person to keep or discard first" };
    }
    try {
      if (!cur) {
        // Nothing left to set aside (every entry was the kept text again): no draft.
        if (draftEmpty(next)) return { ok: true, draftId: null, files: 0 };
        const id = newDraftId();
        const r = await sql.query<{ id: string }>(
          `insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, conversation_id, pending_payload, pending_paths)
           values ($1, $2, $3, $4::uuid, 'draft', $5, $6, $7::text::jsonb, $8) returning id`,
          [id, c.packageId, c.jobId, c.invokerId, files, c.conversationId, json, draftPaths(next)]);
        return { ok: true, draftId: r.rows[0]!.id, files };
      }
      if (JSON.stringify(next) === JSON.stringify(was)) return { ok: true, draftId: cur.id, files };
      // A Keep took every file of it (the kept text again): the draft goes, as after a Discard.
      const gone = draftEmpty(next);
      const r = await sql.query<{ id: string; package_id: string }>(
        gone
          ? `update public.agent_changesets set status = 'discarded', reason = 'kept meanwhile', pending_payload = null, pending_paths = null, files = 0, updated_at = clock_timestamp()
              where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id, package_id`
          : `update public.agent_changesets set pending_payload = $3::text::jsonb, pending_paths = $4, files = $5, updated_at = clock_timestamp()
              where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id, package_id`,
        gone ? [cur.id, cur.at] : [cur.id, cur.at, json, draftPaths(next), files]);
      if (r.rows.length) {
        if (gone) await settleUnsavedItem(sql, r.rows[0]!.package_id, cur.id);
        return { ok: true, draftId: gone ? null : cur.id, files };
      }
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "23514") return { ok: false, reason: "the draft is too large; ask the person to keep or discard first" };
      if (code !== "23505") throw e;
    }
  }
  return { ok: false, reason: "the draft changed meanwhile; hand it in again" };
}

// ---------------------------------------------------------------------------------------------------------------
// A Keep landing (§20; found live on testing, §19.3 #4): the working copy's base moves to the kept versions.
// ---------------------------------------------------------------------------------------------------------------

/** One file of a `kept` item for the relay: its path, what became of it, and the version kept (hashes, never text). */
export interface KeptFile {
  path: string;
  /** The committer's outcome (`landed`, `combined`, `both-changed`, …); `refused` for every file of a refused Keep. */
  outcome: string;
  /** text: the kept text's version; blob: a picture's blob id; deleted: the Keep removed it. */
  kind: "text" | "blob" | "deleted" | "other";
  /** The version the draft was made over (the assistant's first read); null: a file it created. */
  from: string | null;
  version?: string;
  blob?: string;
}
/** The `kept` inbox item's payload (in parts of at most `KEPT_PART_BYTES`). */
export interface KeptItem { changesetId: string; key: string; part: number; status: "done" | "refused"; commit: string | null; files: KeptFile[] }
export const KEPT_PART_BYTES = 48 * 1024;

/**
 * Notice the conversation's Keeps whose changeset the committer has finished (done, or refused/failed) and tell the
 * relay: one `kept` inbox item each (in parts; once, by its unique key), then the current draft's entries made over a
 * kept file's earlier version move to the kept version. Called by every inbox poll, before a message is handed out,
 * before a hand-in is folded and before Keep or Discard, so the relay always reads a Keep before anything after it.
 * Returns the number of items added.
 */
export async function noteKept(sql: SqlClient, conversationId: string): Promise<number> {
  const { rows } = await sql.query<{ id: string; q_status: string; result: { commits?: string[]; head?: string; files?: Array<{ path: string; outcome: string }> } | null; files: Array<{ path: string; from: string | null; version: string | null; deleted: boolean; blob: string | null; moved: boolean }> | null }>(
    `select ch.id, q.status as q_status, q.result,
            (select coalesce(jsonb_agg(jsonb_build_object(
                'path', f ->> 'path', 'from', f ->> 'baseVersion',
                'version', case when jsonb_typeof(f -> 'text') = 'string' then encode(sha256(convert_to(f ->> 'text', 'UTF8')), 'hex') end,
                'deleted', coalesce(jsonb_typeof(f -> 'text'), 'null') = 'null' and f -> 'blob' is null and f -> 'movedFrom' is null,
                'blob', f -> 'blob' ->> 'sha', 'moved', f -> 'movedFrom' is not null)), '[]'::jsonb)
               from jsonb_array_elements(case when jsonb_typeof(q.payload -> 'files') = 'array' then q.payload -> 'files' else '[]'::jsonb end) f) as files
       from public.agent_changesets ch join public.write_queue q on q.id = ch.queue_row_id
      where ch.conversation_id = $1 and q.kind = 'changeset' and q.status in ('done', 'refused', 'failed', 'bounced')
        and not exists (select 1 from public.agent_conversation_inbox x where x.conversation_id = $1 and x.kind = 'kept' and x.payload ->> 'changesetId' = ch.id)
      order by q.finished_at nulls last, ch.id limit 10`, [conversationId]);
  if (!rows.length) return 0;
  let added = 0;
  for (const r of rows) {
    const done = r.q_status === "done";
    const outcome = new Map((r.result?.files ?? []).map((f) => [f.path, f.outcome]));
    const files: KeptFile[] = (r.files ?? []).map((f) => {
      const kind: KeptFile["kind"] = f.moved ? "other" : f.blob ? "blob" : f.deleted ? "deleted" : f.version ? "text" : "other";
      return {
        path: f.path, outcome: done ? (outcome.get(f.path) ?? "unknown") : "refused", kind, from: f.from ?? null,
        ...(kind === "text" && f.version ? { version: f.version } : {}), ...(kind === "blob" && f.blob ? { blob: f.blob } : {}),
      };
    });
    const commit = (done ? (r.result?.commits?.at(-1) ?? r.result?.head) : null) ?? null;
    // Parts within the inbox's 64 KiB a row.
    const parts: KeptFile[][] = [[]];
    let bytes = 0;
    for (const f of files) {
      const n = Buffer.byteLength(JSON.stringify(f), "utf8") + 1;
      if (bytes + n > KEPT_PART_BYTES && parts.at(-1)!.length) { parts.push([]); bytes = 0; }
      parts.at(-1)!.push(f);
      bytes += n;
    }
    for (const [k, part] of parts.entries()) {
      const item: KeptItem = { changesetId: r.id, key: `${r.id}:${k}`, part: k, status: done ? "done" : "refused", commit, files: part };
      const ins = await sql.query<{ id: string }>(
        `insert into public.agent_conversation_inbox (conversation_id, kind, payload) values ($1, 'kept', $2::text::jsonb)
         on conflict do nothing returning id::text`, [conversationId, JSON.stringify(item)]);
      added += ins.rows.length;
    }
  }
  // The draft's entries made over a kept file's earlier version are made over the kept version now.
  if (added) {
    const owner = (await sql.query<{ package_id: string; job_id: string; invoker_id: string }>(
      `select package_id, job_id, invoker_id::text as invoker_id from public.agent_changesets where conversation_id = $1 and status = 'draft'`, [conversationId])).rows[0];
    if (owner) await foldDraft(sql, { conversationId, packageId: owner.package_id, jobId: owner.job_id, invokerId: owner.invoker_id }, { files: [], appends: [], courseOps: [] }, await keptRebases(sql, conversationId));
  }
  return added;
}

/** The new bases of the Keeps the relay hasn't applied yet, in the order they landed (text files kept exactly). */
export async function keptRebases(sql: SqlClient, conversationId: string): Promise<KeptRebase[]> {
  const { rows } = await sql.query<{ payload: KeptItem }>(
    `select payload from public.agent_conversation_inbox where conversation_id = $1 and kind = 'kept' and not (payload ? 'applied') order by id`, [conversationId]);
  const out: KeptRebase[] = [];
  for (const r of rows) {
    if (r.payload.status !== "done" || !Array.isArray(r.payload.files)) continue;
    for (const f of r.payload.files) {
      if (f.outcome !== "landed") continue;
      if (f.kind === "text" && f.version) out.push({ path: f.path, from: f.from, to: f.version });
      else if (f.kind === "deleted") out.push({ path: f.path, from: f.from, to: null });
    }
  }
  return out;
}

/** The relay applied these `kept` items (its working copy took the kept versions): their new bases are its own now. */
export async function keptApplied(sql: SqlClient, conversationId: string, ids: readonly number[]): Promise<void> {
  if (!ids.length) return;
  await sql.query(`update public.agent_conversation_inbox set payload = payload || '{"applied": true}'::jsonb
                    where conversation_id = $1 and kind = 'kept' and id = any($2::bigint[]) and not (payload ? 'applied')`, [conversationId, ids.slice(0, 50)]);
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
    // Records are append-only (§6, K1.52): undo never rewrites the type package's records; it is the type package's.
    if (isRecordsPath(f.path)) continue;
    const before = await read.text(base, f.path);
    const wrote = await read.text(last, f.path);
    if (before === wrote) continue;
    rows.push({ path: f.path, baseVersion: wrote === null ? null : read.version(wrote), text: before, restoreOf: base });
  }
  return rows.length ? { ok: true, rows } : { ok: false, reason: "Nothing of this change is left to undo." };
}

/** Leave out and Discard wait for the reply being written (phase 4 attack round L4): its next set-aside would undo them. */
export const AFTER_THIS_REPLY = "The assistant is still writing this reply: you can leave files out or discard after it ends.";

/**
 * Discard the draft, or leave some files out of it ("Leave this file out", owner Q3): those entries go, the relay is
 * told to put the files back as they were in its working copy, and the assistant hears of it with the next message.
 * By compare-and-set, so a hand-in arriving meanwhile is never lost (a few tries).
 *
 * Phase 4 attack round: not while a reply is being written (L4: 409, "after this reply"; the relay reverts only between
 * turns, and the reply's next set-aside would put the file back in the draft); only the draft's own files are put back
 * (L3: a path the draft doesn't hold is never reverted, so a Keep on its way or a file the person didn't see is left
 * alone), in as many revert items as the list needs, never an empty one (`{}` reads as "everything").
 */
export async function discardFromDraft(sql: SqlClient, i: { conversationId: string; userId: string; paths?: readonly string[] }): Promise<{ ok: true; left: number; draftId: string | null } | { ok: false; status: number; message: string }> {
  const m = await ownConversation(sql, i.conversationId, i.userId);
  if (!m.ok) return m;
  const paths = i.paths ? [...new Set(i.paths.map((p) => { try { return normalizePath(p); } catch { return null; } }))] : null;
  if (paths && paths.some((p) => p === null)) return { ok: false, status: 400, message: "That isn't a file of this course." };
  const live = m.conv.state !== "ended";
  if (live) {
    const working = (await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_turns where conversation_id = $1 and status = 'working'`, [m.conv.id])).rows[0]?.n ?? 0;
    if (working > 0) return { ok: false, status: 409, message: AFTER_THIS_REPLY };
    // A Keep that landed is read by the relay before this revert (its files are the course's now, not drafts).
    await noteKept(sql, m.conv.id);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = (await sql.query<{ id: string; payload: unknown; at: string; package_id: string }>(
      `select id, pending_payload as payload, updated_at::text as at, package_id from public.agent_changesets where conversation_id = $1 and status = 'draft' and invoker_id = $2::uuid`,
      [m.conv.id, i.userId])).rows[0];
    if (!cur) return { ok: true, left: 0, draftId: null };
    const d = rebasedDraft(readDraft(cur.payload), live ? await keptRebases(sql, m.conv.id) : []);
    const next = paths ? withoutPaths(d, paths as string[]) : emptyDraft();
    // What actually leaves the draft (a path it doesn't hold leaves nothing, and nothing is put back for it).
    const kept = new Set(revertPathsOf(next));
    const out = revertPathsOf(d).filter((p) => !kept.has(p));
    if (!out.length && JSON.stringify(next) === JSON.stringify(d)) return { ok: true, left: draftPaths(d).length, draftId: cur.id };
    const gone = draftEmpty(next);
    const r = await sql.query<{ id: string }>(
      gone
        // Discarded: the text goes, the paths stay (only paths: what became of the changes, for Continue's recap, §22.5).
        ? `update public.agent_changesets set status = 'discarded', pending_payload = null, files = 0, updated_at = clock_timestamp() where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id`
        : `update public.agent_changesets set pending_payload = $3::text::jsonb, pending_paths = $4, files = $5, updated_at = clock_timestamp() where id = $1 and status = 'draft' and updated_at = $2::text::timestamptz returning id`,
      gone ? [cur.id, cur.at] : [cur.id, cur.at, JSON.stringify(next), draftPaths(next), draftPaths(next).length]);
    if (!r.rows.length) continue;
    if (live && (out.length || !paths)) {
      // Exactly the files the draft held (never "everything changed here"): a file whose Keep is still on its way to
      // the course is no draft, and must not be put back (§20).
      for (const item of revertItems(out)) {
        // `why`: left out or discarded (the relay reads only `paths`; Continue's recap reads both, §22.5).
        await sql.query(`insert into public.agent_conversation_inbox (conversation_id, kind, payload) values ($1, 'revert', $2::text::jsonb)`, [m.conv.id, JSON.stringify({ ...item, why: paths ? "left-out" : "discarded" })]);
      }
      const who = await nameOf(sql, i.userId);
      const named = out.length > 20 ? `${out.slice(0, 20).join(", ")} and ${out.length - 20} more` : out.join(", ");
      const note = paths ? `${who} left out ${named}: those files are back as they were; don't change them again unless asked` : `${who} discarded your unsaved changes: the files are back as they were`;
      await sql.query(`update public.agent_conversations set pending_note = left(coalesce(pending_note || '; ', '') || $2, 4000) where id = $1`, [m.conv.id, note]);
    }
    if (gone) await settleUnsavedItem(sql, cur.package_id, cur.id);
    return { ok: true, left: gone ? 0 : draftPaths(next).length, draftId: gone ? null : cur.id };
  }
  return { ok: false, status: 409, message: "The assistant changed the files meanwhile; please try again." };
}
