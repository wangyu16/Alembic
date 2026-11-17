/**
 * Adapt a published v3 course into a new course of one's own (docs/specs/v3/adapt-suggest-update-v3.md §2; design
 * §8.1 #6): the original's published files, checked as a course brought in is, made into a new course through the
 * workspace's one creation path, with "Adapted from “…” by …" as its first version and its link to the original
 * recorded (in the repository's .alembic/upstream.json, and in the database for queries).
 *
 * The dependencies are passed in, so the whole path runs in tests without GitHub or a database.
 */
import { classifyMakeFailure, MAKE_FAILURE_WORDS } from "./course-make-failure";
import { newPackageId, siteTypeKeyOf } from "@alembic/package-contract";
import type { PublicReader } from "./upstream";
import { makeCourseRepo, planAdaptation, type CourseRepoDeps, type CourseRepoPlace, type FirstFile, type ImportPlan, type LineageEntry, type UpstreamSnapshot } from "@alembic/package-ops";

export type UpstreamRead =
  | { ok: true; snapshot: UpstreamSnapshot; ownerId: string | null }
  | { ok: false; message: string };

export interface AdaptDeps {
  /**
   * The original as published (its last Publish), read with the adapting person's own installation (`reader`), or why
   * it can't be adapted (not v3, unpublished, archived…).
   */
  upstream(upstreamId: string, reader: PublicReader | null): Promise<UpstreamRead>;
  maker(): Promise<{ ok: false; reason: "unconfigured" | "connect" | "failed" | "gone" } | { ok: true; place: CourseRepoPlace; installationId: number; authorName: string | null; deps: CourseRepoDeps; reader?: PublicReader }>;
  record(i: { packageId: string; title: string; installationId: number; manifest: ImportPlan["manifest"]; repo: { owner: string; name: string }; head: string; ownMessage: string }): Promise<boolean>;
  /** Record the link and each file's lineage (upstream_link_record), and the first versions of the texts (doc_versions). */
  link(i: { packageId: string; upstream: UpstreamSnapshot; ownerId: string | null; lineage: LineageEntry[]; head: string; texts: Array<{ path: string; text: string }> }): Promise<void>;
}

export type AdaptResult = { ok: true; packageId: string; title: string; files: number } | { ok: false; message: string; problems?: string[] };

const NOT_READY: Record<"unconfigured" | "connect" | "failed" | "gone", string> = {
  unconfigured: "Courses can't be created on this server yet.",
  connect: "Connect GitHub first (in the New course box), then adapt the course again.",
  failed: "GitHub couldn't be reached to make the course. Please try again.",
  gone: "Alembic can no longer reach your GitHub account: the Alembic App was removed from it or paused. Connect GitHub again (in the New course box), then adapt the course again.",
};

/** `harness`: the pinned release a copy of a course of this type starts up to date with (by the original's type), if any. */
export async function adaptCourse(i: { upstreamId: string; title?: string | null; now?: Date; harness?: (typeKey: string) => { name: string; version: string } | undefined }, deps: AdaptDeps): Promise<AdaptResult> {
  // Whether the person can make a course at all comes first: nothing of the original is read otherwise (audit r1 M2).
  const maker = await deps.maker();
  if (!maker.ok) return { ok: false, message: NOT_READY[maker.reason] };
  const read = await deps.upstream(i.upstreamId, maker.reader ?? null);
  if (!read.ok) return { ok: false, message: read.message };
  const title = i.title?.replace(/\s+/g, " ").trim().slice(0, 200) || read.snapshot.title;
  const packageId = newPackageId(title);
  // The copy follows the original's course type (its published settings; none recorded: the default type).
  const harness = i.harness?.(siteTypeKeyOf(read.snapshot.publicManifest));
  const planned = planAdaptation({ upstream: read.snapshot, packageId, title, adaptedAt: (i.now ?? new Date()).toISOString(), adopterName: maker.authorName ?? maker.place.owner, ...(harness ? { harness } : {}) });
  if (!planned.ok) return { ok: false, message: "This course can't be adapted:", problems: planned.problems.slice(0, 20) };
  const first: FirstFile[] = planned.plan.files.map((f) => ("text" in f ? { path: f.path, content: f.text } : { path: f.path, bytes: f.bytes }));
  let made: Awaited<ReturnType<typeof makeCourseRepo>>;
  try {
    made = await makeCourseRepo(maker.place, { packageId, title, message: planned.message, files: first }, maker.deps);
  } catch (e) {
    console.error("adapt:", (e as Error).message);
    // Why, in plain words (G9 critic 3); a template that can't be reached is ours, and the operator was told.
    const why = classifyMakeFailure(e);
    return { ok: false, message: why === "unknown" ? "The course couldn't be made. Please try again." : MAKE_FAILURE_WORDS[why] };
  }
  if (!(await deps.record({ packageId, title, installationId: maker.installationId, manifest: planned.plan.manifest, repo: made.repo, head: made.head, ownMessage: planned.message }))) {
    return { ok: false, message: "The course was made but couldn't be added to your courses. Please try again, or ask for help." };
  }
  try {
    const texts = planned.plan.files.filter((f): f is { path: string; text: string } => "text" in f && f.path !== "alembic.json" && !f.path.startsWith(".alembic/"));
    await deps.link({ packageId, upstream: read.snapshot, ownerId: read.ownerId, lineage: planned.lineage, head: made.head, texts });
  } catch (e) {
    // The course stands; its link is in the repository (.alembic/upstream.json) and can be recorded again.
    console.error("adapt link:", (e as Error).message);
  }
  return { ok: true, packageId, title, files: planned.lineage.length }; // pages taken from the original
}
