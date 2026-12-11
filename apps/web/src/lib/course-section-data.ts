import "server-only";
/**
 * What every section page of a course reads first (course-map-v3 §2, step 2a): who the person is in the course, the
 * course's files at its newest version, its settings with the statuses still on their way, its type, and the outline
 * the panel shows (the same builder, so a section page counts as the panel counts). One tree listing and one settings
 * read per page, as the overview did before.
 */
import { redirect } from "next/navigation";
import { addonOn, addonRetired, addonsOn, COURSE_WEBSITE, isServerOnlyPath, SITE_TYPES, siteTypeKeyOf, siteTypeOf, WorkingManifestV3Schema, type AddonEntry, type FrontPageOption, type Role, type SiteType, type StatusMap } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { clientForCourse } from "@/lib/github";
import { v3Enabled } from "@/lib/db";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { courseOutline, type Outline } from "@/lib/course-outline";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { withWaitingStatus } from "@/lib/pending-status-map";
import { outlineFrom, type StudioOutline } from "@/lib/studio-outline";
import { coursePageTitles } from "@/lib/course-page-titles";

export type CourseSettings = {
  type?: unknown; addons?: AddonEntry[]; terms?: Array<{ slug: string; title: string }>; currentTerm?: string; title?: string;
  options?: { themes?: Record<string, string>; frontPage?: FrontPageOption; editReturnsToDraft?: boolean };
};

export interface CourseContext {
  packageId: string;
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  admin: ReturnType<typeof createServiceClient>;
  user: { id: string };
  role: Role;
  title: string;
  client: NonNullable<Awaited<ReturnType<typeof clientForCourse>>>;
  coords: { owner: string; repo: string };
  repo: Awaited<ReturnType<typeof courseRepo>>;
  head: string;
  /** Every file (blob) at the head, with its id and size. */
  tree: Array<{ path: string; sha: string; size?: number; type: string }>;
  paths: string[];
  /** The documents among them (pages Alembic opens), without the server's own files. */
  docs: string[];
  chapters: Array<{ slug: string; title: string; mode?: string }>;
  status: StatusMap | undefined;
  settings: CourseSettings;
  /** The settings file as read (its own statuses, not the waiting ones). */
  manifest: unknown;
  details: Record<string, string> | undefined;
  editReturnsToDraft: boolean;
  site: { on: boolean; terms: Array<{ slug: string; title: string }>; current: string | null };
  /** The course's own type (none recorded: the default type; one this Alembic lacks: undefined). */
  def: SiteType | undefined;
  /** The course's documents by place (add-on files apart), as the overview grouped them. */
  o: Outline;
  /** The panel's outline, built from the same reading. */
  outline: StudioOutline;
  /** The course pages' and term items' titles, read from their headers (one title, one home): path → title. */
  pageTitles: ReadonlyMap<string, string>;
  /** A change on its way into the course (the page refreshes until it lands). */
  queued: boolean;
}

/**
 * Read a course for one of its section pages; `here`: the page's own address (to come back after signing in). A person
 * who isn't signed in, or isn't in the course, is sent on. null: GitHub can't be reached (the page says so).
 */
export async function courseContext(packageId: string, here: string): Promise<CourseContext | null> {
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(here)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const { data: course } = await supabase.from("packages").select("title").eq("id", packageId).maybeSingle();
  const admin = createServiceClient();
  const client = admin ? await clientForCourse(admin, packageId) : null;
  if (!client) return null;
  const coords = { owner: client.owner, repo: client.repos[0]! };
  // Changes on their way in: read BEFORE the head, so one that finished in between is already in it (foundations 1b).
  const { data: open } = await supabase.from("write_queue").select("id").eq("package_id", packageId).in("status", ["queued", "processing", "retry"]).limit(1);
  // Right after a change lands GitHub may still report the head before it: the worker's newer one (freshHead).
  const repo = await courseRepo(packageId);
  const head = repo ? await freshHead(packageId, repo) : (await client.client.getBranchHead(coords)).commitSha;
  const tree = (await client.client.listTreeEntries(coords, head)).entries.filter((e) => e.type === "blob");
  const paths = tree.map((e) => e.path);
  // An add-on's retired file (the course website's old home page, course-map-v3 §5) is never listed.
  const docs = paths.filter((p) => kindOfPath(p) && !p.startsWith(".") && !isServerOnlyPath(p) && !addonRetired(p));
  let chapters: CourseContext["chapters"] = [];
  let status: StatusMap | undefined;
  let editReturnsToDraft = false;
  let settings: CourseSettings = {};
  let details: Record<string, string> | undefined;
  let raw: unknown = {};
  try {
    raw = JSON.parse((await client.client.getFileAtRef(coords, "alembic.json", head)) ?? "{}");
    const m = raw as { units?: typeof chapters; chapters?: typeof chapters; status?: StatusMap; details?: unknown };
    chapters = m.units ?? m.chapters ?? []; // `chapters` in settings written before 2026-11-02
    // Status changes still on their way in show as they will be (a click on Mark them completed shows at once).
    status = await withWaitingStatus(packageId, m.status);
    settings = m as CourseSettings;
    editReturnsToDraft = settings.options?.editReturnsToDraft === true;
    const parsed = WorkingManifestV3Schema.safeParse(m);
    details = parsed.success ? parsed.data.details : m.details && typeof m.details === "object" && !Array.isArray(m.details) ? (m.details as Record<string, string>) : undefined;
  } catch (e) {
    if (githubBusy(e)) throw e; // the busy page, not a course with no chapters (RC.12)
    /* an unreadable manifest: everything shows under course files */
  }
  const pageTitles = await coursePageTitles(client.client, coords, tree);
  const site = { on: addonOn(settings, COURSE_WEBSITE), terms: settings.terms ?? [], current: settings.currentTerm ?? null };
  const def = SITE_TYPES.has(siteTypeKeyOf(settings)) ? siteTypeOf(settings).definition : undefined;
  const on = addonsOn(settings);
  const o = courseOutline(Array.isArray(chapters) ? chapters : [], docs.filter((d) => !on.some((a) => a.owns(d))), settings);
  return {
    packageId, supabase, admin, user: { id: user!.id }, role: role as Role, title: (course?.title as string | undefined) ?? "Course",
    client, coords, repo, head, tree, paths, docs, chapters: Array.isArray(chapters) ? chapters : [], status, settings, manifest: raw, details, editReturnsToDraft, site, def, o,
    outline: outlineFrom(paths, raw, status, pageTitles),
    pageTitles,
    queued: (open ?? []).length > 0,
  };
}

/** A document's address in the editor (a plain link: each document page loads with its own script policy). */
export const docLink = (packageId: string, p: string) => `/workspace/${packageId}/doc/${p.split("/").map(encodeURIComponent).join("/")}`;
export const historyLink = (packageId: string, p: string) => `/workspace/${packageId}/history/${p.split("/").map(encodeURIComponent).join("/")}`;
