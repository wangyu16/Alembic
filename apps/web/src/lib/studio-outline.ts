import "server-only";
/**
 * The course outline for the studio (workspace UI v3 §4): always five places, in this order, with names from the
 * course type: the whole-course documents, the units with their documents, This semester (the course-website
 * add-on), Assets, Private. Read once per visit to a course (the studio layout persists across its pages).
 */
import { addonsOn, isAboutPath, type AddonEntry, type Harness, isOnWebsite, isPage, isServerOnlyPath, SITE_TYPES, siteTypeKeyOf, statusOf, type StatusMap } from "@alembic/package-contract";
import { clientForCourse } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";
import { courseOutline } from "@/lib/course-outline";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { assetRoots } from "@/lib/assets-index";
import { assetContentType } from "@/lib/course-assets";

export type PageState = "completed" | "draft" | "withdrawn" | null;
export interface OutlineItem { label: string; path: string; state: PageState; private?: boolean; /** A planning page: public, not listed (the type's `website: false`, contract draft 19). */ planning?: boolean }
export interface OutlineUnit { slug: string; title: string; items: OutlineItem[] }
export interface StudioOutline {
  units: OutlineUnit[];
  unitsLabel: string;
  course: OutlineItem[];
  /** The course-website add-on's section while it is on (its row in the add-on registry). */
  semester: { title: string | null; items: OutlineItem[] } | null;
  assets: number;
  private: OutlineItem[];
  /** The release of the course type's tools that last brought the course up to date, if recorded (D5/D6). */
  harness?: Harness;
  /** The course's own type (`type@major`; none recorded: the default type's key). */
  typeKey?: string;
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
  let settings: { type?: unknown; addons?: AddonEntry[]; terms?: Array<{ slug: string; title: string }>; currentTerm?: string } = {};
  try {
    const m = JSON.parse((await c.client.getFileAtRef(coords, "alembic.json", head)) ?? "{}") as {
      units?: typeof units; chapters?: typeof units; status?: StatusMap; addons?: AddonEntry[]; terms?: Array<{ slug: string; title: string }>; currentTerm?: string;
      harness?: Harness; coursewerk?: { version?: string }; type?: unknown;
    };
    units = m.units ?? m.chapters ?? []; // `chapters` in settings written before 2026-11-02
    status = m.status;
    // `coursewerk: {version}` in settings written before the harness field (SITE-TYPE-CONTRACT §14).
    harness = m.harness ?? (typeof m.coursewerk?.version === "string" ? { name: "coursewerk", version: m.coursewerk.version } : undefined);
    settings = m;
  } catch { /* an unreadable manifest: everything shows as course-wide */ }

  const docs = paths.filter((p) => kindOfPath(p) && !p.startsWith(".") && !isServerOnlyPath(p));
  const state = (p: string): PageState => (isPage(p) ? (statusOf(status, p) as PageState) : null);
  // A file named in capitals (ATTRIBUTION.md) reads as a normal name.
  const calm = (label: string) => (/^[A-Z0-9 _-]{4,}$/.test(label) ? label.charAt(0) + label.slice(1).toLowerCase() : label);

  // The add-ons the course has on (the registry): their files have their own places, not among the course-wide ones.
  const on = addonsOn(settings);
  const rest = docs.filter((d) => !on.some((a) => a.owns(d)));
  const o = courseOutline(units, rest, settings);
  const typeKey = siteTypeKeyOf(settings);
  const def = SITE_TYPES.get(typeKey)?.definition;
  const unitsWord = def?.names.units ?? "units";
  // Planning pages (kept off the website) are marked, so a unit's progress counts what the overview counts (G9).
  const item = (label: string, path: string): OutlineItem => ({
    label: calm(label), path, state: state(path), ...(path.startsWith("private/") ? { private: true } : {}),
    ...(def && isPage(path) && !isOnWebsite(path, def) ? { planning: true } : {}),
  });
  // Assets: the files the Assets view shows (Alembic's kinds, under the course type's asset places; no descriptions).
  const roots = def ? assetRoots(def) : [];
  // The course website's section (the only add-on with one today): its home page first among the course's documents.
  const website = on.find((a) => a.id === "course-website");
  const wsOutline = website?.outline(settings, docs);
  const assets = paths.filter((p) => roots.some((r) => p.startsWith(r)) && !isAboutPath(p) && assetContentType(p)).length;
  return {
    units: o.chapters.map((ch) => ({ slug: ch.slug, title: ch.title, items: [...ch.parts, ...ch.more].map((x) => item(x.label, x.path)) })),
    unitsLabel: unitsWord.charAt(0).toUpperCase() + unitsWord.slice(1),
    course: [...on.flatMap((a) => a.outline(settings, docs).course.map((x) => item(x.label, x.path))), ...o.course.map((x) => item(x.label, x.path))],
    semester: wsOutline ? { title: wsOutline.section.title, items: wsOutline.section.paths.map((p) => item(nice(p), p)) } : null,
    assets,
    private: o.private.map((x) => item(x.label, x.path)),
    ...(harness ? { harness } : {}),
    typeKey,
  };
}
