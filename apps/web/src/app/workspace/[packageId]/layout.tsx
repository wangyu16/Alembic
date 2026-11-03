import { headers } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { isStudioPath } from "@/lib/studio";
import { loadStudioOutline, type StudioOutline } from "@/lib/studio-outline";
import { getRenderTheme } from "@/lib/theme";
import { githubBusy } from "@/lib/github-busy";
import { StudioShell } from "./studio-shell";

/**
 * A v3 course's studio (workspace UI v3): its pages live inside one full-screen shell (a compact bar, the outline
 * rail, the page area). Other pages under a course (the old model's) pass straight through. The layout persists
 * while the person moves between the course's pages, so the outline is read once per visit.
 */
export default async function CourseLayout({ children, params }: { children: React.ReactNode; params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  if (!v3Enabled() || !isStudioPath((await headers()).get("x-pathname"))) return children;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Signed out or not a member: the page itself sends the person on (sign in, or back to the workspace).
  if (!user) return children;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return children;
  const [{ data: course }, { data: needs }, theme] = await Promise.all([
    supabase.from("packages").select("title").eq("id", packageId).maybeSingle(),
    supabase.from("needs_you").select("addressed_to").eq("package_id", packageId).in("state", ["waiting", "shown"]),
    getRenderTheme(),
  ]);
  const needsYou = ((needs ?? []) as Array<{ addressed_to: string[] }>).filter((n) => n.addressed_to.length === 0 || n.addressed_to.includes(user.id)).length;
  let outline: StudioOutline | null = null;
  try {
    outline = await loadStudioOutline(packageId);
  } catch (e) {
    if (!githubBusy(e)) console.error("studio outline:", (e as Error).message);
    // The page still opens; the outline says it can't be read now.
  }
  const handle = (user.user_metadata?.["user_name"] as string | undefined) ?? (user.user_metadata?.["full_name"] as string | undefined) ?? null;
  return (
    <StudioShell packageId={packageId} title={(course?.title as string | undefined) ?? "Course"} role={role as string} needsYou={needsYou} outline={outline} handle={handle} theme={theme}>
      {children}
    </StudioShell>
  );
}
