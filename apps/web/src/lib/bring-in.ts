/**
 * Bring in a course from my computer (design §7.5a, Door E case a): the only whole-course arrival. A zipped course
 * folder is unpacked safely (course-zip), checked as any write to a course is checked (planCourseImport: the site
 * type's places and kinds, pictures, sizes, checksums when given; Alembic's own files never taken; every page a
 * draft; a review history only when the course type's own chain check passes, FC-16 O6), then made into a new course
 * through the workspace's one creation path, with the history "Brought in from
 * <name>'s computer on <date>" as its first version. The pages the computer had marked completed are only offered.
 *
 * The dependencies are passed in, so the whole path runs in tests without GitHub or a database.
 */
import { classifyMakeFailure, MAKE_FAILURE_WORDS } from "./course-make-failure";
import { isRecordsPath, newPackageId, siteTypeKeyOf } from "@alembic/package-contract";
import {
  isLogPart, makeCourseRepo, plainChainProblems, planCourseImport, ReleaseUnavailable, type ChainCheck, type CourseRepoDeps, type CourseRepoPlace, type FirstFile, type ImportPlan,
} from "@alembic/package-ops";
import { readCourseZip } from "./course-zip";

export type BringInStage = "checking" | "creating";

export type BringInResult =
  | { ok: true; packageId: string; title: string; chapters: number; files: number; leftOut: ImportPlan["leftOut"]; suggested: number }
  | { ok: false; message: string; problems?: string[] };

export interface BringInDeps {
  /** Where and how the course's repository is made (courseMaker), or why it can't be yet. */
  maker(): Promise<{ ok: false; reason: "unconfigured" | "connect" | "failed" | "gone" } | { ok: true; place: CourseRepoPlace; installationId: number; authorName: string | null; deps: CourseRepoDeps }>;
  /** Record the new course (recordNewCourse). */
  record(i: { packageId: string; title: string; installationId: number; manifest: ImportPlan["manifest"]; repo: { owner: string; name: string }; head: string; ownMessage: string }): Promise<boolean>;
  /** Offer the pages marked completed on the computer (a Needs-you suggestion; never applied here). */
  suggest(packageId: string, paths: string[]): Promise<void>;
  /**
   * The course type's own chain check of the records being brought in (Coursewerk's `records_check.mjs --root`, no
   * `--extends`, from the pinned release; FC-16 O6). Throws `ReleaseUnavailable` when it can't be run.
   */
  /** `typeKey`: the course's own type (its release does the check). */
  chainCheck(records: ReadonlyMap<string, string>, typeKey: string): Promise<ChainCheck>;
}

const HISTORY_UNCHECKED = "The course's review history can't be checked right now, so the course can't be brought in yet. Try again in a few minutes.";

/** At most this many problems are listed; the rest are counted. */
export const MAX_PROBLEMS_SHOWN = 100;

const NOT_READY: Record<"unconfigured" | "connect" | "failed" | "gone", string> = {
  unconfigured: "Courses can't be created on this server yet.",
  connect: "Connect GitHub first (in the New course box), then bring the course in again.",
  failed: "GitHub couldn't be reached to make the course. Please try again.",
  gone: "Alembic can no longer reach your GitHub account: the Alembic App was removed from it or paused. Connect GitHub again (in the New course box), then bring the course in again.",
};

/** "November 4, 2026" in the person's own time zone when it is a real one. */
export function bringInDate(now: Date, timeZone?: string | null): string {
  const opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" };
  try {
    return now.toLocaleDateString("en-US", timeZone ? { ...opts, timeZone } : { ...opts, timeZone: "UTC" });
  } catch {
    return now.toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
  }
}

/** The first version's history line (design §7.5a). */
export function bringInMessage(name: string | null, date: string): string {
  const who = name?.trim().replace(/\s+/g, " ").slice(0, 80);
  return who ? `Brought in from ${who}’s computer on ${date}` : `Brought in from a computer on ${date}`;
}

function cap(problems: string[]): string[] {
  return problems.length <= MAX_PROBLEMS_SHOWN ? problems : [...problems.slice(0, MAX_PROBLEMS_SHOWN), `…and ${problems.length - MAX_PROBLEMS_SHOWN} more.`];
}

