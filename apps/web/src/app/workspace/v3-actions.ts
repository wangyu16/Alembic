"use server";

import { redirect } from "next/navigation";
import { assistantReleaseFor, DEFAULT_SITE_TYPE, definitionOf, harnessFor } from "@alembic/package-contract";
import { courseLicences } from "@/lib/site-type-words";
import { createCourseRepoV3 } from "@alembic/package-ops";
import { clientForInstallation, githubConfig } from "@/lib/github";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { v3Enabled } from "@/lib/db";
import { courseMaker, recordNewCourse } from "@/lib/course-create";
import { recordDocVersion } from "@/lib/course-v3";
import { checkGithub, connectGithub } from "@/lib/github-connect";
import { classifyMakeFailure } from "@/lib/course-make-failure";

/**
 * Create a v3 course (testing): its working repo is generated into the
 * person's own GitHub account through their App installation, then the
 * course and its installation are recorded. The person must have connected
 * GitHub (the installation is verified as their own when it is recorded).
 */
export async function createCourseV3Action(formData: FormData): Promise<void> {
  if (!v3Enabled()) redirect("/workspace");
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const title = String(formData.get("title") ?? "").trim().slice(0, 200);
  // One of the course type's licences (its `licences.choices`).
  const chosen = String(formData.get("license") ?? "");
  const license = courseLicences().choices.some((c) => c.id === chosen) ? { success: true as const, data: chosen } : { success: false as const };
  // One title per line: someone who knows their table of contents sets up the whole course at once (RC.26).
  const chapters = String(formData.get("chapters") ?? "").split(/\r?\n/).map((t) => t.trim()).filter(Boolean);
  if (chapters.length > 30) redirect("/workspace?notice=too-many");
  const startParts = formData.get("start") === "on";
  if (!title || !license.success) redirect("/workspace?notice=missing");

  const admin = createServiceClient();
  if (!admin) redirect("/workspace?notice=unconfigured");
  // A repeated press (or double click) while the first one is still working: go to the course it made.
  const { data: recent } = await admin.from("packages").select("id").eq("owner_id", user.id).eq("title", title)
    .gte("created_at", new Date(Date.now() - 2 * 60_000).toISOString()).order("created_at", { ascending: false }).limit(1);
  if (recent?.[0]) redirect(`/workspace/${recent[0].id as string}/course`);
  let maker = await courseMaker(user.id);
  // GitHub not connected yet (the first course): connect it in this same press, or go to GitHub to install the App;
  // the form is kept in the browser and the course is created on the way back (G9 blind run).
  // A recorded installation GitHub no longer has ("gone", now forgotten): a new one installed since is found here;
  // otherwise a plain message with Connect GitHub, never a silent trip to GitHub's page (G9 critic 2).
  if (!maker.ok && (maker.reason === "connect" || maker.reason === "gone")) {
    const c = await connectGithub(user!);
    if (c.kind === "install") redirect(maker.reason === "gone" ? "/workspace?notice=gone" : c.url);
    if (c.kind !== "connected") redirect(`/workspace?notice=${c.kind === "failed" ? "failed-connect" : c.kind}`);
    maker = await courseMaker(user.id);
  }
  if (!maker.ok) redirect(`/workspace?notice=${maker.reason === "failed" ? "unreachable" : maker.reason}`);

  // A new course starts up to date with the pinned release of its type's tools: no update is offered for it (D5/D6).
  const release = assistantReleaseFor(DEFAULT_SITE_TYPE, process.env["ALEMBIC_ASSISTANT_PINS"]);
  let created: Awaited<ReturnType<typeof createCourseRepoV3>>;
  try {
    created = await createCourseRepoV3(
      { title, ...maker.place, license: license.data, chapters, startParts, authorName: maker.authorName ?? undefined, ...(release ? { harness: harnessFor(release) } : {}) },
      maker.deps,
    );
  } catch (e) {
    console.error("createCourseV3:", (e as Error).message);
    // Why, in plain words (G9 critic 3): a template that can't be reached is ours (course-create.ts told the operator).
    const why = classifyMakeFailure(e);
    redirect(`/workspace?notice=${why === "unknown" ? "failed" : why}`);
  }

  const recorded = await recordNewCourse({ userId: user.id, installationId: maker.installationId, packageId: created.packageId, title, manifest: created.manifest, repo: created.repo, head: created.head, ownMessage: `Created “${title}”` });
  if (!recorded) redirect("/workspace?notice=failed");
  // The first unit document the site type lists (its website order), as made for the new course.
  const def = definitionOf(created.manifest);
  const first = def.documents.find((d) => d.scope === "unit" && d.id === def.website?.unitLinks?.[0]) ?? def.documents.find((d) => d.scope === "unit");
  const [pre, post] = first ? first.path.split("{unit}") : ["", ""];
  const guide = first ? created.files.find((f) => f.startsWith(pre!) && f.endsWith(post!)) : undefined;
  const cfg = githubConfig();
  if (guide && cfg) {
    const c = await clientForInstallation(cfg, maker.installationId);
    const text = await c.getFileAtRef({ owner: created.repo.owner, repo: created.repo.name }, guide, created.head);
    if (text !== null) await recordDocVersion(created.packageId, guide, text, created.head);
  }
  redirect(`/workspace/${created.packageId}/course`);
}

/**
 * Connect GitHub without relying on GitHub's redirect (it doesn't come back
 * for an account where the App is already installed): ask GitHub, as the App,
 * for the installation on the person's own account and record it if it is
 * theirs (same ownership check as /api/github/installed). Not installed yet →
 * GitHub's install page, whose redirect records it.
 */
export async function connectGithubAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const r = await connectGithub(user!);
  if (r.kind === "install") redirect(r.url);
  redirect(`/workspace?notice=${r.kind}`);
}

/** The workspace's "Check" next to "GitHub connected as …": is the connection still there, paused, or gone? */
export async function checkGithubAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  redirect(`/workspace?notice=${await checkGithub(user!)}`);
}
