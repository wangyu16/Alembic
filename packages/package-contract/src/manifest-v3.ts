/**
 * Manifest schemaVersion 3 (docs/specs/v3/package-contract-v3.md §6).
 *
 * Two schemas: the WORKING manifest (in the private working repo; may name
 * both repositories) and the PUBLIC manifest (written by Publish; must never
 * name the working repo, and lists only the chapters present in the public
 * tree). Alembic's own fields only (mechanism): what the course says about
 * itself is in `details`, by the site type definition's detail ids (FD-10).
 * The old model's fields (`discipline`, `courseContext`, `accessibility`,
 * `adaptedFrom`, …) are dropped (SITE-TYPE-CONTRACT §12).
 */

import { z } from "zod";
import { RepoRefSchema } from "./manifest";
import { isReservedChapterSlug } from "./contract-v3";
import { COURSE_PAGE_PATH, COURSE_PAGE_TITLE_MAX, coursePagesInOrder, MAX_COURSE_PAGES, SITE_TYPES, siteTypeKeyOf } from "./site-type";
import { MAX_PRIVATE_TERMS, MAX_TERM_ITEMS, publicTerms, TERM_FILES, TERM_ITEM_ID, TERM_ITEM_KINDS, TERM_ITEM_TITLE_MAX } from "./site-type/semester";
import { profileFor } from "./profile";

export const MANIFEST_SCHEMA_VERSION_V3 = 3;

export const ChapterModeSchema = z.enum(["draft", "package"]);
export type ChapterMode = z.infer<typeof ChapterModeSchema>;

/** A licence id; which ones a site may use is its site type's (`licences.choices`), checked by the operations. */
export const LicenceIdSchema = z.string().regex(/^[A-Za-z0-9.-]+$/).max(40);
/** The course's details by the definition's detail ids (`details`); values are text, bounded. */
const DetailsSchema = z.record(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60), z.string().max(10_000));

const base = z.object({
  /** Stable platform-wide id (not the repo name). */
  packageId: z.string().min(1),
  title: z.string().min(1),
  license: LicenceIdSchema,
  details: DetailsSchema.optional(),
  publicRepo: RepoRefSchema.optional(),
  privateRepo: RepoRefSchema.optional(),
  /** The website's orz theme id (presentation). */
  theme: z.string().max(60).optional(),
  createdAt: z.iso.datetime(),
});

/** Older manifests' names (SITE-TYPE-CONTRACT §14): `chapters` is `units`, `coursewerk: {version}` is `harness`. */
function renameLegacy(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const m = { ...(raw as Record<string, unknown>) };
  if ("chapters" in m) {
    if (m.units === undefined) m.units = m.chapters;
    delete m.chapters;
  }
  if ("coursewerk" in m) {
    const cw = m.coursewerk as { version?: unknown } | null;
    if (m.harness === undefined && cw && typeof cw.version === "string") m.harness = { name: "coursewerk", version: cw.version };
    delete m.coursewerk;
  }
  return m;
}

/**
 * Older manifests kept some details at the top level (a description, an audience): any top-level text whose key is
 * one of the site type's detail ids moves into `details` (the definition decides which; Alembic names none). Other
 * fields of the old model are dropped when the manifest is read.
 */
function liftDetails(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const m = { ...(raw as Record<string, unknown>) };
  // The course's own type's detail ids; a type Alembic doesn't carry lifts nothing (never the default type's ids).
  const ids = (SITE_TYPES.get(siteTypeKeyOf(m))?.definition.details ?? []).map((d) => d.id);
  const details = m.details && typeof m.details === "object" && !Array.isArray(m.details) ? { ...(m.details as Record<string, unknown>) } : {};
  for (const id of ids) {
    if (typeof m[id] === "string") {
      if (details[id] === undefined && (m[id] as string).trim()) details[id] = m[id];
      delete m[id];
    }
  }
  if (Object.keys(details).length) m.details = details;
  return m;
}

/** An add-on's id (SITE-TYPE-CONTRACT §10). */
const AddonIdSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
/** The most one add-on may keep in `addonData` (its JSON text). */
export const MAX_ADDON_DATA_BYTES = 16_384;
function fitsAddonData(v: unknown): boolean {
  if (v === undefined) return false;
  try {
    const text = JSON.stringify(v);
    return typeof text === "string" && new TextEncoder().encode(text).length <= MAX_ADDON_DATA_BYTES;
  } catch {
    return false;
  }
}

