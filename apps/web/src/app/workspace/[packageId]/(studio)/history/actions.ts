"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { can, canWritePath, fileKind, isPrivateFilesPath, MB, MAX_UPLOAD_BYTES, normalizePath, profileFor, SITE_TYPES, siteTypeKeyOf, unitPartForPath, WorkingManifestV3Schema, type Role } from "@alembic/package-contract";
import { combineThreeWay, pageName, privateFileLimitBytes, SqlQueueStore } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { blobsAt, courseRepo, textVersion } from "@/lib/course-v3";
import { bringBack } from "@/lib/file-drive-server";
import { githubBusy } from "@/lib/github-busy";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { chapterTitles } from "@/lib/chapter-titles";
import { restoredLine } from "@/lib/restored-line";
import { inCourseHistory, snapshotSlug } from "@/lib/history-v3";
import { undoAssistantChange } from "@/lib/assistant-conversations";
import { undoStateOf } from "@/lib/assistant-panel";

const docHref = (packageId: string, path: string) => `/workspace/${packageId}/history/${path.split("/").map(encodeURIComponent).join("/")}`;
const back = (to: string, msg: string, waiting?: string): never => {
  revalidatePath(to);
  // `w`: the change on its way, so History says "Restoring…" and updates itself when it is done (2026-11-12).
  redirect(`${to}?m=${encodeURIComponent(msg)}${waiting ? `&w=${encodeURIComponent(waiting)}` : ""}`);
};

async function member(packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { supabase, user: user!, role: (role ?? "none") as Role };
}

/**
 * Bring an earlier version back as the newest one (history-v3 §3). `seen` is the version the person was looking at
 * (sha256 of a text, or a figure's blob id); `itemId` answers a Both-changed item ("Use this version", §4).
 */
