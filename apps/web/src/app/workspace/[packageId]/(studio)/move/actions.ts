"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { can, normalizePath, termPlace, type Role } from "@alembic/package-contract";
import { enqueueSync, syncQueueKey, SyncRefused, type RowFile } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { githubBusy } from "@/lib/github-busy";
import { docLink } from "@/lib/course-section-data";
import { followerTexts, movedText, movePlan, type MoveDirection } from "@/lib/page-move-server";
import { recordDocVersion } from "@/lib/course-v3";

/**
 * Move a page into or out of Private (course-map-v3 V6, step 2b), from its confirmation page (`move/<path>`). One saved
 * change through the one write path: the page (its links rewritten for the new place), the pictures chosen that only
 * it uses, each by the committer's move (`movedFrom` + the version seen), and the other pages' links to it (owner
 * 2026-12-06; never a public page's link into Private, which the confirmation names instead), in one commit. Into Private: anyone who may
 * edit the page (the course type's own pages never). Out of Private: the owner or deputy, to a place Alembic offers.
 * The plan is made again here: only pictures that still only this page uses move, whatever the form says.
 */

const movePage = (packageId: string, path: string) => `/workspace/${packageId}/move/${path.split("/").map(encodeURIComponent).join("/")}`;

const backTo = (href: string, msg: string): never => {
  revalidatePath(`/workspace/${(href.split("/")[2] ?? "")}`, "layout");
  return redirect(`${href}?m=${encodeURIComponent(msg)}`);
};

async function member(packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/course`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { supabase, user: user!, role: (role ?? "none") as Role };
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

/** The page's own title (its header), else its file name. */
function titleOf(text: string, path: string): string {
  const header = /^\{\{nyml[ \t]*\r?\n([\s\S]*?)\r?\n\}\}/.exec(text)?.[1] ?? "";
  const t = /^title:[ \t]*(.+)$/m.exec(header)?.[1]?.trim();
  return (t || (path.split("/").pop() ?? path)).slice(0, 120);
}

async function move(packageId: string, rawPath: string, direction: MoveDirection, form: FormData): Promise<void> {
  let path = "";
  try { path = normalizePath(rawPath); } catch { redirect(`/workspace/${packageId}/course`); }
  const here = movePage(packageId, path);
  const { supabase, user, role } = await member(packageId);
  const sql = directDb();
  if (!sql) backTo(here, "Moving isn't available right now; nothing was moved.");
  let to = "";
  let title = "";
  let fromPublic: string[] = [];
  const syncId = randomUUID();
  try {
    const pick = String(form.get("place") ?? "");
    const plan = await movePlan(packageId, path, direction, role, pick || undefined);
    if (!plan) backTo(here, "That page can't be found in the course any more; nothing was moved.");
    if (plan!.refusal || !plan!.to) backTo(here, plan!.refusal ?? "It can't be moved right now; nothing was moved.");
    to = plan!.to!;
    title = titleOf(plan!.text, path);
    // Only pictures the person ticked AND that still only this page uses (recomputed now).
    const ticked = new Set(form.getAll("file").map(String));
    const files = plan!.only.filter((f) => ticked.has(f.path));
    const text = movedText(plan!, to, files);
    // Links to it in other pages follow it, in the same commit (owner 2026-12-06): each page's text rewritten from the
    // version read, combined by the version rule with any edit made since. Never a public page's link into Private.
    const followers = await followerTexts(plan!, to, files);
    const bases = await Promise.all(followers.map((f) => recordDocVersion(packageId, f.path, f.base, plan!.head)));
    const rows: RowFile[] = [
      { path: to, baseVersion: null, text: text !== plan!.text ? text : null, movedFrom: path, baseBlob: plan!.blob },
      ...files.map((f) => ({ path: f.to, baseVersion: null, text: null, movedFrom: f.path, baseBlob: plan!.tree.get(f.path) ?? null })),
      ...followers.map((f, k) => ({ path: f.path, baseVersion: bases[k]!, text: f.text })),
    ];
    fromPublic = direction === "in" ? [path, ...files.map((f) => f.path)] : [];
    const n = files.length;
    const pics = n ? ` with ${n === 1 ? "its picture" : `${n} of its pictures`}` : "";
    const links = followers.length ? `; links to it updated in ${followers.length === 1 ? "1 page" : `${followers.length} pages`}` : "";
    await enqueueSync(sql!, {
      actorId: user.id, packageId, syncId, files: rows, fromOpenEditor: false,
      summary: direction === "in" ? `Moved “${title}” into Private${pics}${links}` : `Moved “${title}” out of Private${pics}${links}`,
    });
  } catch (e) {
    if (e instanceof SyncRefused) backTo(here, `Not moved: ${e.reason}.`);
    if (githubBusy(e)) backTo(here, "GitHub is limiting how often Alembic may read this course right now; nothing was moved. Please try again in a few minutes.");
    throw e; // Next's redirects, and anything unexpected
  }
  const out = await landed(packageId, syncId, 15_000);
  if (out.state === "refused") backTo(here, `“${title}” wasn't moved: ${out.why ?? "the course didn't take it"}.`);
  let said = direction === "in"
    ? (out.state === "done" ? `“${title}” is in Private now: never published.` : `“${title}” is being moved into Private; the course list follows in a few seconds.`)
    : termPlace(to)
      // Into This semester (closed-loop round 1, P-M2): its item is switched off in the same commit.
      ? (out.state === "done" ? `“${title}” is out of Private now, in This semester: switched off until you switch it on there, then published at the next Publish.` : `“${title}” is being moved out of Private into This semester (switched off until you switch it on there); the course list follows in a few seconds.`)
      : (out.state === "done" ? `“${title}” is out of Private now. It is public: a draft until someone marks it completed, then published at the next Publish.` : `“${title}” is being moved out of Private; the course list follows in a few seconds.`);
  // "Take it off the website now" (V5): a removal-only Publish of its old public places, once the move has landed.
  if (direction === "in" && form.get("removeNow") === "on") {
    if (!can(role, "publish.later")) said += " It leaves the website at the next Publish.";
    else if (out.state !== "done") said += " Once it has moved, take it off the website from Publish, or it leaves at the next Publish.";
    else {
      const { data: pub } = await supabase.from("published_files").select("path").eq("package_id", packageId).in("path", fromPublic);
      const live = ((pub ?? []) as Array<{ path: string }>).map((r) => r.path);
      if (live.length) {
        const { error } = await supabase.rpc("request_publish", { p: packageId, p_choices: { removeOnly: live } });
        said += error ? " It couldn't be taken off the website now; it leaves at the next Publish."
          : " Taking it off the website now; the website follows in a few minutes. Earlier published versions stay in your course's public history on GitHub.";
      }
    }
  }
  revalidatePath(`/workspace/${packageId}`, "layout");
  redirect(`${out.state === "done" ? docLink(packageId, to) : `/workspace/${packageId}/s/${direction === "in" ? "private/pages" : "course"}`}?m=${encodeURIComponent(said)}`);
}

export async function moveIntoPrivateAction(packageId: string, path: string, form: FormData): Promise<void> {
  await move(packageId, path, "in", form);
}

export async function moveOutOfPrivateAction(packageId: string, path: string, form: FormData): Promise<void> {
  await move(packageId, path, "out", form);
}
