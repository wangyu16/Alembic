"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { can, isPrivateFilesPath, newDocId, privateFileFolder, normalizePath, privatePageKinds, privatePagePath, privatePageText, siteTypeOf, type PageFormat, type Role } from "@alembic/package-contract";
import { enqueueSync, syncQueueKey, SyncRefused } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { planPrivateMove } from "@/lib/private-file-upload";

/** Back to Private's Pages or Files page (course-map-v3 §2), saying how it went. */
const backToPrivate = (packageId: string, msg?: string, part: "pages" | "files" = "files"): never => {
  revalidatePath(`/workspace/${packageId}`, "layout"); // the page and the panel's counts
  return redirect(`/workspace/${packageId}/s/private/${part}${msg ? `?m=${encodeURIComponent(msg)}` : ""}`);
};

async function member(packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/s/private`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { user: user!, role: (role ?? "none") as Role };
}

/** Wait (up to `ms`) for a queued change to land: "done", "refused" (with why) or "waiting". */
async function landed(packageId: string, syncId: string, ms: number): Promise<{ state: "done" | "refused" | "waiting"; why?: string }> {
  const sql = directDb();
  if (!sql) return { state: "waiting" };
  for (let waited = 0; waited < ms; waited += 700) {
    await new Promise((r) => setTimeout(r, 700));
    const { rows } = await sql.query<{ status: string; last_error: string | null }>(`select status, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
    const st = rows[0]?.status;
    if (st === "done") return { state: "done" };
    if (st === "failed" || st === "refused" || st === "bounced") return { state: "refused", ...(rows[0]?.last_error ? { why: rows[0].last_error } : {}) };
  }
  return { state: "waiting" };
}

/**
 * Start a private page (owner 2026-12-03): the kind (a page, slides or a printable page: the course type's formats)
 * and a title, as a new document in the course's private part (the type's private place for pages), through the one
 * write path; then open it in the editor once it is in the course (or say it is on its way).
 */
export async function startPrivatePageAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.private")) backToPrivate(packageId, "Only the people working on this course start private pages.", "pages");
  const title = String(form.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) backToPrivate(packageId, "Give the page a title; nothing was started.", "pages");
  const sql = directDb();
  let path = "";
  let syncId = "";
  try {
    const c = await courseRepo(packageId);
    if (!sql || !c) backToPrivate(packageId, "That can't be done right now; try again in a few minutes.", "pages");
    const head = await freshHead(packageId, c!);
    let def;
    try { def = siteTypeOf(JSON.parse((await c!.repo.readFile(head, "alembic.json")) ?? "null") as { type?: unknown }).definition; } catch (e) { if (githubBusy(e)) throw e; def = undefined; }
    if (!def) backToPrivate(packageId, "This course's type isn't one this Alembic has, so pages can't be started here.", "pages");
    const kind = privatePageKinds(def!).find((k) => k.format === String(form.get("kind") ?? "md"));
    if (!kind) backToPrivate(packageId, "Choose one of the kinds of page in the list.", "pages");
    const { paths } = await c!.client.listTree({ owner: c!.owner, repo: c!.name }, head);
    path = privatePagePath(def!, kind!.format as PageFormat, title, new Set(paths));
    syncId = randomUUID();
    await enqueueSync(sql!, { actorId: user.id, packageId, syncId, files: [{ path, baseVersion: null, text: privatePageText(kind!.format, title, newDocId()) }], fromOpenEditor: false, summary: `Started the private page “${title}”` });
  } catch (e) {
    if (e instanceof SyncRefused) backToPrivate(packageId, `Not allowed: ${e.reason}`, "pages");
    if (githubBusy(e)) backToPrivate(packageId, "GitHub is limiting how often Alembic may read this course right now; nothing was started. Please try again in a few minutes.", "pages");
    throw e; // Next's redirects, and anything unexpected
  }
  const out = await landed(packageId, syncId, 15_000);
  if (out.state === "done") {
    revalidatePath(`/workspace/${packageId}`, "layout");
    redirect(`/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}`);
  }
  if (out.state === "refused") backToPrivate(packageId, `“${title}” couldn't be started: ${out.why ?? "the course didn't take it"}.`, "pages");
  backToPrivate(packageId, `“${title}” is being started; it appears here in a few seconds (up to a minute when the course is busy).`, "pages");
}

/**
 * Delete a private file (owner 2026-12-03; owner or deputy, as any private file): only the version the person saw
 * (`sha`); one changed meanwhile stays and they're told. History keeps every version, so it can be brought back.
 */
