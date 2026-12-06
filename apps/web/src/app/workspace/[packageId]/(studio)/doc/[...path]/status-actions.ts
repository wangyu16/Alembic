"use server";

import { can, canWritePath, normalizePath, type Role, type StatusChange } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { queueCourseOp } from "@/lib/course-op";
import { statusTag } from "@/lib/pending-status";

/**
 * One page's status from the document itself (family SITE-TYPE-CONTRACT §7): no page reload, so the
 * editor stays as it is. The worker applies it as a course operation and re-checks the right.
 */
export async function setDocStatusAction(packageId: string, rawPath: string, status: StatusChange): Promise<{ ok: boolean; message?: string }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Please sign in again." };
  const { data: roleRaw } = await supabase.rpc("course_role", { p: packageId });
  const role = (roleRaw ?? "none") as Role;
  let path: string;
  try { path = normalizePath(rawPath); } catch { return { ok: false, message: "That page can't be found." }; }
  if ((status === "withdrawn" || status === "public") && !can(role, "edit.course-files")) return { ok: false, message: "Only the owner or deputy takes pages off the website." };
  if (!canWritePath(role, path)) return { ok: false, message: "You can't change this page." };
  // The page names itself in the queue key (members can read it), so a reload before the worker has applied the
  // change still shows it (pendingStatus).
  const ok = await queueCourseOp(packageId, user.id, { op: "setStatus", paths: [path], status }, statusTag(status, path));
  return ok ? { ok: true } : { ok: false, message: "That can't be changed right now; try again." };
}

/**
 * "Take it off the website now" (course-map-v3 V5): a removal-only Publish of this page, which is taken off the website
 * and still public. Only the owner or deputy; anyone else is told it leaves at the next Publish.
 */
export async function removeNowAction(packageId: string, rawPath: string): Promise<{ ok: boolean; message: string }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Please sign in again." };
  const { data: roleRaw } = await supabase.rpc("course_role", { p: packageId });
  if (!can((roleRaw ?? "none") as Role, "publish.later")) return { ok: false, message: "It leaves the website at the next Publish (only the owner or deputy can take it off now)." };
  let path: string;
  try { path = normalizePath(rawPath); } catch { return { ok: false, message: "That page can't be found." }; }
  const { error } = await supabase.rpc("request_publish", { p: packageId, p_choices: { removeOnly: [path] } });
  if (error) {
    return { ok: false, message: error.code === "55006" && /status change/.test(error.message) ? "Its status is still being saved. Try again in a few seconds."
      : error.code === "55006" ? "Publish is running now; the page leaves at the next Publish." : "That couldn't be started. Try again." };
  }
  return { ok: true, message: "Taking it off the website now; the website follows in a few minutes. Earlier published versions stay in your course's public history on GitHub." };
}
