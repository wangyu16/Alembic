import "server-only";
/**
 * The course outline for the studio (workspace UI v3 §4): always five places, in this order, with names from the
 * course type: the whole-course documents, the units with their documents, This semester (the course-website
 * add-on), Assets, Private. Read once per visit to a course (the studio layout persists across its pages).
 */
import { addonRetired, addonsOn, coursePagesInOrder, EXAMS_FOLDER, isAboutPath, isPrivateFilesPath, type AddonEntry, type Harness, isOnWebsite, isPage, isServerOnlyPath, SITE_TYPES, siteTypeKeyOf, statusOf, type StatusMap, type TermEntry } from "@alembic/package-contract";
import { clientForCourse } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";
import { courseOutline } from "@/lib/course-outline";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { assetRoots } from "@/lib/assets-index";
import { assetContentType } from "@/lib/course-assets";
import { coursePageTitles } from "@/lib/course-page-titles";

export type PageState = "completed" | "draft" | "withdrawn" | null;
export interface OutlineItem {
  label: string; path: string; state: PageState; private?: boolean;
  /** A planning page: public, not listed (the type's `website: false`, contract draft 19). */ planning?: boolean;
  /** An extra page inside a chapter (a unit folder's, from before course-map-v3 §2): listed, marked "extra". */ extra?: boolean;
  /** One of the course's own pages (Course → ✎ Add a course page, owner 2026-12-06): its title is the label. */ own?: boolean;
  /** A term item (This semester, course-map-v3 §5): on (public at Publish) or off (muted); it has no draft/completed. */ termOn?: boolean;
  /** An item of an upcoming term (closed-loop round 1, P-M1): on, but public only once the term is current. */ termLater?: true;
}
/** A document the course type expects (a must-have, course-map-v3 §2), listed whether it exists or not. */
export interface ExpectedPage { label: string; path: string; planning?: boolean; /** A unit part's id. */ part?: string; /** A course-wide document's id. */ doc?: string }
export interface OutlineUnit {
  slug: string; title: string; items: OutlineItem[];
  /** The type's parts for this chapter, in order (existing or not; none: a type this Alembic doesn't carry). */
  expected?: ExpectedPage[];
}
export interface StudioOutline {
  units: OutlineUnit[];
  unitsLabel: string;
  course: OutlineItem[];
  /**
   * The course-website add-on's section while it is on (its row in the add-on registry): the current term's items that
   * exist, in order, and the earlier terms (a public archive, folded in the panel; course-map-v3 §5).
   */
  semester: { title: string | null; items: OutlineItem[]; earlier?: Array<{ slug: string; title: string; items: OutlineItem[] }>; upcoming?: Array<{ slug: string; title: string; items: OutlineItem[] }> } | null;
  assets: number;
  private: OutlineItem[];
  /** The release of the course type's tools that last brought the course up to date, if recorded (D5/D6). */
  harness?: Harness;
  /** The course's own type (`type@major`; none recorded: the default type's key). */
  typeKey?: string;
  /** The type's course-wide documents (must-haves), in the order the panel lists them. */
  courseExpected?: ExpectedPage[];
  /** How many of each kind of private thing: pages (not exams), exams, files (not pages). */
  privateCounts?: { pages: number; exams: number; files: number };
}

const nice = (path: string) => (path.split("/").pop() ?? path).replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export async function loadStudioOutline(packageId: string): Promise<StudioOutline | null> {
  const admin = createServiceClient();
  const c = admin ? await clientForCourse(admin, packageId) : null;
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.repos[0]! };
  const head = (await c.client.getBranchHead(coords)).commitSha;
  const entries = (await c.client.listTreeEntries(coords, head)).entries.filter((e) => e.type === "blob");
  const paths = entries.map((e) => e.path);
  let manifest: unknown = {};
  try {
    manifest = JSON.parse((await c.client.getFileAtRef(coords, "alembic.json", head)) ?? "{}");
  } catch { /* an unreadable manifest: everything shows as course-wide */ }
  // The course's own pages by their titles, read from the pages (once per version), never from the settings.
  const titles = await coursePageTitles(c.client, coords, entries);
  return outlineFrom(paths, manifest, undefined, titles);
}

/**
 * The outline from the course's files at one version and its settings (`status`: the statuses to show, e.g. with
 * changes still on their way; none given: the settings' own; `pageTitles`: the course's own pages' titles as read from
 * their headers, `course-page-titles.ts`, else their file names; term items' too). Pure apart from reading the course type registry: the
 * section pages build it from what they already read, so they count as the panel counts.
 */
