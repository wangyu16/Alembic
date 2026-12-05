import "server-only";
/**
 * A course's sources (workspace v3, module B4; package-contract-v3 §5): the
 * files, links and book descriptions a member keeps for their own work on the
 * course. The `sources` row is the only authority (ownership, flags, the
 * storage key); the file lives in the private store (R2); the repo file
 * `private/sources/<id>.json` is a mirror the server alone writes, through
 * the course's own write path (a `system` queue row, as Door C's undo does).
 *
 * The storage key never leaves the server: members read the rows through a
 * column grant without it, the mirror leaves it out (members and the
 * assistant read private files), and a file is opened only through a
 * 60-second signed link issued after can(role, 'source.see-file', …).
 *
 * Alembic has no opinion on what a source says or whether its licence allows
 * sharing: the uploader confirms that, and the database enforces only that
 * the confirmation was given (source_set_flags).
 */
import { randomUUID } from "node:crypto";
import { can, sourcePointerPath, SourcePointerSchema, type Role, type SourcePointer } from "@alembic/package-contract";
import { newSourceId, newStorageKey, SourceBodyMismatch, SqlQueueStore, type SourceStore, type SqlClient } from "@alembic/package-ops";
import { directDb } from "./db";
import { downloadNameOf, r2FromEnv } from "./r2-source-store";

/** The most one source file may be (bytes). Cloudflare's tunnel in front of the app also stops requests at 100 MB. */
export const SOURCE_MAX_BYTES = 100 * 1024 * 1024;
export const SOURCE_MAX_LABEL = "100 MB";

export type SourceKind = "file" | "link" | "book-description";

export interface SourceRow {
  id: string;
  package_id: string;
  uploader_id: string;
  title: string;
  kind: SourceKind;
  rights_note: string;
  ai_allowed: boolean;
  shared_with_course: boolean;
  sha256: string | null;
  size_bytes: number | string | null;
  storage_key: string | null;
  removed_at: string | Date | null;
  created_at: string | Date;
}

export type Refusal = { ok: false; status: number; message: string };

export interface SourceDeps {
  /** The service connection (writes the row, queues the mirror). */
  sql: SqlClient;
  store: SourceStore;
}

/** The deployment's connection and store; null where either isn't set up (then sources are unavailable). */
export function sourceDeps(): SourceDeps | null {
  const sql = directDb();
  const store = r2FromEnv();
  return sql && store ? { sql, store } : null;
}

const COLUMNS = "id, package_id, uploader_id::text as uploader_id, title, kind, rights_note, ai_allowed, shared_with_course, sha256, size_bytes, storage_key, removed_at, created_at";

/** The person's role in the course now (service connection). */
export async function roleIn(sql: SqlClient, packageId: string, userId: string): Promise<Role> {
  const { rows } = await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [packageId, userId]);
  const r = rows[0]?.r;
  return r === "owner" || r === "deputy" || r === "co-author" ? r : "none";
}

async function rowOf(sql: SqlClient, packageId: string, id: string): Promise<SourceRow | null> {
  if (!/^src_[a-z2-7]{26}$/.test(id)) return null;
  const { rows } = await sql.query<SourceRow>(`select ${COLUMNS} from public.sources where id = $1 and package_id = $2`, [id, packageId]);
  return rows[0] ?? null;
}

const iso = (d: string | Date | null) => (d === null ? null : new Date(d).toISOString());

/** The repo mirror of a row: the pointer facts, never the storage key (members and the assistant read private files). */
export function pointerFor(r: SourceRow): SourcePointer {
  return SourcePointerSchema.parse({
    schema: "alembic.source/1",
    id: r.id,
    title: r.title,
    kind: r.kind,
    uploader: r.uploader_id,
    aiAllowed: r.ai_allowed,
    sharedWithCourse: r.shared_with_course,
    rightsNote: r.rights_note,
    ...(r.sha256 ? { sha256: r.sha256 } : {}),
    ...(r.size_bytes !== null && r.size_bytes !== undefined ? { size: Number(r.size_bytes) } : {}),
    removedAt: iso(r.removed_at),
  });
}

export const pointerText = (r: SourceRow) => `${JSON.stringify(pointerFor(r), null, 2)}\n`;

/**
 * Queue the mirror of the row as it is now. A `system` row written exactly as given (`force`): the mirror is derived
 * from the authority, so there is nothing to combine, and the course's queue keeps the writes in order.
 */