const ChapterRefV3Schema = z.object({
  // Reserved slugs are the course's own type's: checked on the whole manifest (`unitSlugs`).
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(1),
  /** Retired (2026-10-30: page status replaced chapter modes); still read so older manifests parse, never written. */
  mode: ChapterModeSchema.optional(),
});
export type ChapterRefV3 = z.infer<typeof ChapterRefV3Schema>;

/** A page kind's id (the site type's document id) or a carrier theme id: lowercase words and digits joined by hyphens. */
export const ThemeKeySchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60);

/**
 * `options.frontPage` (owner 2026-11-28). Shapes only (a template or block id another build knows is kept): which
 * templates and blocks exist is orz-site's, checked when a person saves (`setFrontPage`).
 */
export const FrontPageOptionSchema = z.looseObject({
  template: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(40).nullable(),
  blocks: z.array(z.looseObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
    on: z.boolean().optional(),
    kinds: z.array(ThemeKeySchema).min(1).max(10).optional(),
  })).max(50),
});
export type FrontPageOption = z.infer<typeof FrontPageOptionSchema>;

/**
 * One item of a term's catalogue (course-map-v3 §5). Its title lives in its page's header (owner 2026-12-07): a stored
 * `title` (written before, or for an item whose page doesn't exist yet) is only a fallback; the public manifest carries
 * the title read from the page as published.
 */
const TermItemSchema = z.object({
  id: z.string().max(60).regex(TERM_ITEM_ID).refine((id) => id !== TERM_FILES, { message: "that id is reserved" }),
  kind: z.enum(TERM_ITEM_KINDS),
  title: z.string().min(1).max(TERM_ITEM_TITLE_MAX).optional(),
  on: z.boolean(),
}).strict();
const TermItemsSchema = z.array(TermItemSchema).max(MAX_TERM_ITEMS)
  .refine((a) => new Set(a.map((i) => i.id)).size === a.length, { message: "an item is listed twice in a term" })
  .refine((a) => a.every((i) => i.kind === "page" || i.id === i.kind), { message: "a common item's id is its kind" });
const Slug60 = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60);
const PrivateFolder = z.string().max(200).regex(/^private\/(?:[a-z0-9][a-z0-9._-]*\/)+$/).refine((f) => !f.split("/").some((s) => s === ".." || s === "."), { message: "not a folder" });

