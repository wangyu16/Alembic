"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { can, hasDirectiveBraces, isTermFilePath, normalizePath, privateTermsOf, termItemTitle, termPlace, type Role } from "@alembic/package-contract";
import { termFollowers } from "@/lib/page-move-server";
import { enqueueSync, parseCourseOp, SyncRefused, type CourseOp } from "@alembic/package-ops";
import { courseOpLanded, queueCourseOp } from "@/lib/course-op";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { semesterHref, tidyApostrophes } from "@/lib/semester-view";

/**
 * This semester's operations (course-map-v3 §5, step 4): owner or deputy, each one course operation through the
 * committer (which checks the role again and decides at the head). `nonce`: one per rendering of the page, so a form
 * sent twice is one queued change. Each waits a little for its outcome and comes back to the term it was made on,
 * saying what happened (UI-3), or that it is on its way (UI-4: the page refreshes until it lands).
 */
const NONCE = /^[A-Za-z0-9-]{8,64}$/;
const TAG = "term";

async function member(packageId: string, term: string | null) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(semesterHref(packageId, term))}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { user: user!, role: (role ?? "none") as Role };
}

/** Back to This semester (the term it was made on), with the outcome line; the panel is read again too. */
function back(packageId: string, term: string | null, msg: string, at = "catalogue"): never {
  revalidatePath(`/workspace/${packageId}`, "layout");
  redirect(semesterHref(packageId, term, msg, at));
}

async function run(packageId: string, term: string | null, raw: CourseOp, nonce: string, verb: string, ok: string, waiting: string, at = "catalogue"): Promise<never> {
  const { user, role } = await member(packageId, term);
  if (!can(role, "edit.course-files")) back(packageId, term, "Only the owner or deputy changes This semester.", at);
  const op = parseCourseOp(raw);
  if (!op || !NONCE.test(nonce)) back(packageId, term, "That can't be changed here. Reload the page and try again.", at);
  const key = `${nonce}:${verb}`;
  let queued = false;
  try { queued = await queueCourseOp(packageId, user.id, op!, TAG, key); } catch { queued = false; }
  if (!queued) back(packageId, term, "That can't be done right now; nothing was changed. Please try again.", at);
  const out = await courseOpLanded(packageId, TAG, key, 12_000);
  if (out.state === "refused") back(packageId, term, `Nothing was changed: ${out.why ?? "the course didn't take it"}.`, at);
  if (out.state === "waiting") back(packageId, term, waiting, at);
  const said = typeof (out as { result: Record<string, unknown> }).result.summary === "string" ? ((out as { result: Record<string, unknown> }).result.summary as string) : ok;
  back(packageId, term, tidyApostrophes(said), at);
}

const SOON = "It is on its way; this page updates in a few seconds.";