export async function deletePrivateFileAction(packageId: string, rawPath: string, sha: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (form.get("confirmed") !== "yes") backToPrivate(packageId, "Nothing was deleted: confirm it in the box that asks.");
  let path = "";
  try { path = normalizePath(rawPath); } catch { backToPrivate(packageId, "That file can't be found."); }
  if (!isPrivateFilesPath(path) || !/^[0-9a-f]{40}$/.test(sha)) backToPrivate(packageId, "That file can't be deleted here.");
  if (!can(role, "delete.private")) backToPrivate(packageId, "Only the owner or deputy deletes private files.");
  const sql = directDb();
  if (!sql) backToPrivate(packageId, "Deleting isn't available right now.");
  const name = path.split("/").pop()!;
  const syncId = randomUUID();
  try {
    await enqueueSync(sql!, { actorId: user.id, packageId, syncId, files: [{ path, baseVersion: null, text: null, baseBlob: sha }], fromOpenEditor: false, summary: `Deleted the private file ${name}` });
  } catch (e) {
    backToPrivate(packageId, e instanceof SyncRefused ? `Not allowed: ${e.reason}` : "Couldn't reach Alembic; nothing was deleted.");
  }
  const out = await landed(packageId, syncId, 15_000);
  if (out.state === "refused") backToPrivate(packageId, `${name} wasn't deleted: ${out.why ?? "the course didn't take it"}.`);
  backToPrivate(packageId, out.state === "done" ? `${name} is deleted. Its versions stay in History.` : `${name} is being deleted; it goes from the list in a few seconds.`);
}

/**
 * Move a private file to a folder (owner 2026-12-05: private files grouped by folders, a folder being only a tag), or
 * out of one (Unsorted): one saved change, through the one write path, the committer's move (`movedFrom`: the same
 * bytes at the new place, the old place removed, in one commit), only from the version the person saw (`sha`). Owner
 * or deputy, as deleting (a move removes the file from where it was). The new place is made safe as a new file's is
 * (one folder level, a safe and free name there): never outside private/files/.
 */
export async function movePrivateFileAction(packageId: string, rawPath: string, sha: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  let from = "";
  try { from = normalizePath(rawPath); } catch { backToPrivate(packageId, "That file can't be found."); }
  if (!isPrivateFilesPath(from) || !/^[0-9a-f]{40}$/.test(sha)) backToPrivate(packageId, "That file can't be moved here.");
  if (!can(role, "delete.private")) backToPrivate(packageId, "Only the owner or deputy moves private files.");
  // A new folder typed wins over the list's choice ("" in the list: Unsorted).
  const typed = String(form.get("newFolder") ?? "").trim();
  const chosen = typed !== "" ? typed : String(form.get("folder") ?? "");
  const sql = directDb();
  if (!sql) backToPrivate(packageId, "Moving isn't available right now.");
  const name = from.split("/").pop()!;
  let to = "";
  const syncId = randomUUID();
  try {
    const c = await courseRepo(packageId);
    if (!c) backToPrivate(packageId, "That can't be done right now; try again in a few minutes.");
    const head = await freshHead(packageId, c!);
    const { entries } = await c!.client.listTreeEntries({ owner: c!.owner, repo: c!.name }, head);
    const plan = planPrivateMove({
      from, sha, folder: chosen,
      tree: entries.filter((e) => e.type === "blob").map((e) => ({ path: e.path, sha: e.sha })),
    });
    if (!plan.ok) backToPrivate(packageId, plan.message);
    to = (plan as { ok: true; to: string }).to;
    await enqueueSync(sql!, { actorId: user.id, packageId, syncId, files: [{ path: to, baseVersion: null, text: null, movedFrom: from, baseBlob: sha }], fromOpenEditor: false,
      summary: `Moved the private file ${name} to ${privateFileFolder(to) ?? "Unsorted"}` });
  } catch (e) {
    if (e instanceof SyncRefused) backToPrivate(packageId, `Not allowed: ${e.reason}`);
    if (githubBusy(e)) backToPrivate(packageId, "GitHub is limiting how often Alembic may read this course right now; nothing was moved. Please try again in a few minutes.");
    throw e; // Next's redirects, and anything unexpected
  }
  const folder = privateFileFolder(to);
  const where = folder ? `“${folder}”` : "Unsorted";
  const shown = to.split("/").pop()!;
  const out = await landed(packageId, syncId, 15_000);
  if (out.state === "refused") backToPrivate(packageId, `${name} wasn't moved: ${out.why ?? "the course didn't take it"}.`);
  const renamed = shown !== name ? ` as “${shown}” (a file there already had its name)` : "";
  backToPrivate(packageId, out.state === "done" ? `${name} is in ${where}${renamed}.` : `${name} is being moved to ${where}${renamed}; the list follows in a few seconds.`);
}
