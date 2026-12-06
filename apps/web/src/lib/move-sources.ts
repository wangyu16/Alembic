/**
 * "Move my sources to Private → Files" (owner 2026-12-05: the per-person Sources page is retired; all private files in
 * one place). One person's own rows of the old `sources` table go into the course's private part:
 *
 * - each stored file → `private/files/Sources/<safe name>`, through the private files' own store path
 *   (`storePrivateFile`: the checks, the blob, the ledger, the queued change), never a parallel one;
 * - their links and book descriptions → one private page, "Links and books", through the one write path;
 * - then each row is marked removed (never deleted; its stored file is left as it is).
 *
 * Idempotent and safe to re-run: a row is marked removed only after its content is in (or on its way into) the course;
 * a file whose bytes are already in Sources (same version) isn't added again; a link or book already on the page (its
 * marker) isn't written again, and the page's change has a key made from what it holds, so pressing twice queues it
 * once. A file too large for a private file, or one that can't be read, stays on the old list, and the person is told.
 * Mechanism only: nothing here reads a file to decide anything (its bytes are only copied).
 */
import { createHash } from "node:crypto";
import type { SqlClient } from "@alembic/package-ops";

/** The folder the moved files go to. */
export const MOVED_SOURCES_FOLDER = "Sources";
/** The private page the links and books go to. */
export const LINKS_PAGE_TITLE = "Links and books";

export interface OldSourceRow {
  id: string;
  title: string;
  kind: "file" | "link" | "book-description";
  rights_note: string;
  storage_key: string | null;
  size_bytes: number | string | null;
  created_at: string | Date;
}

export interface MoveSourcesDeps {
  sql: SqlClient;
  /** The largest private file, in bytes. */
  limitBytes: number;
  /** A stored file's bytes and its file name (with its ending), or null when it can't be read now. */
  readFile(row: OldSourceRow): Promise<{ bytes: Uint8Array; name: string } | null>;
  /** The git blob id of these bytes (what the course and the upload ledger know a file's version by). */
  blobSha(bytes: Uint8Array): string;
  /** Into private/files/Sources/ through the private files' store path. */
  storeFile(i: { name: string; folder: string; bytes: Uint8Array }): Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  /** The course's private files now (path and version), or null when the course can't be read. */
  privateFiles(): Promise<Array<{ path: string; sha: string }> | null>;
  /** Where the "Links and books" page is (the course type's private place for pages). */
  pagePath: string;
  /** The page's text now (null: there is none), or throws when it can't be read. */
  readPage(path: string): Promise<string | null>;
  /** A new page's starting text (its header and title). */
  newPageText(title: string): string;
  /** Queue the page's change (base: the version it was read at, null for a new page) and wait a little for it. */
  writePage(i: { path: string; text: string; baseVersion: string | null; syncId: string }): Promise<{ state: "done" | "waiting" } | { state: "refused"; why: string }>;
  /** After a row is marked removed: the course's mirror of it (as removing a source does). Failures are ignored. */
  mirror?(id: string): Promise<unknown>;
}