export async function bringInCourse(
  input: { zip: Uint8Array; title?: string | null; now?: Date; timeZone?: string | null; personName?: string | null },
  deps: BringInDeps,
  stage: (s: BringInStage) => void = () => {},
): Promise<BringInResult> {
  stage("checking");
  const unzipped = readCourseZip(input.zip);
  if (!unzipped.ok) return { ok: false, message: "The zip can't be brought in:", problems: cap(unzipped.problems) };
  const files = unzipped.files;
  const sumsBytes = files.get("SHA256SUMS");
  const title = input.title?.trim().slice(0, 200) || undefined;
  // The id is the course's for good; it is named after the title the person gave, or the folder's own.
  let folderTitle: string | undefined;
  try { folderTitle = (JSON.parse(new TextDecoder().decode(files.get("alembic.json") ?? new Uint8Array())) as { title?: unknown }).title as string | undefined; } catch { /* planCourseImport says so */ }
  const packageId = newPackageId(title ?? (typeof folderTitle === "string" ? folderTitle : "course"));
  const planned = planCourseImport({ files, sums: sumsBytes ? new TextDecoder().decode(sumsBytes) : null, packageId, ...(title ? { title } : {}) });
  if (!planned.ok) return { ok: false, message: "The course can't be brought in:", problems: cap(planned.problems) };
  const { plan } = planned;
  if (plan.files.length <= 1) return { ok: false, message: "The course can't be brought in:", problems: ["Nothing in the zip is a file a course can hold. Zip the course folder itself (the one with the chapters' folders in it)."] };

  // A course with a review history (a decision log) comes in only when the history checks out by the course type's
  // own check (FC-16 O6). Fails closed: a part left out, a check that refuses, or one that can't run, makes nothing.
  const logLeftOut = plan.leftOut.filter((l) => isLogPart(l.path));
  if (logLeftOut.length) return { ok: false, message: "The course can't be brought in: part of its review history can't come with it:", problems: cap(logLeftOut.map((l) => `${l.path}: ${l.why}`)) };
  const records = new Map<string, string>();
  for (const f of plan.files) if (isRecordsPath(f.path) && "text" in f) records.set(f.path, f.text);
  if ([...records.keys()].some(isLogPart)) {
    let check: ChainCheck;
    try {
      check = await deps.chainCheck(records, siteTypeKeyOf(plan.manifest));
    } catch (e) {
      if (!(e instanceof ReleaseUnavailable)) console.error("bringIn chain check:", (e as Error).message);
      return { ok: false, message: HISTORY_UNCHECKED };
    }
    if (!check.ok) return { ok: false, message: "The course can't be brought in: its review history doesn't check out:", problems: cap(plainChainProblems(check.problems)) };
  }

  stage("creating");
  const maker = await deps.maker();
  if (!maker.ok) return { ok: false, message: NOT_READY[maker.reason] };
  const courseTitle = plan.manifest.title;
  const ownMessage = bringInMessage(input.personName?.trim() || maker.authorName || maker.place.owner, bringInDate(input.now ?? new Date(), input.timeZone));
  const first: FirstFile[] = plan.files.map((f) => ("text" in f ? { path: f.path, content: f.text } : { path: f.path, bytes: f.bytes }));
  let made: Awaited<ReturnType<typeof makeCourseRepo>>;
  try {
    made = await makeCourseRepo(maker.place, { packageId, title: courseTitle, message: ownMessage, files: first }, maker.deps);
  } catch (e) {
    console.error("bringIn:", (e as Error).message);
    // Why, in plain words (G9 critic 3); a template that can't be reached is ours, and the operator was told.
    const why = classifyMakeFailure(e);
    return { ok: false, message: why === "unknown" ? "The course couldn't be made. Please try again." : MAKE_FAILURE_WORDS[why] };
  }
  if (!(await deps.record({ packageId, title: courseTitle, installationId: maker.installationId, manifest: plan.manifest, repo: made.repo, head: made.head, ownMessage }))) {
    return { ok: false, message: "The course was made but couldn't be added to your courses. Please try again, or ask for help." };
  }
  if (plan.suggestedCompleted.length) {
    try { await deps.suggest(packageId, plan.suggestedCompleted); } catch (e) { console.error("bringIn suggest:", (e as Error).message); }
  }
  return { ok: true, packageId, title: courseTitle, chapters: plan.manifest.units.length, files: plan.files.length, leftOut: plan.leftOut, suggested: plan.suggestedCompleted.length };
}
