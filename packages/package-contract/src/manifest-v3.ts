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
import { DEFAULT_SITE_TYPE, SITE_TYPES } from "./site-type";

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
  const key = typeof m.type === "string" && SITE_TYPES.has(m.type) ? m.type : DEFAULT_SITE_TYPE;
  const ids = (SITE_TYPES.get(key)?.definition.details ?? []).map((d) => d.id);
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

const ChapterRefV3Schema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .refine((s) => !isReservedChapterSlug(s), { message: "This chapter slug is reserved" }),
  title: z.string().min(1),
  /** Retired (2026-10-30: page status replaced chapter modes); still read so older manifests parse, never written. */
  mode: ChapterModeSchema.optional(),
});
export type ChapterRefV3 = z.infer<typeof ChapterRefV3Schema>;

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
  /** Add-ons switched on (course-website-addon), by id. */
  addons: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).max(10).optional(),
  /** The course's terms, and the current one (course-website-addon §2). */
  terms: z.array(z.object({ slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60), title: z.string().min(1).max(100) }).strict()).max(60).optional(),
  currentTerm: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60).optional(),
  /** Alembic's per-course options (owner/deputy). `editReturnsToDraft`: a saved edit to a completed page makes it a draft again. Never public. */
  options: z.object({ editReturnsToDraft: z.boolean().optional() }).strict().optional(),
};

function uniqueSlugs(m: { units: Array<{ slug: string }> }, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  for (const c of m.units) {
    if (seen.has(c.slug)) ctx.addIssue({ code: "custom", message: `Duplicate chapter slug "${c.slug}"` });
    seen.add(c.slug);
  }
}

/** The working-repo manifest. */
export const WorkingManifestV3Schema = z.preprocess((raw) => liftDetails(renameLegacy(raw)), base.extend(v3Fields).superRefine(uniqueSlugs));
export type WorkingManifestV3 = z.infer<typeof WorkingManifestV3Schema>;

/**
 * The public-repo manifest: strict (no unknown keys can carry anything out),
 * and with no repository references at all — the public copy needs none and
 * must never reveal the working repo's name (R16).
 */
export const PublicManifestV3Schema = base
  .omit({ privateRepo: true, publicRepo: true })
  .extend(v3Fields)
  .omit({ status: true, options: true, addons: true })
  .strict()
  .superRefine(uniqueSlugs);

/** One of the course's details (the definition's detail id), or undefined. */
export function courseDetail(m: { details?: Record<string, string> | undefined }, id: string): string | undefined {
  const v = m.details?.[id];
  return typeof v === "string" && v.trim() ? v : undefined;
}
export type PublicManifestV3 = z.infer<typeof PublicManifestV3Schema>;

/**
 * Build the public manifest from the working one and the chapters present in
 * the assembled public tree (publisher §3 step 8): titles and order from the
 * working manifest, filtered to `publishedSlugs`.
 */
export function toPublicManifest(working: WorkingManifestV3, publishedSlugs: ReadonlySet<string>): PublicManifestV3 {
  // Field by field (SITE-TYPE-CONTRACT §14): what the website and discovery read, never the working copy's settings
  // (repositories, statuses, options, add-ons).
  const w = working;
  return PublicManifestV3Schema.parse({
    schemaVersion: w.schemaVersion, packageId: w.packageId, title: w.title, license: w.license, createdAt: w.createdAt,
    ...(w.details ? { details: w.details } : {}),
    ...(w.type ? { type: w.type } : {}),
    ...(w.harness ? { harness: w.harness } : {}),
    ...(w.theme ? { theme: w.theme } : {}),
    ...(w.terms ? { terms: w.terms } : {}),
    ...(w.currentTerm ? { currentTerm: w.currentTerm } : {}),
    units: w.units.filter((c) => publishedSlugs.has(c.slug)).map(({ mode: _mode, ...c }) => c),
  });
}