export async function writePointer(sql: SqlClient, packageId: string, id: string): Promise<string | null> {
  const r = await rowOf(sql, packageId, id);
  if (!r) return null;
  return new SqlQueueStore(sql).insert({
    packageId, kind: "system", idem: `source:${id}:${randomUUID()}`,
    payload: { files: [{ path: sourcePointerPath(id), baseVersion: null, text: pointerText(r) }], force: true, summary: r.removed_at ? "Removed a source" : "Updated the course's sources" },
  });
}

/** One line, no control characters, within the table's limits. */
const line = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const note = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim().slice(0, 4000);

/** A link's title as stored: the name, then the address (the table has no separate column for it). */
export function linkTitle(name: string, address: string): string {
  const n = line(name, 300);
  return n ? `${n} — ${address}` : address;
}
/** The address at the end of a link's title, if it has one. */
export function linkAddress(title: string): string | null {
  const m = /(?:^|\s—\s)(https?:\/\/\S+)$/.exec(title);
  return m ? m[1]! : null;
}
/** Only web addresses (no javascript:, data: or file: links), at most 500 characters with the name. */
export function cleanAddress(s: string): string | null {
  const t = s.trim();
  if (t.length > 400 || /\s/.test(t)) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Add a file: check the right and the size first, stream the bytes to the store while hashing, then record the row,
 * then queue the mirror. If anything after the store fails, the stored object is deleted again.
 */
export async function addFileSource(
  deps: SourceDeps,
  i: { packageId: string; actorId: string; title: string; rightsNote?: string; contentType: string; sizeBytes: number; body: Uint8Array | AsyncIterable<Uint8Array>; fileName?: string },
): Promise<{ ok: true; id: string } | Refusal> {
  if (!Number.isFinite(i.sizeBytes) || i.sizeBytes < 0) return { ok: false, status: 411, message: "The file's size is missing." };
  if (i.sizeBytes > SOURCE_MAX_BYTES) return { ok: false, status: 413, message: `That file is larger than ${SOURCE_MAX_LABEL}, the most a source can be.` };
  if (i.sizeBytes === 0) return { ok: false, status: 400, message: "That file is empty." };
  const title = line(i.title, 500);
  if (!title) return { ok: false, status: 400, message: "Give the source a title." };
  const role = await roleIn(deps.sql, i.packageId, i.actorId);
  if (!can(role, "source.upload")) return { ok: false, status: role === "none" ? 404 : 403, message: role === "none" ? "Not found." : "You can't add sources to this course." };
  const id = newSourceId();
  const key = newStorageKey(i.packageId);
  let stored: { sha256: string; sizeBytes: number };
  try {
    stored = await deps.store.put(key, i.body, i.contentType, i.sizeBytes, i.fileName ? { fileName: line(i.fileName, 255) } : {});
  } catch (e) {
    await deps.store.delete(key).catch(() => {});
    if (e instanceof SourceBodyMismatch) return { ok: false, status: e.received > e.expected ? 413 : 400, message: "The file didn't arrive whole. Try again." };
    return { ok: false, status: 503, message: "Couldn't store the file right now. Try again in a few minutes." };
  }
  try {
    await deps.sql.query(
      `insert into public.sources (id, package_id, uploader_id, title, kind, rights_note, sha256, size_bytes, storage_key)
       values ($1, $2, $3::uuid, $4, 'file', $5, $6, $7, $8)`,
      [id, i.packageId, i.actorId, title, note(i.rightsNote ?? ""), stored.sha256, stored.sizeBytes, key],
    );
  } catch {
    await deps.store.delete(key).catch(() => {});
    return { ok: false, status: 503, message: "Couldn't record the file right now. Try again in a few minutes." };
  }
  await writePointer(deps.sql, i.packageId, id).catch(() => null); // the row is the authority; a missed mirror is rewritten on the next change
  return { ok: true, id };
}

/** Add a link or a book's description (nothing stored but the row and its mirror). */
export async function addNoteSource(
  deps: Pick<SourceDeps, "sql">,
  i: { packageId: string; actorId: string; kind: "link" | "book-description"; title: string; address?: string; rightsNote?: string },
): Promise<{ ok: true; id: string } | Refusal> {
  const role = await roleIn(deps.sql, i.packageId, i.actorId);
  if (!can(role, "source.upload")) return { ok: false, status: role === "none" ? 404 : 403, message: role === "none" ? "Not found." : "You can't add sources to this course." };
  let title: string;
  if (i.kind === "link") {
    const address = cleanAddress(i.address ?? "");
    if (!address) return { ok: false, status: 400, message: "That isn't a web address (it should start with https://)." };
    title = linkTitle(i.title, address);
  } else {
    title = line(i.title, 500);
    if (!title) return { ok: false, status: 400, message: "Describe the book: its title, authors and edition." };
  }
  const id = newSourceId();
  await deps.sql.query(
    `insert into public.sources (id, package_id, uploader_id, title, kind, rights_note) values ($1, $2, $3::uuid, $4, $5, $6)`,
    [id, i.packageId, i.actorId, title, i.kind, note(i.rightsNote ?? "")],
  );
  await writePointer(deps.sql, i.packageId, id).catch(() => null);
  return { ok: true, id };
}

/**
 * Remove a source (its uploader, or the owner): marked removed, the stored file really deleted, the mirror updated.
 * Its fingerprints (if any) stay, as the table says.
 */
export async function removeSource(deps: SourceDeps, i: { packageId: string; actorId: string; sourceId: string }): Promise<{ ok: true } | Refusal> {
  const role = await roleIn(deps.sql, i.packageId, i.actorId);
  const r = role === "none" ? null : await rowOf(deps.sql, i.packageId, i.sourceId);
  if (!r || r.removed_at) return { ok: false, status: 404, message: "That source isn't here any more." };
  if (!can(role, "source.remove", { actorId: i.actorId, uploaderId: r.uploader_id })) return { ok: false, status: 403, message: "Only the person who added it, or the course owner, can remove it." };
  if (r.storage_key) {
    try {
      await deps.store.delete(r.storage_key);
    } catch {
      return { ok: false, status: 503, message: "Couldn't remove the file right now. Try again in a few minutes." };
    }
  }
  await deps.sql.query(`update public.sources set removed_at = now(), storage_key = null where id = $1 and removed_at is null`, [r.id]);
  await writePointer(deps.sql, i.packageId, r.id).catch(() => null);
  return { ok: true };
}

/**
 * A 60-second link to open a source's file, issued only after can(role, 'source.see-file') on the row: its uploader,
 * or anyone in the course when it is shared. Everything else (not a member, removed, not a file) is "not found".
 */
export async function sourceFileLink(deps: SourceDeps, i: { packageId: string; actorId: string; sourceId: string }): Promise<{ ok: true; url: string } | Refusal> {
  const role = await roleIn(deps.sql, i.packageId, i.actorId);
  const r = role === "none" ? null : await rowOf(deps.sql, i.packageId, i.sourceId);
  if (!r || r.removed_at || r.kind !== "file" || !r.storage_key) return { ok: false, status: 404, message: "Not found." };
  if (!can(role, "source.see-file", { actorId: i.actorId, uploaderId: r.uploader_id, sharedWithCourse: r.shared_with_course })) {
    return { ok: false, status: 403, message: "Only the person who added this file can open it, unless they share it with the course." };
  }
  // Named with the file's own extension (what was kept with it; a store that can't say: the title alone).
  const kept = deps.store.head ? await deps.store.head(r.storage_key).catch(() => null) : null;
  return { ok: true, url: await deps.store.presignGet(r.storage_key, 60, { downloadName: downloadNameOf(r.title, kept) }) };
}

/** What a member's page shows of a source (never the storage key). */
export interface SourceView {
  id: string;
  title: string;
  kind: SourceKind;
  rightsNote: string;
  aiAllowed: boolean;
  sharedWithCourse: boolean;
  sizeBytes: number | null;
  uploaderId: string;
  createdAt: string;
  address: string | null;
}

export const MEMBER_COLUMNS = "id, title, kind, rights_note, ai_allowed, shared_with_course, size_bytes, uploader_id, created_at, removed_at";

export function viewOf(r: Omit<SourceRow, "storage_key" | "package_id" | "sha256">): SourceView {
  return {
    id: r.id, title: r.title, kind: r.kind, rightsNote: r.rights_note, aiAllowed: r.ai_allowed, sharedWithCourse: r.shared_with_course,
    sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), uploaderId: r.uploader_id, createdAt: new Date(r.created_at).toISOString(),
    address: r.kind === "link" ? linkAddress(r.title) : null,
  };
}
