import "server-only";
/**
 * The course outline for the studio (workspace UI v3 §4): always five places, in this order, with names from the
 * course type: the whole-course documents, the units with their documents, This semester (the course-website
 * add-on), Assets, Private. Read once per visit to a course (the studio layout persists across its pages).
 */
import { isAboutPath, type Harness, COURSE_WEBSITE, DEFAULT_SITE_TYPE, EXAMS_FOLDER, HOME_PAGE, isPage, isServerOnlyPath, siteType, statusOf, termFolder, type StatusMap } from "@alembic/package-contract";
import { clientForCourse } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";
import { courseOutline } from "@/lib/course-outline";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { assetRoots } from "@/lib/assets-index";
import { assetContentType } from "@/lib/course-assets";

export type PageState = "completed" | "draft" | "withdrawn" | null;
export interface OutlineItem { label: string; path: string; state: PageState; private?: boolean }
export interface OutlineUnit { slug: string; title: string; items: OutlineItem[] }
export interface StudioOutline {
  units: OutlineUnit[];
  unitsLabel: string;
  course: OutlineItem[];
  semester: { title: string | null; items: OutlineItem[] } | null;
  assets: number;
  private: OutlineItem[];
  /** The release of the course type's tools that last brought the course up to date, if recorded (D5/D6). */
  harness?: Harness;
}

const nice = (path: string) => (path.split("/").pop() ?? path).replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export async function loadStudioOutline(packageId: string): Promise<StudioOutline | null> {
  const admin = createServiceClient();
  const c = admin ? await clientForCourse(admin, packageId) : null;
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.repos[0]! };
  const head = (await c.client.getBranchHead(coords)).commitSha;
  const { paths } = await c.client.listTree(coords, head);
  let units: Array<{ slug: string; title: string }> = [];
  let status: StatusMap | undefined;
  let harness: Harness | undefined;
  let site = { on: false, current: null as string | null, terms: [] as Array<{ slug: string; title: string }> };
  try {
    const m = JSON.parse((await c.client.getFileAtRef(coords, "alembic.json", head)) ?? "{}") as {
      units?: typeof units; chapters?: typeof units; status?: StatusMap; addons?: string[]; terms?: typeof site.terms; currentTerm?: string;
      harness?: Harness; coursewerk?: { version?: string };
    };
    units = m.units ?? m.chapters ?? []; // `chapters` in settings written before 2026-11-02
    status = m.status;
    // `coursewerk: {version}` in settings written before the harness field (SITE-TYPE-CONTRACT §14).
    harness = m.harness ?? (typeof m.coursewerk?.version === "string" ? { name: "coursewerk", version: m.coursewerk.version } : undefined);
    site = { on: m.addons?.includes(COURSE_WEBSITE) === true, current: m.currentTerm ?? null, terms: m.terms ?? [] };
  } catch { /* an unreadable manifest: everything shows as course-wide */ }

  const docs = paths.filter((p) => kindOfPath(p) && !p.startsWith(".") && !isServerOnlyPath(p));
  const state = (p: string): PageState => (isPage(p) ? (statusOf(status, p) as PageState) : null);
  // A file named in capitals (ATTRIBUTION.md) reads as a normal name.
  const calm = (label: string) => (/^[A-Z0-9 _-]{4,}$/.test(label) ? label.charAt(0) + label.slice(1).toLowerCase() : label);
  const item = (label: string, path: string): OutlineItem => ({ label: calm(label), path, state: state(path), ...(path.startsWith("private/") ? { private: true } : {}) });
  const termDocs = site.on && site.current ? docs.filter((d) => d.startsWith(termFolder(site.current!))).sort() : [];
  const examDocs = docs.filter((d) => d.startsWith(`${EXAMS_FOLDER}/`)).sort();
  const rest = site.on ? docs.filter((d) => d !== HOME_PAGE && !d.startsWith("current/") && !d.startsWith(`${EXAMS_FOLDER}/`)) : docs;
  const o = courseOutline(units, rest);
  const def = siteType(DEFAULT_SITE_TYPE).definition;
  const unitsWord = def.names.units ?? "units";
  // Assets: the files the Assets view shows (Alembic's kinds, under the course type's asset places; no descriptions).
  const roots = assetRoots();
  const assets = paths.filter((p) => roots.some((r) => p.startsWith(r)) && !isAboutPath(p) && assetContentType(p)).length;
  return {
    units: o.chapters.map((ch) => ({ slug: ch.slug, title: ch.title, items: [...ch.parts, ...ch.more].map((x) => item(x.label, x.path)) })),
    unitsLabel: unitsWord.charAt(0).toUpperCase() + unitsWord.slice(1),
    course: [...(site.on && docs.includes(HOME_PAGE) ? [item("Home page", HOME_PAGE)] : []), ...o.course.map((x) => item(x.label, x.path))],
    semester: site.on ? { title: site.terms.find((t) => t.slug === site.current)?.title ?? null, items: [...termDocs, ...examDocs].map((p) => item(nice(p), p)) } : null,
    assets,
    private: o.instructor.map((x) => item(x.label, x.path)),
    ...(harness ? { harness } : {}),
  };
}
