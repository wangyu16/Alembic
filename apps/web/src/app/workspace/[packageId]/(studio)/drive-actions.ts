"use server";

import type { Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { githubBusy } from "@/lib/github-busy";
import { runDriveOp } from "@/lib/file-drive-server";
import type { DriveOp, DriveResult } from "@/lib/file-drive-types";

/**
 * One file drive operation (docs/specs/v3/file-drive-v3.md): move, rename or delete, in any of the course's places.
 * The signed-in person and their role come from the session, never the request; the plan is made again on the server
 * at the course's newest version and sent as ONE change through the one write path. The answer is words for the page
 * to say next to its selection bar (UI-3); the page's data follows without a reload (the drive refreshes it).
 */
export async function driveAction(packageId: string, op: DriveOp): Promise<DriveResult> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Sign in again, then try." };
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return { ok: false, message: "That course can't be found." };
  try {
    // No revalidatePath here: it re-rendered the whole section page inside this answer (the course read again, every
    // place listed) before the person was told anything; the drive reads the page again itself once the change has
    // landed (router.refresh), so the answer comes as soon as the change does (rename speed, 2026-12-10).
    return await runDriveOp(packageId, { id: user.id, role: role as Role }, op);
  } catch (e) {
    if (githubBusy(e)) return { ok: false, message: "GitHub is limiting how often Alembic may read this course right now; nothing was changed. Please try again in a few minutes." };
    throw e;
  }
}
