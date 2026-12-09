"use server";

import { newDocId, normalizePath } from "@alembic/package-contract";
import { enqueueSync, syncQueueKey, SyncRefused } from "@alembic/package-ops";
import { ownLandedOf, ownSyncRow } from "@/lib/own-landed";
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
/** An open editor never takes in a version of an older commit than the one it shows (Door F stage 2 audit round 1 L1). */
export async function readVersionAction(packageId: string, path: string, commitSha: string, version: string, haveCommit?: string): Promise<string | null> {
  const r = await readLiveVersionAction(packageId, path, commitSha, version, haveCommit);
  return r && r !== "skip" ? r.text : null;
}

/**
 * The same, saying why there is no text (lib/orz-editor/live-read.ts): "skip" when this version is never to be taken
 * (not a member, an older commit than the editor's, a commit that doesn't hold that version); null when it can't be read
 * just now (the course's host busy, the commit just made and not readable yet, a failed read): the editor tries again.
 */
export async function readLiveVersionAction(packageId: string, path: string, commitSha: string, version: string, haveCommit?: string): Promise<{ text: string } | "skip" | null> {
  const { supabase, user } = await signedIn();
  if (!user) return "skip";
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role || !/^[0-9a-f]{40}$/.test(commitSha)) return "skip";
  let p: string;
  try { p = normalizePath(path); } catch { return "skip"; }
  const c = await courseRepo(packageId);
  if (!c) return null;
  // A version of an older commit than the one the editor shows is never brought in over it (Door F stage 2 audit
  // round 1 L1: a row recorded late, e.g. while keeping a course for offline use against a lagging head).
  if (haveCommit && /^[0-9a-f]{40}$/.test(haveCommit) && haveCommit !== commitSha
    && await c.client.isAncestor({ owner: c.owner, repo: c.name }, commitSha, haveCommit).catch(() => false)) return "skip";
  const text = await c.repo.readFile(commitSha, p).catch(() => null); // busy or failed: tried again (live-read.ts)
  if (text === null) return null;
  return textVersion(text) === version ? { text } : "skip";
}

/**
 * The version of this page the course holds because of this person's sync with this id, when it holds exactly the text
 * they sent (landed, or kept on top when both changed), and the commit that holds it; else null. The open editor edits
 * on from it at once, so a Save now right after a save landed never goes from the version before it (2026-11-12).
 * Since the save-speed work (2026-12-08) the editor learns this with the wait itself (`GET …/sync`); this stays as its
 * fallback.
 */
export async function ownLandedVersionAction(packageId: string, syncId: string, path: string, haveCommit?: string): Promise<OwnLandedVersion | null> {
  const { user } = await signedIn();
  if (!user || !/^[0-9a-f-]{36}$/i.test(syncId)) return null;
  const sql = directDb();
  if (!sql) return null;
  try {
    const row = await ownSyncRow(sql, { packageId, userId: user.id, syncId });
    return row ? await ownLandedOf(sql, packageId, row, path, haveCommit) : null;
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
