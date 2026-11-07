"use server";
/**
 * Adapt a published course into a new course of one's own (docs/specs/v3/adapt-suggest-update-v3.md §2): find it by
 * its address, then make the copy in the person's own GitHub account, credited, with its link to the original.
 */
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { courseMaker, recordNewCourse } from "@/lib/course-create";
import { adaptCourse } from "@/lib/adapt-course";
import { checkUserRateLimit } from "@/lib/rate-limit-server";
import { linkAdapted, readUpstream, resolveCourseAddress } from "@/lib/upstream";

async function signedIn(): Promise<string> {
  if (!v3Enabled()) redirect("/workspace");
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  return user!.id;
}

/** Find the course an address names; the workspace then shows it for confirmation. */
export async function findCourseToAdaptAction(form: FormData): Promise<void> {
  await signedIn();
  const found = await resolveCourseAddress(String(form.get("address") ?? ""));
  redirect(found ? `/workspace?adapt=${encodeURIComponent(found.id)}#adapt` : `/workspace?adaptm=${encodeURIComponent("No published course was found at that address.")}#adapt`);
}

/** Make the copy (about a minute for a large course). */
export async function adaptCourseV3Action(upstreamId: string, form: FormData): Promise<void> {
  const userId = await signedIn();
  // Each adaptation reads a whole course and makes a repository: a few an hour per person (audit r1 M2).
  const gate = await checkUserRateLimit("adapt", userId);
  if (!gate.ok) redirect(`/workspace?adapt=${encodeURIComponent(upstreamId)}&adaptm=${encodeURIComponent(`You've adapted several courses just now. Please try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minutes.`)}#adapt`);
  const r = await adaptCourse({ upstreamId, title: String(form.get("title") ?? "") }, {
    upstream: (id, reader) => readUpstream(id, reader),
    maker: () => courseMaker(userId),
    record: (i) => recordNewCourse({ userId, ...i }),
    link: (i) => linkAdapted(userId, i),
  });
  if (!r.ok) redirect(`/workspace?adapt=${encodeURIComponent(upstreamId)}&adaptm=${encodeURIComponent([r.message, ...(r.problems ?? [])].join(" ").slice(0, 600))}#adapt`);
  redirect(`/workspace/${r.ok ? r.packageId : ""}/course?m=${encodeURIComponent(`Adapted: your own copy, with every page a draft. “Course sharing” in the More menu shows the original, its updates, and suggesting back.`)}`);
}
