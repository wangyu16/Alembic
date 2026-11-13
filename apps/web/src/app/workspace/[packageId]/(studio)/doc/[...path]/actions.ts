"use server";

import { newDocId, normalizePath } from "@alembic/package-contract";
import { enqueueSync, ownLandedVersion, syncQueueKey, SyncRefused } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import type { SendResult } from "@/lib/device-save/scheduler";
import type { OwnLanded as OwnLandedVersion } from "@/lib/orz-editor/own-landing";

async function signedIn() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

/** Send a document's text to the course: one queue row, checked against the permission matrix (A4). */
export async function syncDocAction(a: { packageId: string; path: string; text: string; baseVersion: string | null; syncId: string }): Promise<SendResult> {
  const { user } = await signedIn();
  if (!user) return { ok: false, retryable: false, reason: "Sign in again to sync." };
  const sql = directDb();
  if (!sql) return { ok: false, retryable: true, reason: "Syncing isn't available here." };
  try {
    await enqueueSync(sql, { actorId: user.id, packageId: a.packageId, syncId: a.syncId, files: [{ path: a.path, baseVersion: a.baseVersion, text: a.text }], fromOpenEditor: true });
    return { ok: true };
  } catch (e) {
    if (e instanceof SyncRefused) return { ok: false, retryable: false, reason: e.reason };
    return { ok: false, retryable: true, reason: "Couldn't reach Alembic." };
  }
}

/** Another text file of the course, for an include in the preview (members only). */
export async function readCourseTextAction(packageId: string, path: string): Promise<string | null> {
  const { supabase, user } = await signedIn();
  if (!user) return null;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return null;
  let p: string;
  try { p = normalizePath(path); } catch { return null; }
  const c = await courseRepo(packageId);
  if (!c) return null;
  return c.repo.readFile(await c.repo.head(), p).catch((e) => { if (githubBusy(e)) return null; throw e; }); // RC.12: the include shows as unavailable
}

export async function mintUidAction(): Promise<string> {
  return newDocId();
}

/** The text of one version of a document (members only), for live updates in an open editor. */
export async function readVersionAction(packageId: string, path: string, commitSha: string, version: string, haveCommit?: string): Promise<string | null> {
  const { supabase, user } = await signedIn();
  if (!user) return null;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role || !/^[0-9a-f]{40}$/.test(commitSha)) return null;
  let p: string;
  try { p = normalizePath(path); } catch { return null; }
  const c = await courseRepo(packageId);
  // A version of an older commit than the one the editor shows is never brought in over it (Door F stage 2 audit
  // round 1 L1: a row recorded late, e.g. while keeping a course for offline use against a lagging head).
  if (c && haveCommit && /^[0-9a-f]{40}$/.test(haveCommit) && haveCommit !== commitSha
    && await c.client.isAncestor({ owner: c.owner, repo: c.name }, commitSha, haveCommit).catch(() => false)) return null;
  const text = c ? await c.repo.readFile(commitSha, p).catch((e) => { if (githubBusy(e)) return null; throw e; }) : null; // RC.12: the update arrives with the next one
  return text !== null && textVersion(text) === version ? text : null;
}

/**
 * The version of this page the course holds because of this person's sync with this id, when it holds exactly the text
 * they sent (landed, or kept on top when both changed), and the commit that holds it; else null. The open editor edits
 * on from it at once, so a Save now right after a save landed never goes from the version before it (2026-11-12).
 */
export async function ownLandedVersionAction(packageId: string, syncId: string, path: string, haveCommit?: string): Promise<OwnLandedVersion | null> {
  const { supabase, user } = await signedIn();
  if (!user || !/^[0-9a-f-]{36}$/i.test(syncId)) return null;
  // Still a member of this course (audit 1): a person removed meanwhile learns nothing more about it.
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return null;
  let p: string;
  try { p = normalizePath(path); } catch { return null; }
  const sql = directDb();
  if (!sql) return null;
  // The row's text and outcome are not readable by members (migration 0060): read on the server, for this person's
  // own sync only (the signed-in user, never a request field), and only its version leaves.
  try {
    const { rows } = await sql.query<{ status: string; payload: { files?: Array<{ path: string; text: string | null }> } | null; result: { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | null }>(
      `select status, payload, result from public.write_queue where package_id = $1 and kind = 'sync' and idem_key = $2 and actor_id = $3 limit 1`,
      [packageId, syncQueueKey(syncId), user.id]);
    const row = rows[0];
    if (!row) return null;
    const c = await courseRepo(packageId).catch(() => null);
    const own = await ownLandedVersion(row, p, async (version, commit) => {
      const { rows: v } = await sql.query(`select 1 from public.doc_versions where package_id = $1 and path = $2 and version = $3 and commit_sha = $4`, [packageId, p, version, commit]);
      if (v.length > 0) return true;
      // A text the page already had at an earlier commit is recorded there, not at this one (audit 1 LOW-4b): read
      // what this commit holds (rare: only after both changed).
      const text = c ? await c.repo.readFile(commit, p).catch(() => null) : null;
      return text !== null && textVersion(text) === version;
    });
    if (!own) return null;
    // Whether the editor's newest known commit is already past this one (a co-author's version it brought in after):
    // then it keeps that one (audit 1 LOW-4a).
    const behind = !!(own.commit && haveCommit && /^[0-9a-f]{40}$/.test(haveCommit) && haveCommit !== own.commit && c
      && !(await c.client.isAncestor({ owner: c.owner, repo: c.name }, haveCommit, own.commit).catch(() => true)));
    return behind ? { ...own, behind: true } : own;
  } catch {
    return null;
  }
}

/**
 * Where this person's sync with this id is: on its way into the course (pending), landed (done), or not there (none). Resume asks this about the
 * text it kept, so it never resends what arrived (RC.17) and never mistakes a revert for an arrival (audit r5 MEDIUM-1).
 */
export async function syncStatusAction(packageId: string, syncId: string): Promise<"pending" | "done" | "none"> {
  const { supabase, user } = await signedIn();
  if (!user || !/^[0-9a-f-]{36}$/i.test(syncId)) return "none";
  const { data, error } = await supabase.from("write_queue").select("status").eq("package_id", packageId).eq("idem_key", syncQueueKey(syncId)).eq("actor_id", user.id).limit(1);
  if (error) throw new Error("couldn't check");
  const st = (data ?? [])[0]?.status as string | undefined;
  return st === "done" ? "done" : st === "queued" || st === "processing" || st === "retry" ? "pending" : "none";
}
