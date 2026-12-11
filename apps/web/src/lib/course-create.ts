import "server-only";
/**
 * The workspace's one way to make a new course (both the New course form and Bring in from my computer, §7.5a):
 * who may, where its repository goes (the person's own GitHub account through their App installation), how its
 * first version is committed, and how the course is then recorded. The repository itself is made by
 * makeCourseRepo / createCourseRepoV3 in package-ops.
 */
import { INLINE_TEXT_MAX_BYTES, installationState, type ChainFile, type GitHubClient } from "@alembic/github-bridge";
import type { WorkingManifestV3 } from "@alembic/package-contract";
import { SqlQueueStore, type CourseRepoDeps, type CourseRepoPlace } from "@alembic/package-ops";
import { clientForInstallation, githubConfig } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";
import { directDb } from "@/lib/db";
import { isTemplateUnreachable } from "@/lib/course-make-failure";
import { recordSetupProblem, resolveSetupProblem } from "@/lib/setup-problems";

export type CourseMaker =
  | { ok: false; reason: "unconfigured" | "connect" | "failed" | "gone" }
  | { ok: true; place: CourseRepoPlace; installationId: number; authorName: string | null; deps: CourseRepoDeps; reader?: GitHubClient };

/** What's needed to make a course for this person, or why it can't be made yet. */
export async function courseMaker(userId: string): Promise<CourseMaker> {
  const cfg = githubConfig();
  const admin = createServiceClient();
  if (!cfg || !admin) return { ok: false, reason: "unconfigured" };
  const { data: profile } = await admin.from("profiles").select("github_installation_id, github_username, display_name").eq("id", userId).maybeSingle();
  const installationId = profile?.github_installation_id as number | null;
  const owner = profile?.github_username as string | null;
  if (!installationId || !owner) return { ok: false, reason: "connect" };
  let client: Awaited<ReturnType<typeof clientForInstallation>>;
  try {
    client = await clientForInstallation(cfg, installationId);
  } catch (e) {
    console.error("courseMaker:", (e as Error).message);
    // The recorded installation GitHub no longer has (uninstalled) or has paused: forget it, so the person is offered
    // Connect GitHub again (a new installation is found and recorded then). A GitHub hiccup is never read as this.
    let state: Awaited<ReturnType<typeof installationState>> | null = null;
    try { state = await installationState({ appId: cfg.appId, privateKey: cfg.privateKey, installationId }); } catch { state = null; }
    if (state === "gone" || state === "suspended") {
      await admin.from("profiles").update({ github_installation_id: null }).eq("id", userId).eq("github_installation_id", installationId);
      return { ok: false, reason: "gone" };
    }
    return { ok: false, reason: "failed" };
  }
  const deps: CourseRepoDeps = {
    // A template the person's installation can't use is Alembic's setup problem (G9 critic 3): the operator is told
    // (the health page); a course made shows it fixed.
    generateFromTemplate: async (i) => {
      try {
        const made = await client.generateFromTemplate(i);
        void resolveSetupProblem("course_template");
        return made;
      } catch (e) {
        if (isTemplateUnreachable(e)) await recordSetupProblem("course_template", `${i.templateOwner}/${i.templateRepo} can't be used to make a course in ${i.owner}'s account: ${(e as Error).message}`);
        throw e;
      }
    },
    waitForHead: async (coords) => {
      // GitHub fills a generated repo shortly after the call returns.
      for (const ms of [500, 1000, 2000, 3000, 4000, 5000, 0]) {
        try { return (await client.getBranchHead(coords)).commitSha; } catch (e) { if (ms === 0) throw e; }
        await new Promise((r) => setTimeout(r, ms));
      }
      throw new Error("the new repository did not become ready");
    },
    commit: async (coords, i) => {
      // Pictures and large texts go up as blobs first: a tree request carrying tens of MB inline is refused by GitHub.
      const files: ChainFile[] = [];
      for (const f of i.files) {
        if ("content" in f && Buffer.byteLength(f.content, "utf8") <= INLINE_TEXT_MAX_BYTES) files.push({ path: f.path, content: f.content });
        else files.push({ path: f.path, blobSha: await client.uploadBlob(coords, "content" in f ? new TextEncoder().encode(f.content) : f.bytes) });
      }
      return (await client.commitChain({ coords, branch: "main", expectedHead: i.expectedHead, steps: [{ message: i.message, files }] })).head;
    },
  };
  // `reader`: the person's own installation, which also reads public repositories (adapting reads the original with it).
  return { ok: true, place: { owner, templateOwner: cfg.templateOwner, privateTemplate: cfg.privateTemplate }, installationId, authorName: (profile?.display_name as string | null) ?? null, deps, reader: client };
}

/**
 * Record a course whose repository was just made: the course, its installation, and its first commit as Alembic's
 * own (Door C must never undo it as a change made on GitHub). False when the course couldn't be recorded.
 */
export async function recordNewCourse(i: {
  userId: string; installationId: number; packageId: string; title: string; manifest: WorkingManifestV3;
  repo: { owner: string; name: string }; head: string; ownMessage: string;
}): Promise<boolean> {
  const admin = createServiceClient();
  if (!admin) return false;
  const { error } = await admin.from("packages").insert({
    id: i.packageId, owner_id: i.userId, title: i.title, manifest: i.manifest, storage: "github",
    private_repo: { owner: i.repo.owner, name: i.repo.name },
  });
  if (error) { console.error("recordNewCourse:", error.message); return false; }
  // The first version is recorded as Alembic's own BEFORE the course is tied to its installation, which is what lets
  // Door C see the course at all: its first push can never be read as a change made outside Alembic (blind round A M5).
  const sql = directDb();
  if (sql) await new SqlQueueStore(sql).recordOwnCommit(i.packageId, i.head, i.ownMessage);
  await admin.from("course_installations").insert({ package_id: i.packageId, installation_id: i.installationId });
  return true;
}
