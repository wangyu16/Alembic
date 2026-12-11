/**
 * The site types Alembic carries (family docs/SITE-TYPE-CONTRACT.md §3): the
 * vendored definitions, checked when loaded. A definition that can't be
 * applied stops Alembic from starting rather than being half-applied. Pure.
 */
import { BUNDLED_TYPE_PACKAGES } from "./bundled.generated";
import { parseSiteType, type SiteType } from "./schema";

export { ALEMBIC_PATHS, parseSiteType, SITE_TYPE_SCHEMA, SiteTypeSchema, siteTypeProblems, type DetailDefinition, type DocumentDefinition, type SiteType, type TaskDefinition } from "./schema";
export { docKey, fillStarter, profileFromDefinition } from "./profile-bridge";
export * from "./addon-course-website";
export * from "./addons";
export * from "./course-pages";
export * from "./title-text";
export * from "./semester";
export * from "./term-forms";
export { fillCitation, siteStartFiles, type SiteStart } from "./start";
export { starterTemplateFor, stillStarter } from "./starter-check";
export { isPageOfKind, pageKindOf, pagesOfKind, themePagesOf, websiteTheme } from "./page-kinds";
export { privatePageKinds, privatePagePath, privatePageSlug, privatePagesFolder, privatePageText, type PageFormat, type PrivatePageKind } from "./private-pages";
export * from "./assistant-releases";
import { editsFor } from "./edits";
export { editsFor, type Edits } from "./edits";
export { followFiles, isPage, setStatuses, statusOf, takesStatus, type FileStatus, type StatusChange, type StatusMap } from "./status";

export interface LoadedSiteType {
  /** `type@major`, as a site records it in alembic.json. */
  readonly key: string;
  readonly definition: SiteType;
  /** The package's files (starters, licence texts, templates), by path. */
  readonly files: Readonly<Record<string, string>>;
  /** Where the copy came from (VENDOR.json). */
  readonly vendor: Readonly<Record<string, string>>;
}

function load(): ReadonlyMap<string, LoadedSiteType> {
  const out = new Map<string, LoadedSiteType>();
  for (const [key, pkg] of Object.entries(BUNDLED_TYPE_PACKAGES)) {
    const r = parseSiteType(pkg.definition);
    if (!r.ok) throw new Error(`site type ${key} can't be applied:\n- ${r.problems.join("\n- ")}`);
    for (const d of r.def.documents) if (d.starter && pkg.files[d.starter] === undefined) throw new Error(`site type ${key}: starter ${d.starter} is missing`);
    for (const c of r.def.licences?.choices ?? []) for (const f of Object.values(c.files)) if (pkg.files[f] === undefined) throw new Error(`site type ${key}: licence text ${f} is missing`);
    if (r.def.licences?.citation && pkg.files[r.def.licences.citation.template] === undefined) throw new Error(`site type ${key}: the citation template is missing`);
    out.set(key, { key, definition: r.def, files: pkg.files, vendor: pkg.vendor });
  }
  return out;
}

export const SITE_TYPES: ReadonlyMap<string, LoadedSiteType> = load();

/** The site type a new site gets, and (for now) every site: the Coursewerk OER course type. */
export const DEFAULT_SITE_TYPE = "oer-course@1";

export function siteType(key: string): LoadedSiteType {
  const t = SITE_TYPES.get(key);
  if (!t) throw new Error(`Alembic doesn't carry site type ${key}`);
  return t;
}

/**
 * A course names a course type Alembic doesn't carry (extension-seams-v3 §6). Refused with a plain sentence; never read
 * as the default type, whose places and rules would be the wrong ones for that course.
 */
export class UnknownCourseType extends Error {
  readonly plain: string;
  constructor(readonly key: string, plain?: string) {
    super(`Alembic doesn't carry site type ${key}`);
    this.plain = plain ?? `This course follows the course type “${key}”, which this Alembic doesn't have yet. Nothing was changed.`;
  }
}

