import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { loadStudioOutline, type StudioOutline } from "@/lib/studio-outline";
import { getRenderTheme } from "@/lib/theme";
import { githubBusy } from "@/lib/github-busy";
import { StudioShell } from "./studio-shell";
import { raiseUpdateOffer, retireOldOffers } from "@/lib/update-offer";
import { refreshUpstream } from "@/lib/upstream";
import { openHandout } from "@/lib/handout";
import { HandoutBanner } from "./handout-banner";

/**
 * A v3 course's studio (workspace UI v3): the pages of this route group live inside one full-screen shell (a compact
 * bar, the outline rail, the page area). Pages outside the group (the old model's) never get it. The layout persists
 * while the person moves between the course's pages, so the outline is read once per visit.
 */
export default async function CourseLayout({ children, panel, params }: { children: React.ReactNode; panel?: React.ReactNode; params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  if (!v3Enabled()) return children;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Signed out or not a member: the page itself sends the person on (sign in, or back to the workspace).
  if (!user) return children;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return children;
  let outline: StudioOutline | null = null;
  try {
    outline = await loadStudioOutline(packageId);
  } catch (e) {
    if (!githubBusy(e)) console.error("studio outline:", (e as Error).message);
    // The page still opens; the outline says it can't be read now.
  }
  // The course type's update, offered to the owner and deputy when they open the course (D5): raised here, once per release.
  if (outline && (role === "owner" || role === "deputy")) await raiseUpdateOffer(packageId, outline.harness, outline.typeKey).catch((e) => console.error("update offer:", (e as Error).message));
  // The original's updates and notices, for a course adapted from another (§8.6 #30): database only, except once after
  // each Publish of the original.
  if (role === "owner" || role === "deputy") await refreshUpstream(packageId, user.id).catch((e) => console.error("upstream:", (e as Error).message));
  await retireOldOffers(packageId);
  // A course handed to a computer says so on every page (design §7.5 b).
  const handout = await openHandout(packageId).catch(() => null);
  const [{ data: course }, { data: needs }, theme] = await Promise.all([
    supabase.from("packages").select("title").eq("id", packageId).maybeSingle(),
    supabase.from("needs_you").select("addressed_to, payload, answer").eq("package_id", packageId).in("state", ["waiting", "shown"]),
    getRenderTheme(),
  ]);
  // The count is of what waits for an answer: a set of questions counts each question not yet answered.
  type Need = { addressed_to: string[]; payload: { digest?: boolean; questions?: Array<{ id: string }> } | null; answer: { answers?: Record<string, unknown> } | null };
  const needsYou = ((needs ?? []) as Need[])
    .filter((n) => n.addressed_to.length === 0 || n.addressed_to.includes(user.id))
    .reduce((sum, n) => sum + (n.payload?.digest && n.payload.questions?.length ? Math.max(1, n.payload.questions.filter((q) => !(n.answer?.answers && q.id in n.answer.answers)).length) : 1), 0);
  const handle = (user.user_metadata?.["user_name"] as string | undefined) ?? (user.user_metadata?.["full_name"] as string | undefined) ?? null;
  return (
    <StudioShell packageId={packageId} userId={user.id} title={(course?.title as string | undefined) ?? "Course"} role={role as string} needsYou={needsYou} outline={outline} handle={handle} theme={theme}>
      {handout ? <HandoutBanner packageId={packageId} name={handout.name} at={handout.at} mine={handout.by === user.id} returning={handout.state === "returning"} /> : null}
      {children}
      {/* The side panel (assistant, Needs you) opened from a course page; the page stays beneath it. */}
      {panel}
    </StudioShell>
  );
}