export async function restoreVersionAction(packageId: string, rawPath: string, sha: string, seen: string | null, itemId: string | null): Promise<void> {
  let path: string;
  try { path = normalizePath(rawPath); } catch { return back(`/workspace/${packageId}/course`, "That document can't be found."); }
  const to = docHref(packageId, path);
  const { supabase, user, role } = await member(packageId);
  if (!can(role, "history.restore-doc") || !canWritePath(role, path)) back(to, "You can't change this document.");
  const c = await courseRepo(packageId);
  const sql = directDb();
  if (!c || !sql) back(to, "This course can't be reached right now.");
  const coords = { owner: c!.owner, repo: c!.name };
  const head = await c!.repo.head();
  const range = await inCourseHistory(packageId, sha, head);
  if (!range.ok) back(to, "That version isn't in this course's history.");
  const kind = fileKind(path);
  if (!kind) back(to, "This kind of file can't be restored.");
  let file: { path: string; baseVersion: string | null; text: string | null; blob?: { sha: string; size: number }; baseBlob?: string | null; restoreOf: string };
  if (kind === "text") {
    const old = await c!.repo.readFile(sha, path);
    if (old === null) back(to, "This document didn't exist at that point.");
    const current = await c!.repo.readFile(head, path);
    if (current === null) { await mayRestoreRemoved(c!, head, path, to); await neverTwice(c!, head, sha, path, to); }
    file = { path, baseVersion: seen ?? (current === null ? null : textVersion(current)), text: old!, restoreOf: sha };
  } else {
    const [then, now] = await Promise.all([c!.client.listTreeEntries(coords, sha), c!.client.listTreeEntries(coords, head)]);
    const was = then.entries.find((e) => e.path === path);
    const blob = was?.sha;
    if (!blob) back(to, "This figure didn't exist at that point.");
    // A private file may be as large as "Largest private file" (owner 2026-12-03); any other file, 4 MB.
    const limit = isPrivateFilesPath(path) ? await privateFileLimitBytes(sql!) : MAX_UPLOAD_BYTES;
    if ((was?.size ?? 0) > limit) back(to, isPrivateFilesPath(path) ? `That version is larger than ${limit / MB} MB, the most a private file may be now.` : "That version is larger than 4 MB, the most a course file may be."); // audit r1 L-2
    const current = now.entries.find((e) => e.path === path)?.sha ?? null;
    if (current === null) { await mayRestoreRemoved(c!, head, path, to); await neverTwice(c!, head, sha, path, to); }
    file = { path, baseVersion: null, text: null, blob: { sha: blob!, size: 0 }, baseBlob: seen ?? current, restoreOf: sha };
  }
  // "Use the other version": the item is answered only once the restore passed every check, so a refusal leaves it
  // open (audit r2 L-a); a stale or second click is refused (audit r1 M-1).
  let combined: string | null = null;
  if (itemId) {
    // The item must be this course's Both-changed item for this document (audit r3 L3-6).
    const { data: item } = await supabase.from("needs_you").select("id, payload").eq("id", itemId).eq("package_id", packageId).eq("kind", "both-changed").eq("target_path", path).maybeSingle();
    if (!item) back(to, "That choice was already made.");
    // "Use the other version" takes the other version's passage only where the two changes met; every other change,
    // on either side, stays (blind re-check R2). Without their common base, the whole version is brought back.
    const baseVersion = (item!.payload as { baseVersion?: string | null } | null)?.baseVersion ?? null;
    if (kind === "text" && baseVersion && file!.text !== null) {
      const current = await c!.repo.readFile(head, path);
      const { rows: bv } = await sql!.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [packageId, path, baseVersion]);
      const baseText = bv[0] ? await c!.repo.readFile(bv[0].commit_sha, path).catch(() => null) : null;
      // The base is known but can't be read (or doesn't match): the button promised every other change stays, so it
      // refuses, never a whole-page restore instead (audit round 5 residue). The item stays open.
      if (bv[0] && (baseText === null || textVersion(baseText) !== baseVersion)) back(to, "This page can't be combined just now, so nothing changed. Please try again in a moment, or use Restore in the list below to bring back one whole version.");
      if (current !== null && baseText !== null && textVersion(baseText) === baseVersion) {
        const m = combineThreeWay(baseText, current, file!.text, "theirs");
        // The button promised every other change stays: too long to combine here is said, never a whole-page restore
        // instead (audit round 4 LOW). The item stays open.
        if (!m.ok) back(to, "This page is too long to take only the passage where the two changes met. To bring back one whole version, use Restore in the list below.");
        if (m.ok && m.text !== file!.text) combined = m.text;
      }
    }
    const { error } = await supabase.rpc("needs_you_answer", { p_id: itemId, p_answer: { decision: "used-version", commit: sha } });
    if (error) back(to, "That choice was already made.");
  }
  // The item was answered first (its lock decides between two clicks); a change that can't be queued opens it again
  // (audit round 3 LOW), so the choice is never lost.
  // History names the page by its chapter's title as written (blind round 4 S5).
  const chapters = await chapterTitles(packageId);
  const queue = async (row: Parameters<SqlQueueStore["insert"]>[0]): Promise<string> => {
    try {
      return await new SqlQueueStore(sql!).insert(row);
    } catch {
      if (itemId) await sql!.query(`update public.needs_you set state = 'shown', answer = null, answered_by = null, answered_at = null where id = $1::uuid and package_id = $2 and state = 'answered'`, [itemId, packageId]).catch(() => {});
      return back(to, "That couldn't be done just now; nothing changed. Please try again.");
    }
  };
  if (combined !== null) {
    const id = await queue({ packageId, kind: "sync", idem: randomUUID(), actorId: user.id, payload: { files: [{ path, baseVersion: file!.baseVersion, text: combined }], fromOpenEditor: false,
      summary: `Used the other version of ${pageName(path, chapters)} where the two changes met (other changes kept)` } });
    back(to, "Using the other version where the two changes met; every other change stays. It shows here in a few seconds.", id);
  }
  // Which version came back, by its date (blind read 2); History shows it in the reader's own time.
  const versionDate = itemId ? null : (await c!.client.listCommits(coords, { sha, perPage: 1 }).catch(() => null))?.[0]?.date ?? null;
  const id = await queue({ packageId, kind: "restore", idem: randomUUID(), actorId: user.id, payload: { files: [file!], summary: itemId ? `Used the other version of ${pageName(path, chapters)} (the whole page)` : restoredLine(pageName(path, chapters), versionDate) } });
  back(to, itemId ? "The other version replaces the whole page; the version it replaces stays in History. It shows here in a few seconds." : "Restoring that version; it shows here in a few seconds.", id);
}

/**
 * A removed file comes back only to a place it may be (history-v3 §3): not a removed chapter's part (that is
 * restoreChapter's). Whether it is public is decided by its place, never by its text (owner ruling 2026-10-30).
 */
