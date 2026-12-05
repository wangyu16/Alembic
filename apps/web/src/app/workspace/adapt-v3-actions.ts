"use server";
/**
 * Adapt a published course into a new course of one's own (docs/specs/v3/adapt-suggest-update-v3.md §2): find it by
 * its address, then make the copy in the person's own GitHub account, credited, with its link to the original.
 */
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { assistantReleaseFor, harnessFor, SITE_TYPES } from "@alembic/package-contract";
import { connectGithub, PENDING_ADAPT_COOKIE } from "@/lib/github-connect";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { courseMaker, recordNewCourse } from "@/lib/course-create";
import { adaptCourse } from "@/lib/adapt-course";
import { checkUserRateLimit } from "@/lib/rate-limit-server";
import { linkAdapted, readUpstream, resolveCourseAddress, whyNotAdaptable } from "@/lib/upstream";

async function signedIn(): Promise<string> {
  if (!v3Enabled()) redirect("/workspace");
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  return user!.id;
}

/** Find the course an address names; the workspace then shows it for confirmation. */
export async function findCourseToAdaptAction(form: FormData): Promise<void> {
  const userId = await signedIn();
  const address = String(form.get("address") ?? "");
  const found = await resolveCourseAddress(address);
  // Not found: why, in plain words (blind round G9, A1); a member of that course reads the actual reason.
  redirect(found ? `/workspace?adapt=${encodeURIComponent(found.id)}#adapt` : `/workspace?adaptm=${encodeURIComponent(await whyNotAdaptable(address, userId))}#adapt`);
}

const PAUSED = "The Alembic App is paused on your GitHub account, so Alembic can't reach it. Resume it on GitHub (Settings, then Applications), then try again.";

const back = (upstreamId: string, title: string, message: string): never =>
  redirect(`/workspace?adapt=${encodeURIComponent(upstreamId)}&t=${encodeURIComponent(title.slice(0, 200))}&adaptm=${encodeURIComponent(message.slice(0, 600))}#adapt`);

/** Make the copy (about a minute for a large course). The title typed is kept whatever happens (blind round A H1). */
export async function adaptCourseV3Action(upstreamId: string, form: FormData): Promise<void> {
  const userId = await signedIn();
  await runAdapt(userId, upstreamId, String(form.get("title") ?? ""));
}

async function runAdapt(userId: string, upstreamId: string, title: string): Promise<never> {
  // Each adaptation reads a whole course and makes a repository: a few an hour per person (audit r1 M2).
  const gate = await checkUserRateLimit("adapt", userId);
  if (!gate.ok) back(upstreamId, title, `You've adapted several courses just now. Please try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minutes.`);
  // A copy starts up to date with the pinned release of its type's tools, as a new course does (blind round A M2).
  const harness = (typeKey: string) => {
    const release = assistantReleaseFor(typeKey, process.env["ALEMBIC_ASSISTANT_PINS"]);
    const t = SITE_TYPES.get(typeKey);
    return release && t ? harnessFor(release, t.definition) : undefined;
  };
  const r = await adaptCourse({ upstreamId, title, harness }, {
    upstream: (id, reader) => readUpstream(id, reader),
    maker: () => courseMaker(userId),
    record: (i) => recordNewCourse({ userId, ...i }),
    link: (i) => linkAdapted(userId, i),
  });
  (await cookies()).delete(PENDING_ADAPT_COOKIE);
  if (!r.ok) back(upstreamId, title, [r.message, ...(r.problems ?? [])].join(" "));
  redirect(`/workspace/${r.ok ? r.packageId : ""}/course?m=${encodeURIComponent(`Adapted: your own copy, with every page a draft. “Course sharing” in the More menu shows the original, its updates, and suggesting back.`)}`);
}

/**
 * Adapt for someone who hasn't connected GitHub yet (blind round A H1): one click connects it and goes on. When the
 * App is already on their account, the copy is made at once; otherwise GitHub's install page comes first, and on the
 * way back the same form opens with the title they typed.
 */
export async function connectAndAdaptAction(upstreamId: string, form: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !v3Enabled()) redirect("/signin");
  const title = String(form.get("title") ?? "").slice(0, 200);
  (await cookies()).set(PENDING_ADAPT_COOKIE, JSON.stringify({ id: upstreamId, title, uid: user!.id }), { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 });
  const c = await connectGithub(user!);
  if (c.kind === "install") redirect(c.url);
  if (c.kind !== "connected") back(upstreamId, title, c.kind === "not-yours"
    ? "The Alembic App on that GitHub account belongs to another person. Sign in with the account it's installed on."
    : c.kind === "paused" ? PAUSED : "GitHub couldn't be connected just now. Please try again.");
  await runAdapt(user!.id, upstreamId, title);
}