export function outlineFrom(paths: readonly string[], manifest: unknown, statusOverride?: StatusMap, pageTitles?: ReadonlyMap<string, string>): StudioOutline {
  let units: Array<{ slug: string; title: string }> = [];
  let status: StatusMap | undefined;
  let harness: Harness | undefined;
  let settings: { type?: unknown; addons?: AddonEntry[]; terms?: TermEntry[]; currentTerm?: string; pages?: unknown; status?: StatusMap } = {};
  if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) {
    const m = manifest as {
      units?: typeof units; chapters?: typeof units; status?: StatusMap; addons?: AddonEntry[]; terms?: TermEntry[]; currentTerm?: string;
      harness?: Harness; coursewerk?: { version?: string }; type?: unknown; pages?: unknown;
    };
    units = Array.isArray(m.units) ? m.units : Array.isArray(m.chapters) ? m.chapters : []; // `chapters` in settings written before 2026-11-02
    status = m.status;
    // `coursewerk: {version}` in settings written before the harness field (SITE-TYPE-CONTRACT §14).
    harness = m.harness ?? (typeof m.coursewerk?.version === "string" ? { name: "coursewerk", version: m.coursewerk.version } : undefined);
    settings = m;
  }
  if (statusOverride) status = statusOverride;

  // An add-on's retired file (the course website's old home page, course-map-v3 §5) is never listed.
  const docs = paths.filter((p) => kindOfPath(p) && !p.startsWith(".") && !isServerOnlyPath(p) && !addonRetired(p));
  const state = (p: string): PageState => (isPage(p) ? (statusOf(status, p) as PageState) : null);
  // A file named in capitals (ATTRIBUTION.md) reads as a normal name.
  const calm = (label: string) => (/^[A-Z0-9 _-]{4,}$/.test(label) ? label.charAt(0) + label.slice(1).toLowerCase() : label);

  // The add-ons the course has on (the registry): their files have their own places, not among the course-wide ones.
  const on = addonsOn(settings);
  // The course's own pages (Alembic's place, owner 2026-12-06): listed in their order with their titles (from their
  // headers: one title, one home), after the course type's must-haves, never among the leftover course-wide files.
  const own = coursePagesInOrder(settings.pages, docs, (p) => pageTitles?.get(p));
  const ownPaths = new Set(own.map((p) => p.path));
  const rest = docs.filter((d) => !on.some((a) => a.owns(d)) && !ownPaths.has(d));
  const o = courseOutline(units, rest, settings);
  const typeKey = siteTypeKeyOf(settings);
  const def = SITE_TYPES.get(typeKey)?.definition;
  const unitsWord = def?.names.units ?? "units";
  // Planning pages (kept off the website) are marked, so a unit's progress counts what the overview counts (G9).
  const planned = (path: string) => Boolean(def && isPage(path) && !isOnWebsite(path, def));
  const item = (label: string, path: string, extra = false): OutlineItem => ({
    label: calm(label), path, state: state(path), ...(path.startsWith("private/") ? { private: true } : {}),
    ...(planned(path) ? { planning: true } : {}), ...(extra ? { extra: true } : {}),
  });
  const expect = (e: { label: string; path: string; part?: string; doc?: string }): ExpectedPage => ({
    label: e.label, path: e.path, ...(planned(e.path) ? { planning: true } : {}), ...(e.part ? { part: e.part } : {}), ...(e.doc ? { doc: e.doc } : {}),
  });
  const termRow = (t: { title: string; path: string; on: boolean }): OutlineItem => ({ label: t.title, path: t.path, state: null, termOn: t.on });
  // Assets: the files the Assets view shows (Alembic's kinds, under the course type's asset places; no descriptions).
  const roots = def ? assetRoots(def) : [];
  // The course website's section (the only add-on with one today).
  const website = on.find((a) => a.id === "course-website");
  // Term items by their pages' header titles (one title, one home, owner 2026-12-07), read with the course pages'.
  const wsOutline = website?.outline(settings, docs, (p) => pageTitles?.get(p));
  const assets = paths.filter((p) => roots.some((r) => p.startsWith(r)) && !isAboutPath(p) && assetContentType(p)).length;
  return {
    units: o.chapters.map((ch) => ({
      slug: ch.slug, title: ch.title, items: [...ch.parts.map((x) => item(x.label, x.path)), ...ch.more.map((x) => item(x.label, x.path, true))],
      ...(ch.expected.length ? { expected: ch.expected.map(expect) } : {}),
    })),
    unitsLabel: unitsWord.charAt(0).toUpperCase() + unitsWord.slice(1),
    course: [
      ...on.flatMap((a) => a.outline(settings, docs).course.map((x) => item(x.label, x.path))),
      ...own.map((p) => ({ ...item(p.title, p.path), label: p.title, own: true })),
      ...o.course.map((x) => item(x.label, x.path)),
    ],
    semester: wsOutline ? {
      title: wsOutline.section.title,
      // Term items (step 4): titled by the catalogue, marked on or off (no draft/completed); else the pages by name.
      items: wsOutline.section.items ? wsOutline.section.items.map(termRow) : wsOutline.section.paths.map((p) => item(nice(p), p)),
      earlier: (wsOutline.section.earlier ?? []).map((t) => ({ slug: t.slug, title: t.title, items: t.items.map(termRow) })),
      // Terms after the current one (closed-loop round 1, P-M1): upcoming, never public until current.
      upcoming: (wsOutline.section.upcoming ?? []).map((t) => ({ slug: t.slug, title: t.title, items: t.items.map((i) => ({ ...termRow(i), termLater: true as const })) })),
    } : null,
    assets,
    private: o.private.map((x) => item(pageTitles?.get(x.path) ?? x.label, x.path)),
    ...(harness ? { harness } : {}),
    typeKey,
    courseExpected: o.courseExpected.map(expect),
    privateCounts: {
      pages: o.private.filter((x) => !x.path.startsWith(`${EXAMS_FOLDER}/`)).length,
      exams: o.private.filter((x) => x.path.startsWith(`${EXAMS_FOLDER}/`)).length,
      files: paths.filter((p) => isPrivateFilesPath(p) && !kindOfPath(p)).length,
    },
  };
}

/**
 * The whole-course pages by the names the panel shows (the course's own pages by their header titles, the course type's
 * by their names), path → name: Publish names its pages with these, so a page is called the same everywhere.
 */
export function courseNamesOf(paths: readonly string[], manifest: unknown, pageTitles?: ReadonlyMap<string, string>): Map<string, string> {
  return new Map(outlineFrom(paths, manifest, undefined, pageTitles).course.map((x) => [x.path, x.label]));
}
