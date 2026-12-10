/**
 * The sync entry point (workspace v3, write path §2; queue-and-jobs §2.2):
 * check the caller's role and every path with the one permission matrix,
 * then insert one queue row with the service role. Fast, no GitHub calls.
 * The web server wraps this with the verified session (actor = the signed-in
 * user, never a body field) and the admin SQL client.
 */

import { can, editActionForPath, normalizePath, sha256Hex, type Role } from "@alembic/package-contract";
import type { RowFile } from "./course-committer";
import type { SqlClient } from "./sql-queue-store";
import { isCompactedStub } from "./queue-retention";

export const MAX_SYNC_FILES = 50;
/**
 * A change may hold more entries when the rest carry no bytes (file-drive-v3 D7): moves by blob and deletes, so moving
 * or deleting a folder of up to 500 files is ONE change (one commit, one History entry). At most `MAX_SYNC_FILES` of
 * them carry text or a new file.
 */
export const MAX_SYNC_TREE_ENTRIES = 1000;
export const MAX_SYNC_BYTES = 2_000_000;

/** Does this entry carry bytes (text, or a new file)? A move without new text and a delete carry none. */
export const carriesBytes = (f: RowFile): boolean => f.text !== null || !!f.blob;

export class SyncRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "SyncRefused";
  }
}

export interface SyncInput {
  /** The verified signed-in user (from the session, never the request body). */
  actorId: string;
  packageId: string;
  /** A UUID made by the client for this sync; repeats return the same row. */
  syncId: string;
  files: RowFile[];
  fromOpenEditor: boolean;
  kind?: "sync" | "restore";
  /** History's line for this change (e.g. an accepted suggestion, credited); one line, cleaned by the committer. */
  summary?: string;
  /** History's line when the change is kept as the other version instead (Both changed). */
  keptSummary?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The queue row's key for a sync (queue_insert prefixes the kind): what "did my sync arrive?" looks up. */
export const syncQueueKey = (syncId: string): string => `sync:${syncId}`;

export async function enqueueSync(sql: SqlClient, i: SyncInput): Promise<{ writeId: string; status: "queued" }> {
  if (!UUID.test(i.syncId)) throw new SyncRefused("bad sync id");
  if (i.files.length === 0 || i.files.length > MAX_SYNC_TREE_ENTRIES || i.files.filter(carriesBytes).length > MAX_SYNC_FILES) throw new SyncRefused("too many or no files");
  const bytes = i.files.reduce((n, f) => n + (f.text?.length ?? 0), 0);
  if (bytes > MAX_SYNC_BYTES) throw new SyncRefused("change too large");
  const { rows } = await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2) as r`, [i.packageId, i.actorId]);
  const role = (rows[0]?.r ?? "none") as Role;
  if (role === "none") throw new SyncRefused("not a member of this course");
  for (const f of i.files) {
    try {
      normalizePath(f.path);
    } catch {
      throw new SyncRefused(`invalid path ${JSON.stringify(f.path)}`);
    }
    const action = editActionForPath(f.path);
    if (action === null || !can(role, action, { path: f.path, actorId: i.actorId })) throw new SyncRefused(`not allowed to change ${f.path}`);
    if (f.baseVersion !== null && !/^[0-9a-f]{64}$/.test(f.baseVersion)) throw new SyncRefused("bad base version");
  }
  const { rows: ins } = await sql.query<{ id: string }>(
    `select public.queue_insert($1, $2, $3, $4::text::jsonb, $5) as id`,
    [i.packageId, i.kind ?? "sync", i.syncId, JSON.stringify({ files: i.files, fromOpenEditor: i.fromOpenEditor, ...(i.summary ? { summary: i.summary.slice(0, 200) } : {}), ...(i.keptSummary ? { keptSummary: i.keptSummary.slice(0, 200) } : {}) }), i.actorId],
  );
  return { writeId: ins[0]!.id, status: "queued" };
}

/**
 * The version of a page the course holds because of this person's own sync, when it holds exactly the text they sent
 * (null otherwise, or not known yet). An open editor edits on from it at once, without waiting for the version to come
 * back to it as a live update: Save now right after a save landed was sent from the version before that save, and the
 * course kept both versions of one person's own text (2026-11-12 hands-on check). `landed` (and a replay) holds the
 * text as sent; for a Both-changed outcome only `onTop` (the version recorded at the row's commit) says whether the
 * text sent is the one on top. `commit`: the commit that holds it.
 */
export async function ownLandedVersion(
  row: { status: string; payload: { files?: Array<{ path: string; text?: string | null; version?: string }> } | null; result: { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | null },
  path: string,
  onTop?: (version: string, commit: string) => Promise<boolean>,
): Promise<{ version: string; commit: string | null; both?: true } | null> {
  if (row.status !== "done") return null;
  const sent = row.payload?.files?.find((f) => f.path === path);
  if (!sent) return null;
  // A row compacted after it finished (migration 0104) keeps the sha256 of each text sent instead of the text.
  const kept = isCompactedStub(row.payload) && typeof sent.version === "string" && /^[0-9a-f]{64}$/.test(sent.version) ? sent.version : null;
  if (typeof sent.text !== "string" && kept === null) return null;
  const outcome = row.result?.files?.find((f) => f.path === path)?.outcome;
  const commit = row.result?.at ?? row.result?.head ?? null;
  const version = typeof sent.text === "string" ? await sha256Hex(sent.text) : kept!;
  if (outcome === "landed") return { version, commit };
  // On top of a version someone else made meanwhile (a co-author's, a restore or Undo in History): the editor says the
  // other one is kept too (assistant-sessions-v3 §22.6 #1), never just "Saved".
  if (outcome === "both-changed" && commit && onTop && (await onTop(version, commit))) return { version, commit, both: true };
  return null;
}