async function mayRestoreRemoved(c: NonNullable<Awaited<ReturnType<typeof courseRepo>>>, head: string, path: string, to: string): Promise<void> {
  const m = WorkingManifestV3Schema.safeParse(JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null"));
  // The course's own type's parts (settings that name no type, or can't be read: the default type's, as before).
  if (m.success && !SITE_TYPES.has(siteTypeKeyOf(m.data))) back(to, "This course's type isn't one this Alembic has, so nothing can be restored here.");
  const part = unitPartForPath(path, profileFor(m.success ? m.data : null));
  if (part && (!m.success || !m.data.units.some((ch) => ch.slug === part.slug))) back(to, "This page belongs to a removed chapter: the owner or deputy can bring the whole chapter back, on the Chapters page (Removed chapters).");
}

/**
 * A removed file (not a page) comes back only when its very bytes aren't in the course now under another name: a file
 * moved or renamed since (its old place listed as removed) is never made twice (file-drive-v3; 2026-12-10 browser
 * check: "delta.txt" restored beside "delta-notes.txt", the same file).
 */
async function neverTwice(c: NonNullable<Awaited<ReturnType<typeof courseRepo>>>, head: string, sha: string, path: string, to: string): Promise<void> {
  if (kindOfPath(path)) return;
  const coords = { owner: c.owner, repo: c.name };
  const [then, now] = await Promise.all([blobsAt(c.client, coords, sha), blobsAt(c.client, coords, head)]);
  const blob = then.get(path);
  if (!blob) return;
  const there = [...now].find(([p, b]) => b === blob && p !== path)?.[0];
  if (there) back(to, `That version is in the course already, as “${there.split("/").pop()}”${there.includes("/") ? ` (in ${there.slice(0, there.lastIndexOf("/"))})` : ""}; nothing was restored, so it isn't there twice.`);
}

/** "Bring them back" on History's line of a drive delete (file-drive-v3): every file it deleted, in one change. */
export async function bringBackAction(packageId: string, commit: string): Promise<void> {
  const to = `/workspace/${packageId}/s/history`;
  const { user, role } = await member(packageId);
  if (role === "none") back(to, "You can't change this course.");
  let r: Awaited<ReturnType<typeof bringBack>>;
  try {
    r = await bringBack(packageId, { id: user.id, role }, commit);
  } catch (e) {
    if (githubBusy(e)) back(to, "GitHub is limiting how often Alembic may read this course right now; nothing was changed. Please try again in a few minutes.");
    throw e;
  }
  back(to, r.ok ? `${r.message} History shows it in a few seconds.` : r.message, r.ok ? r.syncId?.replace(/^restore:/, "") : undefined);
}

/** Name the course as it is now (history-v3 §5): a tag on the working repo plus a row. */
export async function createSnapshotAction(packageId: string, form: FormData): Promise<void> {
  const to = `/workspace/${packageId}/s/history`;
  const { user, role } = await member(packageId);
  if (!can(role, "snapshot.create")) back(to, "You can't name versions of this course.");
  const name = String(form.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) back(to, "Give the snapshot a name.");
  const c = await courseRepo(packageId);
  const sql = directDb();
  if (!c || !sql) back(to, "This course can't be reached right now.");
  const head = await c!.repo.head();
  const { rows } = await sql!.query<{ slug: string }>(`select slug from public.course_snapshots where package_id = $1`, [packageId]);
  const taken = new Set(rows.map((r) => r.slug));
  const stem = snapshotSlug(name);
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? stem : `${stem}-${n}`;
    if (taken.has(slug)) continue;
    try {
      await c!.client.createTag({ owner: c!.owner, repo: c!.name }, `snapshot/${slug}`, head);
    } catch (e) {
      if ((e as { status?: number }).status === 422) continue; // a tag of that name already exists (pushed, or made at the same moment)
      throw e;
    }
    await sql!.query(`insert into public.course_snapshots (package_id, slug, name, commit_sha, created_by) values ($1, $2, $3, $4, $5)`, [packageId, slug, name, head, user.id]);
    back(to, `Saved the course as it is now as “${name}”.`);
  }
  back(to, "That name is used too often; choose another.");
}

/**
 * "Undo this assistant change" (assistant-sessions-v3 §6, phase 3): every file one Keep of a conversation landed comes
 * back as it was before it, one restore row per file through the queue (never combined); a later edit by someone is
 * kept beside it, as any restore. History follows the row of the page it shows until it lands.
 */
export async function undoAssistantChangeAction(packageId: string, rawPath: string, changesetId: string): Promise<void> {
  let path: string;
  try { path = normalizePath(rawPath); } catch { return back(`/workspace/${packageId}/course`, "That document can't be found."); }
  const to = docHref(packageId, path);
  const { user, role } = await member(packageId);
  if (!can(role, "history.restore-doc")) back(to, "You can't change this course's pages.");
  const sql = directDb();
  if (!sql) back(to, "This course can't be reached right now.");
  // Undone already, or its undo on its way (a page that wasn't refreshed, a second tab): nothing is queued twice.
  const was = await undoStateOf(sql!, packageId, changesetId);
  if (was === "undone") back(to, "This assistant change was already undone.");
  if (was === "undoing") back(to, "This assistant change is already being undone.");
  const r = await undoAssistantChange(sql!, { packageId, changesetId, userId: user.id });
  if (!r.ok) back(to, r.message);
  const n = r.ok ? r.queued.length : 0;
  back(to, n === 1 ? "Undoing the assistant's change… The page comes back as it was before it." : `Undoing the assistant's change to ${n} pages… Each comes back as it was before it; a later edit by someone stays beside it.`, r.ok ? r.byPath[path] ?? r.queued[0] : undefined);
}