/**
 * The course type key a course follows (its alembic.json `type`); a course that names none follows the default type,
 * as every course made before types were recorded does. Any other value is returned as it is (and refused by
 * `siteTypeOf` when Alembic doesn't carry it).
 */
export function siteTypeKeyOf(m: { type?: unknown } | null | undefined): string {
  const t = m?.type;
  if (t === undefined || t === null) return DEFAULT_SITE_TYPE;
  return typeof t === "string" ? t : String(t);
}

/**
 * The one alias table (extension-seams-v3 §6, audit round 1 L4): a type package's name for its type, as a package it
 * delivers may write it, and the course type key Alembic records. Coursewerk's site-type.json names its type
 * `oer-course` (version 1.x) without the major; a package bringing in a course may say the same. Read only where a
 * package comes in from outside (import, bring-in); a course's own recorded `type` is always the full key.
 */
export const IMPORT_TYPE_ALIASES: Readonly<Record<string, string>> = { "oer-course": "oer-course@1" };

/**
 * A package's `type` as Alembic records it: an alias read through `IMPORT_TYPE_ALIASES`, anything else as it is.
 * A key Alembic doesn't carry throws `UnknownCourseType` whose plain sentence names the keys this Alembic carries.
 */
export function importedSiteTypeOf(m: { type?: unknown } | null | undefined): LoadedSiteType {
  const given = siteTypeKeyOf(m);
  const key = Object.prototype.hasOwnProperty.call(IMPORT_TYPE_ALIASES, given) ? IMPORT_TYPE_ALIASES[given]! : given;
  const t = SITE_TYPES.get(key);
  if (!t) {
    const carried = [...SITE_TYPES.keys()].map((k) => `“${k}”`).join(", ");
    throw new UnknownCourseType(given, `This course follows the course type “${given}”, which this Alembic doesn't have yet. It expects ${SITE_TYPES.size === 1 ? "" : "one of "}${carried} (the type's name and its major version). Nothing was changed.`);
  }
  return t;
}

/** The course's own type, loaded: from its `type` (none: the default). An unknown type throws `UnknownCourseType`. */
export function siteTypeOf(m: { type?: unknown } | null | undefined): LoadedSiteType {
  const key = siteTypeKeyOf(m);
  const t = SITE_TYPES.get(key);
  if (!t) throw new UnknownCourseType(key);
  return t;
}

/** The course's own type definition (see `siteTypeOf`). */
export function definitionOf(m: { type?: unknown } | null | undefined): SiteType {
  return siteTypeOf(m).definition;
}

/**
 * The files Alembic writes for a site's licence (its type's `licences`: every choice's files and the citation file).
 * Alembic keeps them in step with the licence, so nobody edits, moves or deletes them by hand.
 */
export function licenceFileNames(key: string = DEFAULT_SITE_TYPE): ReadonlySet<string> {
  const l = (SITE_TYPES.get(key) ?? siteType(DEFAULT_SITE_TYPE)).definition.licences;
  return new Set([...(l?.choices ?? []).flatMap((c) => Object.keys(c.files)), ...(l?.citation ? [l.citation.file] : [])]);
}

/** The citation file Alembic keeps the licence line of (its type's `licences.citation.file`), if any. */
export function citationFileName(key: string = DEFAULT_SITE_TYPE): string | null {
  return (SITE_TYPES.get(key) ?? siteType(DEFAULT_SITE_TYPE)).definition.licences?.citation?.file ?? null;
}

/** How concurrent edits to a file of the default site type are combined (its definition's `edits`). */
export function editsForPath(path: string): import("./edits").Edits {
  return editsFor(siteType(DEFAULT_SITE_TYPE).definition, path);
}

export * from "./website";
export * from "./tasks";
export * from "./sources-register";
export * from "./generated-block";
export * from "./derived-detail";