export interface MoveSourcesResult {
  /** Files now in private/files/Sources/ (or already there). */
  files: number;
  /** Links and books now on the page. */
  notes: number;
  /** Files left on the old list: too large for a private file. */
  tooLarge: string[];
  /** Files or notes left on the old list for now (can't be read or stored, or the page refused): try again. */
  failed: string[];
  /** The page's change is still on its way: the links and books are marked once it lands (press again). */
  waiting: boolean;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/** A UUID made from a text (the same text: the same key, so the same change is queued once). */
function uuidOf(s: string): string {
  const h = sha256(s);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The marker a moved link or book carries on the page (so it is never written twice). */
export const noteMarker = (id: string) => `<!-- alembic-source:${id} -->`;

const LINK_AT_END = /(?:^|\s—\s)(https?:\/\/\S+)$/;
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
/** Markdown-safe inline text (no link or emphasis syntax breaking out of the line). */
const inline = (s: string) => oneLine(s).replace(/([\\`*_[\]<>|])/g, "\\$1");

/** One link or book as page text: its marker, then one list item (a note, if any, indented under it). */
export function noteEntry(r: Pick<OldSourceRow, "id" | "title" | "kind" | "rights_note" | "created_at">): string {
  const day = new Date(r.created_at).toISOString().slice(0, 10);
  let item: string;
  if (r.kind === "link") {
    const address = LINK_AT_END.exec(r.title)?.[1] ?? null;
    const name = address ? r.title.slice(0, r.title.length - address.length).replace(/\s—\s$/, "") : r.title;
    item = address ? `- [${inline(name || address)}](<${address.replace(/[<>\s]/g, "")}>) (link, added ${day})` : `- ${inline(name)} (link, added ${day})`;
  } else {
    item = `- ${inline(r.title)} (book, added ${day})`;
  }
  const note = r.rights_note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim();
  const noteLines = note ? `\n${note.split(/\r?\n/).map((l) => `  ${l.trim() ? inline(l) : ""}`.trimEnd()).join("\n")}` : "";
  return `${noteMarker(r.id)}\n${item}${noteLines}\n`;
}

async function markRemoved(deps: MoveSourcesDeps, packageId: string, actorId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await deps.sql.query(`update public.sources set removed_at = now() where package_id = $1 and uploader_id = $2::uuid and id = any($3::text[]) and removed_at is null`, [packageId, actorId, ids]);
  for (const id of ids) await deps.mirror?.(id).catch(() => null);
}

/** The person's own rows not yet removed, oldest first. */
export async function mySourceRows(sql: SqlClient, packageId: string, actorId: string): Promise<OldSourceRow[]> {
  const { rows } = await sql.query<OldSourceRow>(
    `select id, title, kind, rights_note, storage_key, size_bytes, created_at from public.sources where package_id = $1 and uploader_id = $2::uuid and removed_at is null order by created_at, id`,
    [packageId, actorId]);
  return rows;
}

export async function moveMySources(deps: MoveSourcesDeps, i: { packageId: string; actorId: string }): Promise<MoveSourcesResult> {
  const out: MoveSourcesResult = { files: 0, notes: 0, tooLarge: [], failed: [], waiting: false };
  const rows = await mySourceRows(deps.sql, i.packageId, i.actorId);
  const files = rows.filter((r) => r.kind === "file");
  const notes = rows.filter((r) => r.kind !== "file");

  if (files.length) {
    // What is already in Sources (the course now, and files added in the last hour that may not have landed yet).
    const prefix = `private/files/${MOVED_SOURCES_FOLDER}/`;
    const now = await deps.privateFiles();
    const { rows: recent } = await deps.sql.query<{ sha: string }>(
      `select sha from public.course_blobs where package_id = $1 and kind = 'file' and path like $2 and created_at > now() - interval '1 hour'`,
      [i.packageId, `${prefix}%`]);
    const there = new Set([...(now ?? []).filter((f) => f.path.startsWith(prefix)).map((f) => f.sha), ...recent.map((r) => r.sha)]);
    for (const r of files) {
      if (r.size_bytes !== null && Number(r.size_bytes) > deps.limitBytes) { out.tooLarge.push(r.title); continue; }
      const got = await deps.readFile(r).catch(() => null);
      if (!got) { out.failed.push(r.title); continue; }
      if (got.bytes.length > deps.limitBytes) { out.tooLarge.push(r.title); continue; }
      const sha = deps.blobSha(got.bytes);
      if (!there.has(sha)) {
        const stored = await deps.storeFile({ name: got.name, folder: MOVED_SOURCES_FOLDER, bytes: got.bytes }).catch(() => ({ ok: false as const, message: "" }));
        if (!stored.ok) { out.failed.push(r.title); continue; }
        there.add(sha);
      }
      await markRemoved(deps, i.packageId, i.actorId, [r.id]);
      out.files++;
    }
  }

  if (notes.length) {
    let current: string | null;
    try { current = await deps.readPage(deps.pagePath); } catch { out.failed.push(...notes.map((n) => n.title)); return out; }
    const onPage = notes.filter((n) => current?.includes(noteMarker(n.id)));
    const toWrite = notes.filter((n) => !onPage.includes(n));
    if (onPage.length) { await markRemoved(deps, i.packageId, i.actorId, onPage.map((n) => n.id)); out.notes += onPage.length; }
    if (toWrite.length) {
      const before = current ?? deps.newPageText(LINKS_PAGE_TITLE);
      const text = `${before.replace(/\s*$/, "")}\n\n${toWrite.map(noteEntry).join("\n")}`;
      const baseVersion = current === null ? null : sha256(current);
      const syncId = uuidOf(`move-sources\u0000${i.packageId}\u0000${i.actorId}\u0000${deps.pagePath}\u0000${baseVersion ?? "new"}\u0000${toWrite.map((n) => n.id).join(",")}`);
      const w = await deps.writePage({ path: deps.pagePath, text, baseVersion, syncId }).catch(() => ({ state: "refused" as const, why: "" }));
      if (w.state === "done") { await markRemoved(deps, i.packageId, i.actorId, toWrite.map((n) => n.id)); out.notes += toWrite.length; }
      else if (w.state === "waiting") out.waiting = true;
      else out.failed.push(...toWrite.map((n) => n.title));
    }
  }
  return out;
}

/** What the person is told after a move: one or two plain sentences. */
export function moveSourcesMessage(r: MoveSourcesResult): string {
  const parts: string[] = [];
  if (r.files) parts.push(`${r.files === 1 ? "1 file is" : `${r.files} files are`} in Private → Files, in the folder “${MOVED_SOURCES_FOLDER}” (it shows there in a few seconds)`);
  if (r.notes) parts.push(`${r.notes === 1 ? "1 link or book is" : `${r.notes} links and books are`} on the private page “${LINKS_PAGE_TITLE}”`);
  let msg = parts.length ? `${parts.join("; ")}.` : "";
  if (r.waiting) msg += `${msg ? " " : ""}The links and books are on their way to the private page “${LINKS_PAGE_TITLE}”: press the button again in a minute to finish.`;
  if (r.tooLarge.length) msg += `${msg ? " " : ""}Too large to keep as a private file, so still listed below: ${r.tooLarge.map((t) => `“${t}”`).join(", ")}. Download each and add it in smaller parts.`;
  if (r.failed.length) msg += `${msg ? " " : ""}Not moved yet: ${r.failed.map((t) => `“${t}”`).join(", ")}. Press the button again in a few minutes; nothing is moved twice.`;
  return msg || "Nothing was left to move.";
}
