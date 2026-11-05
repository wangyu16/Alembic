"use server";

import { redirect } from "next/navigation";
import { assistantReleaseFor, DEFAULT_SITE_TYPE, harnessFor, siteType } from "@alembic/package-contract";
import { courseLicences } from "@/lib/site-type-words";
import { createCourseRepoV3 } from "@alembic/package-ops";
import { findUserInstallation } from "@alembic/github-bridge";
import { githubUserIdOf, installationOwnership } from "@/lib/github-installation-owner";
import { clientForInstallation, githubConfig } from "@/lib/github";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { v3Enabled } from "@/lib/db";
import { courseMaker, recordNewCourse } from "@/lib/course-create";
import { recordDocVersion } from "@/lib/course-v3";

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
  if (chapters.length > 30) redirect("/workspace?v3=too-many");
  const startParts = formData.get("start") === "on";
  if (!title || !license.success) redirect("/workspace?v3=missing");

  const admin = createServiceClient();
  if (!admin) redirect("/workspace?v3=unconfigured");
  // A repeated press (or double click) while the first one is still working: go to the course it made.
  const { data: recent } = await admin.from("packages").select("id").eq("owner_id", user.id).eq("title", title)
    .gte("created_at", new Date(Date.now() - 2 * 60_000).toISOString()).order("created_at", { ascending: false }).limit(1);
  if (recent?.[0]) redirect(`/workspace/${recent[0].id as string}/course`);
  const maker = await courseMaker(user.id);
  if (!maker.ok) redirect(`/workspace?v3=${maker.reason}`);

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
    redirect("/workspace?v3=failed");
  }

  const recorded = await recordNewCourse({ userId: user.id, installationId: maker.installationId, packageId: created.packageId, title, manifest: created.manifest, repo: created.repo, head: created.head, ownMessage: `Created “${title}”` });
  if (!recorded) redirect("/workspace?v3=failed");
  // The first unit document the site type lists (its website order), as made for the new course.
  const def = siteType(DEFAULT_SITE_TYPE).definition;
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
  const cfg = githubConfig();
  const admin = createServiceClient();
  if (!cfg || !admin) redirect("/workspace?v3=unconfigured");
  const gh = (user.identities ?? []).find((i) => i.provider === "github");
  const login = typeof gh?.identity_data?.["user_name"] === "string" ? (gh.identity_data["user_name"] as string) : null;
  const install = `https://github.com/apps/${cfg.appSlug}/installations/new`;
  if (!login) redirect(install);
  let found: Awaited<ReturnType<typeof findUserInstallation>> = null;
  try {
    found = await findUserInstallation({ appId: cfg.appId, privateKey: cfg.privateKey, login });
  } catch {
    redirect("/workspace?v3=failed");
  }
  if (!found) redirect(install);
  if (installationOwnership(found.account, githubUserIdOf(user)) !== "own") redirect("/workspace?v3=not-yours");
  await admin.from("profiles").update({ github_installation_id: found.id, github_username: found.account.login }).eq("id", user.id);
  redirect("/workspace?v3=connected");
}