/** Start a term (owner or deputy): from an earlier term's items (all switched off) or empty; current unless unticked. */
export async function startTermAction(packageId: string, nonce: string, form: FormData): Promise<void> {
  const title = String(form.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  const from = String(form.get("from") ?? "");
  if (!title) back(packageId, null, "Give the term a name, for example “Spring 2027”; nothing was started.", "terms");
  if (hasDirectiveBraces(title)) back(packageId, null, "A term’s name can’t hold “{{” or “}}”; nothing was started.", "terms");
  await run(packageId, null, { op: "addTerm", title, makeCurrent: form.get("current") === "on", ...(from ? { copyFrom: from } : {}) }, nonce, "start",
    `“${title}” is started.`, `“${title}” is being started. ${SOON}`, "terms");
}

export async function setCurrentTermAction(packageId: string, term: string, nonce: string): Promise<void> {
  await run(packageId, term, { op: "setCurrentTerm", slug: term }, nonce, `current:${term}`, "It is the current term now; the website follows at your next Publish.", SOON, "terms");
}

export async function renameTermAction(packageId: string, term: string, nonce: string, form: FormData): Promise<void> {
  const title = String(form.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  if (!title) back(packageId, term, "Give the term a name; nothing was changed.", "terms");
  if (hasDirectiveBraces(title)) back(packageId, term, "A term’s name can’t hold “{{” or “}}”; nothing was changed.", "terms");
  await run(packageId, term, { op: "renameTerm", term, title }, nonce, `rename-term:${term}`, `Renamed to “${title}”.`, SOON, "terms");
}

export async function setTermItemAction(packageId: string, term: string, id: string, on: boolean, nonce: string): Promise<void> {
  await run(packageId, term, { op: "setTermItem", term, id, on }, nonce, `${on ? "on" : "off"}:${term}:${id}`,
    on ? "Switched on: it is public at your next Publish." : "Switched off: it leaves the website at your next Publish; nothing is deleted.", SOON);
}

export async function addTermItemAction(packageId: string, term: string, nonce: string, form: FormData): Promise<void> {
  const title = termItemTitle(String(form.get("title") ?? ""));
  if (!title) back(packageId, term, "Give the page a title; nothing was added.", "own");
  await run(packageId, term, { op: "addTermItem", term, title }, nonce, `add:${term}`, `“${title}” is added (on: public at your next Publish).`, `“${title}” is being added. ${SOON}`);
}

export async function renameTermItemAction(packageId: string, term: string, id: string, nonce: string, form: FormData): Promise<void> {
  const title = termItemTitle(String(form.get("title") ?? ""));
  if (!title) back(packageId, term, "Give it a title; nothing was changed.");
  if (title === String(form.get("was") ?? "")) back(packageId, term, "That is already its title; nothing was changed.");
  await run(packageId, term, { op: "renameTermItem", term, id, title }, nonce, `rename:${term}:${id}`, `Renamed to “${title}”.`, SOON);
}

export async function moveTermItemAction(packageId: string, term: string, id: string, dir: "up" | "down", beside: string, nonce: string): Promise<void> {
  await run(packageId, term, { op: "moveTermItem", term, id, ...(dir === "up" ? { before: beside } : { after: beside }) }, nonce, `move-${dir}:${term}:${id}`,
    `Moved ${dir}. The website follows at your next Publish.`, SOON);
}

export async function removeTermItemAction(packageId: string, term: string, id: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") back(packageId, term, "Nothing was removed: confirm it in the box that asks.");
  const was = String(form.get("was") ?? "");
  await run(packageId, term, { op: "removeTermItem", term, id, ...(was ? { was } : {}) }, nonce, `remove:${term}:${id}`,
    "Removed. If it was on the website, it comes off at your next Publish; its versions stay in History.", SOON);
}

export async function moveTermToPrivateAction(packageId: string, term: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") back(packageId, term, "Nothing was moved: confirm it in the box that asks.", "terms");
  const was = String(form.get("was") ?? "");
  // The pages that link into it (closed-loop round 1, O-M3): private pages' links follow it in the same commit (the
  // committer reads them at its head); public pages' links are never pointed into Private (named in the confirmation).
  const followers = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(term) ? ((await termFollowers(packageId, [`current/${term}/`]).catch(() => null)) ?? []).slice(0, 500) : [];
  await run(packageId, null, { op: "moveTermToPrivate", term, ...(was ? { was } : {}), ...(followers.length ? { followers } : {}) }, nonce, `private:${term}`,
    "Moved to Private (its pages under Private → Pages, its files under Private → Files → semesters). It leaves the website at your next Publish; earlier published versions stay in your course’s public history on GitHub.", SOON, "terms");
}

/** Bring a term moved to Private back as an earlier term (owner or deputy; owner 2026-12-07), by its record's place. */
export async function moveTermOutOfPrivateAction(packageId: string, place: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") back(packageId, null, "Nothing was moved: confirm it in the box that asks.", "terms");
  // Every page that links into its folders in Private follows it back out (O-M3), private pages too.
  const followers = ((await termFollowers(packageId, (m) => { const r = privateTermsOf(m.privateTerms).find((x) => x.place === place); return r ? [r.pages, r.files] : []; }).catch(() => null)) ?? []).slice(0, 500);
  await run(packageId, null, { op: "moveTermOutOfPrivate", place, ...(followers.length ? { followers } : {}) }, nonce, `out-of-private:${place}`,
    "Moved back out of Private as an earlier term; its items are switched off until you switch them on.", SOON, "terms");
}

/** Remove an uploaded file from a term item (anyone who may edit the course's pages; the write path checks again). */
export async function removeTermFileAction(packageId: string, term: string, rawPath: string, sha: string, form: FormData): Promise<void> {
  const { user } = await member(packageId, term);
  if (form.get("confirmed") !== "yes") back(packageId, term, "Nothing was removed: confirm it in the box that asks.", "files");
  let path: string;
  try { path = normalizePath(rawPath); } catch { back(packageId, term, "That file can't be removed here.", "files"); }
  if (!isTermFilePath(path!) || !/^[0-9a-f]{40}$/.test(sha)) back(packageId, term, "That file can't be removed here.", "files");
  const sql = directDb();
  if (!sql) back(packageId, term, "That can't be done right now.", "files");
  try {
    await enqueueSync(sql!, { actorId: user.id, packageId, syncId: randomUUID(), files: [{ path: path!, baseVersion: null, text: null, baseBlob: sha }], fromOpenEditor: false, summary: `Removed the file ${path!.split("/").pop()}` });
  } catch (e) {
    back(packageId, term, e instanceof SyncRefused ? `Not allowed: ${e.reason}` : "Couldn't reach Alembic.", "files");
  }
  back(packageId, term, "The file is being removed; it goes from the list in a few seconds. If it was on the website, it comes off at your next Publish.", "files");
}

/** Forget a term kept in Private whose pages and files are no longer there (owner or deputy; closed-loop round 1). */
export async function forgetPrivateTermAction(packageId: string, place: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") back(packageId, null, "Nothing was changed: confirm it in the box that asks.", "terms");
  await run(packageId, null, { op: "forgetPrivateTerm", place }, nonce, `forget:${place}`, "Forgotten: it is no longer listed under Terms in Private.", SOON, "terms");
}

/**
 * Mark a draft page of an item that is on completed (closed-loop round 1, O-H1): it goes out as it is now at the next
 * Publish (a draft keeps its last published version, or stays out). Owner or deputy, on This semester.
 */
export async function completeTermPageAction(packageId: string, term: string, rawPath: string, itemOn: boolean, nonce: string): Promise<void> {
  let path = "";
  try { path = normalizePath(rawPath); } catch { back(packageId, term, "That page can't be marked here."); }
  if (termPlace(path)?.term !== term || !/\.md$/i.test(path)) back(packageId, term, "That page can't be marked here.");
  await run(packageId, term, { op: "setStatus", paths: [path], status: "completed" }, nonce, `complete:${path}`,
    itemOn ? "Marked completed: it goes out as it is now at your next Publish." : "Marked completed: it goes out as it is now once its item is switched on and you Publish.", SOON);
}