const v3Fields = {
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION_V3),
  /** The site's units in order (SITE-TYPE-CONTRACT §14: `chapters` before 2026-11-02, still read). */
  units: z.array(ChapterRefV3Schema).default([]),
  /** The site type and major version this course follows (family SITE-TYPE-CONTRACT §3), e.g. "oer-course@1"; Alembic's. */
  type: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*@\d+$/).optional(),
  /** The type package's tools this site runs, and their version (SITE-TYPE-CONTRACT §14: `coursewerk` before, still read); Alembic's. */
  harness: z.object({ name: z.string().regex(/^[a-z0-9-]{1,40}$/), version: z.string().min(1).max(80) }).strict().optional(),
  /** Each file's status (family SITE-TYPE-CONTRACT §7): path → completed | withdrawn; a page not listed is a draft. Never public. */
  status: z.record(z.string().min(1).max(300), z.enum(["completed", "withdrawn"])).optional(),
  /**
   * Add-ons switched on (SITE-TYPE-CONTRACT §10): `{ id, major }`; older courses list ids only (read as they are,
   * rewritten in the new shape only by an add-on change). An id Alembic doesn't carry is kept.
   */
  addons: z.array(z.union([AddonIdSchema, z.object({ id: AddonIdSchema, major: z.number().int().min(1).max(999) }).strict()])).max(10).optional(),
  /**
   * Each add-on's own data (extension-seams-v3 §8), by add-on id: kept exactly as it is on every write, for add-ons
   * Alembic doesn't carry too. At most 16 KB per add-on. Never public.
   */
  addonData: z.record(AddonIdSchema, z.unknown().refine(fitsAddonData, { message: "an add-on's data is JSON of at most 16 KB" })).refine((r) => Object.keys(r).length <= 10, { message: "at most 10 add-ons' data" }).optional(),
  /**
   * The course's terms, and the current one (course-website-addon §2). `items` (course-map-v3 §5, step 4; additive):
   * the term's catalogue in display order, `{ id, kind, title, on }` (site-type/semester.ts); a term written before has
   * none and its items are read from its folder until the first term operation writes them.
   */
  terms: z.array(z.object({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60),
    title: z.string().min(1).max(100),
    items: TermItemsSchema.optional(),
  }).strict()).max(60).refine((a) => new Set(a.map((t) => t.slug)).size === a.length, { message: "a term is listed twice" }).optional(),
  /**
   * Terms moved to Private (owner 2026-12-07, site-type/semester.ts `PrivateTermRecord`): where each one's pages and
   * files went, its name, its items and its place in the list, so Move back out of Private restores it. Never public.
   */
  privateTerms: z.array(z.object({
    place: Slug60, slug: Slug60, title: z.string().min(1).max(100), items: TermItemsSchema,
    pages: PrivateFolder, files: PrivateFolder, at: z.number().int().min(0).max(1000),
  }).strict()).max(MAX_PRIVATE_TERMS).refine((a) => new Set(a.map((t) => t.place)).size === a.length, { message: "a term in Private is listed twice" }).optional(),
  currentTerm: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60).optional(),
  /**
   * The course's own pages (owner 2026-12-06, site-type/course-pages.ts): their paths (`pages/<slug>.md`) in the order
   * the panel and the website list them; changed by course operations and by moves in or out of the folder. A title
   * lives only in its page's header: entries written before as `{ path, title }` are still read, their title ignored.
   * The public manifest names only the published ones, each with its title as read from the page at Publish
   * (`toPublicManifest`).
   */
  pages: z.array(z.union([
    z.string().max(80).regex(COURSE_PAGE_PATH),
    z.object({ path: z.string().max(80).regex(COURSE_PAGE_PATH), title: z.string().min(1).max(COURSE_PAGE_TITLE_MAX) }).strict(),
  ])).max(MAX_COURSE_PAGES).refine((a) => new Set(a.map((e) => (typeof e === "string" ? e : e.path))).size === a.length, { message: "a course page is listed twice" }).optional(),
  /**
   * How each derived detail is filled (contract draft 21, course-map-v3 §4.1), by the definition's detail id: "from"
   * once the course chose its document's section as the detail's one home (Publish then takes the value from the
   * published version of that document), "typed" (or absent) for the value typed in Settings. Never public.
   */
  detailSources: z.record(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60), z.enum(["typed", "from"])).refine((r) => Object.keys(r).length <= 20, { message: "at most 20 details" }).optional(),
  /**
   * Alembic's per-course options (owner/deputy). Never public. `editReturnsToDraft`: a saved edit to a completed page
   * makes it a draft again. `themes` (2026-11-26, additive): the theme new pages of each kind start with, by the course
   * type's document id (a kind's id → a theme id); set by Apply in Course options (`applyTheme`), which also
   * puts it in every page of that kind. A theme id is the carrier's (orz-mdhtml, orz-slides, orz-paged).
   * Options this Alembic doesn't know (an older or newer build's, an add-on's) are kept as they are and written back
   * unchanged, never refused (extensible by design, owner 2026-11-26); the ones it knows are checked strictly.
   */
  options: z.looseObject({
    editReturnsToDraft: z.boolean().optional(),
    themes: z.record(ThemeKeySchema, ThemeKeySchema).refine((r) => Object.keys(r).length <= 100, { message: "at most 100 page kinds" }).optional(),
    /**
     * The website's front page (owner 2026-11-28; set by Course options → Front page, `setFrontPage`): `template` (an
     * orz-site template id, null = the simple list) and `blocks` in order (`{ id, on?, kinds? }`, kinds = the course
     * type's document ids). Ids and options this build doesn't know are kept as they are (a newer build's).
     */
    frontPage: FrontPageOptionSchema.optional(),
    /**
     * Every on term item's own page has its status written (closed-loop round 2 on course map v3, L5; set by the first
     * term operation): until then, such a page already public with no status reads as completed (`termStatusRead`).
     */
    termPagesStatus: z.literal(true).optional(),
  }).optional(),
};

function unitSlugs(m: { type?: string | undefined; units: Array<{ slug: string }> }, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  // The course's own type's reserved slugs (a type Alembic doesn't carry has none here; it is refused where it's used).
  const key = siteTypeKeyOf(m);
  const reserved = SITE_TYPES.has(key) ? profileFor(m).reservedUnitSlugs : [];
  for (const [i, c] of m.units.entries()) {
    if (isReservedChapterSlug(c.slug, reserved)) ctx.addIssue({ code: "custom", path: ["units", i, "slug"], message: "This chapter slug is reserved" });
    if (seen.has(c.slug)) ctx.addIssue({ code: "custom", message: `Duplicate chapter slug "${c.slug}"` });
    seen.add(c.slug);
  }
}

/** The working-repo manifest. */
export const WorkingManifestV3Schema = z.preprocess((raw) => liftDetails(renameLegacy(raw)), base.extend(v3Fields).superRefine(unitSlugs));
export type WorkingManifestV3 = z.infer<typeof WorkingManifestV3Schema>;

/**
 * The public-repo manifest: strict (no unknown keys can carry anything out),
 * and with no repository references at all — the public copy needs none and
 * must never reveal the working repo's name (R16).
 */
export const PublicManifestV3Schema = base
  .omit({ privateRepo: true, publicRepo: true })
  .extend(v3Fields)
  .omit({ status: true, options: true, addons: true, addonData: true, detailSources: true, privateTerms: true })
  .strict()
  .superRefine(unitSlugs);

/** One of the course's details (the definition's detail id), or undefined. */
export function courseDetail(m: { details?: Record<string, string> | undefined }, id: string): string | undefined {
  const v = m.details?.[id];
  return typeof v === "string" && v.trim() ? v : undefined;
}
export type PublicManifestV3 = z.infer<typeof PublicManifestV3Schema>;

/**
 * Build the public manifest from the working one and the chapters present in
 * the assembled public tree (publisher §3 step 8): titles and order from the
 * working manifest, filtered to `publishedSlugs`; the course's own pages in the panel's order, only those in the
 * assembled public tree (`publishedPages`: path → the title read from the page as published). `details`: the details
 * Publish decided (derived ones included); without it, the working manifest's.
 */
export function toPublicManifest(working: WorkingManifestV3, publishedSlugs: ReadonlySet<string>, publishedPages: ReadonlyMap<string, string> = new Map(), details?: Readonly<Record<string, string>>, publicPaths?: ReadonlySet<string>): PublicManifestV3 {
  // Field by field (SITE-TYPE-CONTRACT §14): what the website and discovery read, never the working copy's settings
  // (repositories, statuses, options, add-ons and their data).
  const w = working;
  return PublicManifestV3Schema.parse({
    schemaVersion: w.schemaVersion, packageId: w.packageId, title: w.title, license: w.license, createdAt: w.createdAt,
    // The details as Publish decided them (a derived detail from its published document, course-map-v3 §4.1), else as typed.
    ...(() => {
      const d = details ?? w.details;
      return d && Object.keys(d).length ? { details: { ...d } } : {};
    })(),
    ...(w.type ? { type: w.type } : {}),
    ...(w.harness ? { harness: w.harness } : {}),
    ...(w.theme ? { theme: w.theme } : {}),
    // The terms (course-map-v3 §5, V2): only items that are on and in the public copy, only terms with one (and the
    // current term); a term moved to Private is no longer listed, so its name never leaves. Without the public copy's
    // paths (callers outside Publish), the items that are on.
    ...(w.terms ? { terms: publicTerms(w, publicPaths ?? new Set(w.terms.flatMap((t) => (t.items ?? []).filter((i) => i.on).map((i) => `current/${t.slug}/${i.id}.md`)))) } : {}),
    ...(w.currentTerm ? { currentTerm: w.currentTerm } : {}),
    units: w.units.filter((c) => publishedSlugs.has(c.slug)).map(({ mode: _mode, ...c }) => c),
    // The course's own pages in the public copy only (a draft never published, a private one never: V2, V3).
    // Titles from the pages themselves (their one home), never the working list's old entries.
    ...(() => {
      const pages = coursePagesInOrder(w.pages, publishedPages.keys(), (p) => publishedPages.get(p));
      return pages.length ? { pages } : {};
    })(),
  });
}
