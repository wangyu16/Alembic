/**
 * Publisher v3, pure core (docs/specs/v3/publisher-v3.md §2–§3, family
 * SITE-TYPE-CONTRACT §7): which unit each file belongs to, and the assembled
 * public tree by file status. (The per-chapter decisions, course-plan gate and
 * link hold were retired on 2026-10-30: the person decides what is published.)
 * IO (reading the pinned tree, the public commit, the site build) lives in
 * the Publish job; everything that decides what reaches students is here.
 */

import {
  isOnWebsite,
  isCoursePagePath,
  coursePageTitleOf,
  addonsAllowPublish,
  forPublish,
  termFigureCandidates,
  withTermTitles,
  assertPublishWritable,
  fileKind,
  inPrivateSpace,
  isPublishGenerated,
  itemPublicPaths,
  TERM_ROOT,
  type FileStatus,
  DEFAULT_SITE_TYPE,
  siteType,
  definitionOf,
  type SiteType,
  isPage,
  isProjectable,
  statusOf,
  toPublicManifest,
  derivedDetails,
  derivedValue,
  detailSourceOf,
  type StatusMap,
  type WorkingManifestV3,
} from "@alembic/package-contract";
import { linkTargets } from "./link-scan";

/* -------------------------------------------------------------------------- *
 * Units
 * -------------------------------------------------------------------------- */

export type Unit =
  | { kind: "chapter"; slug: string }
  | { kind: "course" }
  | { kind: "asset"; path: string }
  | { kind: "orphan"; slug: string } // chapter files for a slug not in the manifest and never published
  | { kind: "none" }; // not projectable (private, generated)

export const unitKey = (u: Unit): string =>
  u.kind === "chapter" ? `chapter:${u.slug}` : u.kind === "asset" ? `asset:${u.path}` : u.kind === "orphan" ? `orphan:${u.slug}` : u.kind;

// A type's unit folders (each unit document's folder, as `path` up to `{unit}`), its `unitFolders` (a part's per-unit
// folder, as the part before `{unit}`), its site documents, and its public figures folder (`assets.public` up to
// `{doc}`: figures are their own unit). Per definition: a course's own type decides (extension-seams-v3 §6).
interface UnitLayout { unitFolders: ReadonlySet<string>; prefixes: readonly string[]; siteDocs: ReadonlySet<string>; figures: string | null }
const layouts = new WeakMap<SiteType, UnitLayout>();
function layoutOf(def: SiteType): UnitLayout {
  let l = layouts.get(def);
  if (!l) {
    l = {
      unitFolders: new Set(def.documents.filter((d) => d.scope === "unit").map((d) => d.path.split("{unit}")[0]!).filter((f) => /^[^/]+\/$/.test(f))),
      prefixes: (def.unitFolders ?? []).map((f) => f.path.split("{unit}")[0]!).filter((p) => p.endsWith("/")),
      siteDocs: new Set(def.documents.filter((d) => d.scope === "site").map((d) => d.path)),
      figures: (def.assets?.public ?? "").split("{doc}")[0] || null,
    };
    layouts.set(def, l);
  }
  return l;
}
/** The default type's definition: only for callers with no course in hand (a course passes its own, `definitionOf`). */
const defaultDefinition = () => siteType(DEFAULT_SITE_TYPE).definition;

/** The chapter slug a path belongs to, if it is a slot file or chapter-scoped (under `def`, the course's type). */
export function chapterSlugOf(path: string, def: SiteType = defaultDefinition()): string | null {
  const l = layoutOf(def);
  // Anything in one of the site type's unit folders is unit-scoped, valid slug or not
  // (an invalid name can never match a chapter, so it becomes an orphan) (G3 M1).
  for (const prefix of l.prefixes) {
    if (path.startsWith(prefix)) {
      const slug = path.slice(prefix.length).split("/")[0]!;
      if (slug && path.length > prefix.length + slug.length) return slug;
    }
  }
  // Any file directly in a slot folder is a chapter file, named by its stem —
  // whatever its case or extension (G3 r2 M4). A site document there (a course map) belongs to the course.
  const direct = /^([^/]+\/)([^/]+)$/.exec(path);
  if (direct && l.unitFolders.has(direct[1]!)) {
    if (l.siteDocs.has(path)) return null;
    return direct[2]!.replace(/\.[^.]*$/, "").replace(/\.slides$/i, "");
  }
  return null;
}

/** Assign a working-repo path to its unit (publisher §2). */
export function unitOf(path: string, chapters: ReadonlySet<string>, everPublishedChapters: ReadonlySet<string>, def: SiteType = defaultDefinition()): Unit {
  if (!isProjectable(path)) return { kind: "none" };
  const slug = chapterSlugOf(path, def);
  const FIGURES_FOLDER = layoutOf(def).figures;
  if (slug !== null) {
    if (chapters.has(slug)) return { kind: "chapter", slug };
    return everPublishedChapters.has(slug) ? { kind: "chapter", slug } : { kind: "orphan", slug };
  }
  if (FIGURES_FOLDER && path.startsWith(FIGURES_FOLDER)) return { kind: "asset", path };
  return { kind: "course" };
}

/* -------------------------------------------------------------------------- *
 * Decisions
 * -------------------------------------------------------------------------- */

export type Severity = "always" | "default" | "never";
export interface Finding {
  unit: string; // unitKey
  path?: string;
  check: string;
  severity: Severity;
  message: string;
}

/* -------------------------------------------------------------------------- *
 * Assembly
 * -------------------------------------------------------------------------- */

export interface TreeFile {
  /** Existing blob id (reused), or text to write. */
  blobSha?: string;
  text?: string;
  /** The working-copy blob this file comes from (recorded, so "changed since Publish" compares sources). */
  sourceBlob?: string;
}

/* -------------------------------------------------------------------------- *
 * One rule set: what Publish does with each file (course-map-v3 §1 V3–V6)
 * -------------------------------------------------------------------------- */

/**
 * What a Publish does with one file. The Publish job and the Publish page both ask this, so the page can't disagree
 * with the job:
 * - `up`: goes out as it is now (first time, or changed since it was published);
 * - `stays`: public now and unchanged;
 * - `kept`: stays at its last published version (a draft, or a completed page that links to something private);
 * - `leaves`: public now, leaves the public copy at this Publish;
 * - `never`: not public, and not published this time.
 */
export type PublishFate = "up" | "stays" | "kept" | "leaves" | "never";
/** Why a file is not (or no longer) going out as it is now. */
export type FateReason = "draft" | "withdrawn" | "held" | "links-private" | "not-placed";

export interface FateInput {
  path: string;
  status: FileStatus;
  /** Public now (in `published_files`). */
  before: boolean;
  /** The current source differs from the one it was published from (meaningless when not `before`). */
  changed: boolean;
  /** Held back in this Publish (only a first-time file can be held: a file public now is never affected). */
  held?: boolean;
  /** A page whose current text links to a path under private/ (V6). */
  linksPrivate?: boolean;
}

export interface FileFate { fate: PublishFate; reason?: FateReason; /** Becomes public for the first time. */ first: boolean }

/**
 * The fate of one file that has a place to be published (`publishCandidate`). Statuses decide; content never does,
 * except the path-only check for links to private/ (V6). Whether the website LISTS a file (`isOnWebsite`) never
 * changes its fate: a planning page (`website: false`) is published when completed, just not listed (draft 19).
 */
export function fileFate(i: FateInput): FileFate {
  if (i.status === "withdrawn") return i.before ? { fate: "leaves", reason: "withdrawn", first: false } : { fate: "never", reason: "withdrawn", first: false };
  const goesOut = isPage(i.path) ? i.status === "completed" : true;
  if (!goesOut) return i.before ? { fate: "kept", reason: "draft", first: false } : { fate: "never", reason: "draft", first: false };
  if (i.linksPrivate && isPage(i.path)) return i.before ? { fate: "kept", reason: "links-private", first: false } : { fate: "never", reason: "links-private", first: false };
  if (!i.before) return i.held ? { fate: "never", reason: "held", first: false } : { fate: "up", first: true };
  return i.changed ? { fate: "up", first: false } : { fate: "stays", first: false };
}

/**
 * The unit of a working file that has a place to be published, or null: a kind the website serves, placed (not
 * private, not generated, not under a chapter the course doesn't have), and allowed by the add-ons (the course
 * website's files only while it is on; term files only for the current term).
 */
export function publishCandidate(path: string, manifest: WorkingManifestV3, chapters: ReadonlySet<string>, everPublished: ReadonlySet<string>, def: SiteType = definitionOf(manifest), figures?: ReadonlySet<string>): string | null {
  if (fileKind(path) === null) return null;
  const u = unitOf(path, chapters, everPublished, def);
  if (u.kind === "none" || u.kind === "orphan" || (u.kind === "chapter" && !chapters.has(u.slug))) return null;
  if (!addonsAllowPublish(path, manifest, undefined, figures)) return null;
  return unitKey(u);
}

/**
 * The loose term pictures that publish (closed-loop round 2, M2): those an on item's page that goes out shows, read from
 * the pages' texts (`texts`: path → text; a page not read shows nothing). A page that goes out as it is now
 * (`kept: false`) brings its pictures; a kept draft (its last published version stays) keeps only pictures already
 * public (`published`), never a new one. Path detection only (`linkTargets`).
 */
export function termFigures(c: ReturnType<typeof termFigureCandidates>, texts: ReadonlyMap<string, string>, published: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!c.pictures.length) return out;
  const pictures = new Set(c.pictures);
  for (const pg of c.pages) {
    const text = texts.get(pg.path);
    if (text === undefined) continue;
    for (const t of linkTargets(pg.path, text)) if (pictures.has(t) && (!pg.kept || published.has(t))) out.add(t);
  }
  return out;
}

export interface PlanInput {
  manifest: WorkingManifestV3;
  /** Every file at the working version: path → blob id. */
  working: ReadonlyMap<string, string>;
  /** What is public now (`published_files`): path → unit, public blob and the working blob it came from. */
  published: ReadonlyMap<string, { unit: string; blobSha?: string | null; sourceBlob?: string | null }>;
  /** First-time files held back in this Publish. */
  held?: ReadonlySet<string>;
  /** Pages whose current text links to a path under private/. */
  linksPrivate?: ReadonlySet<string>;
  /** Loose term pictures an on item's page shows (`termFigures`; without it none publishes, closed-loop round 2, M2). */
  termFigures?: ReadonlySet<string>;
}

export interface PlannedFile extends FileFate {
  path: string;
  unit: string;
  status: FileStatus;
  /** Listed on the website (false: a planning page, public, not listed). */
  listed: boolean;
}

/**
 * What a Publish would do with every file (the Publish page's list; the job decides by the same `fileFate`). Files
 * public now that no longer have a place (deleted, moved into Private, a removed chapter, an add-on switched off)
 * leave. (The job also keeps a deleted figure while a kept draft's published version still shows it; that needs the
 * published texts, so it is the job's alone.)
 */
export function publishPlan(i0: PlanInput): PlannedFile[] {
  // This semester (course-map-v3 §5): every term's items written out, term pages' statuses as their items say (as the job).
  const i = { ...i0, manifest: forPublish(i0.manifest, i0.working.keys(), new Set(i0.published.keys())) };
  const def = definitionOf(i.manifest);
  const chapters = new Set(i.manifest.units.map((c) => c.slug));
  const everPublished = new Set([...i.published.values()].filter((f) => f.unit.startsWith("chapter:")).map((f) => f.unit.slice(8)));
  const out: PlannedFile[] = [];
  const seen = new Set<string>();
  for (const [path, blob] of i.working) {
    const unit = publishCandidate(path, i.manifest, chapters, everPublished, def, i.termFigures);
    if (unit === null) continue;
    seen.add(path);
    const pub = i.published.get(path);
    const status = statusOf(i.manifest.status, path);
    const f = fileFate({
      path, status, before: pub !== undefined,
      // Compared with the source it was published from (the public copy of an SVG or a cleaned page differs from it).
      changed: pub !== undefined && (pub.sourceBlob ?? pub.blobSha) !== blob,
      held: i.held?.has(path) ?? false, linksPrivate: i.linksPrivate?.has(path) ?? false,
    });
    out.push({ path, unit, status, listed: isOnWebsite(path, def), ...f });
  }
  for (const [path, pub] of i.published) {
    if (seen.has(path) || isPublishGenerated(path)) continue;
    out.push({ path, unit: pub.unit, status: statusOf(i.manifest.status, path), listed: isOnWebsite(path, def), fate: "leaves", reason: "not-placed", first: false });
  }
  return out;
}

/**
 * The first-time files ticked when the Publish dialog opens (V5, §6.1). Under the visibility rule (a committed run
 * recorded `visibility: 2`): every one (the person already marked it completed or switched it on). Before it (a
 * course's first Publish under the new rule): only planning pages (public, not listed), everything else unticked, so
 * nothing becomes public that the person didn't tick.
 */
export function firstTimeTicks(items: ReadonlyArray<Pick<PlannedFile, "path" | "first" | "listed">>, underRule: boolean): Set<string> {
  return new Set(items.filter((x) => x.first && (underRule || !x.listed)).map((x) => x.path));
}

/**
 * The targets under private/ that a page's text links to (Markdown links, images, src/href): path detection only. A
 * folder address counts too (`../private/instructor/` names a private place), checked before anything else skips it.
 */
export function privateLinkTargets(fromPath: string, text: string): string[] {
  return linkTargets(fromPath, text, { folders: true }).filter((t) => inPrivateSpace(t) || t === "private" || t === "private/" || t.startsWith("private/"));
}

/* -------------------------------------------------------------------------- *
 * Assembly by file (family SITE-TYPE-CONTRACT §7: the person decides)
 * -------------------------------------------------------------------------- */

export interface FileAssembleInput {
  /** Placed, readable, safe files at the pinned working version W (path → file), with their unit key. */
  working: ReadonlyMap<string, TreeFile & { unit: string }>;
  /** The last published version of each public file (path → file + unit). */
  published: ReadonlyMap<string, TreeFile & { unit: string }>;
  /** Published texts of pages (to keep the deleted figures a kept draft still shows). */
  publishedTexts?: ReadonlyMap<string, string>;
  /**
   * Every file in the course at W (path → blob), placed or not (closed-loop round 1, P-M4): a figure a kept draft still
   * shows is kept only when it is gone from the whole course. Without it, none is kept (fail closed).
   */
  workingTree?: ReadonlyMap<string, string>;
  status: StatusMap | undefined;
  manifest: WorkingManifestV3;
  /** Files Publish generates (`.alembic/…`), already computed. */
  generated?: ReadonlyMap<string, TreeFile>;
  /** First-time files held back in this Publish (V5); a file public now is never affected. */
  held?: ReadonlySet<string>;
  /** Pages whose current text links to a path under private/ (V6): not published as they are now. */
  linksPrivate?: ReadonlySet<string>;
  /** The details the public copy holds now (its alembic.json): a derived detail keeps its value when nothing new gives one. */
  publicDetails?: Readonly<Record<string, string>>;
}

/** How a derived detail was filled at this Publish (course-map-v3 §4.1): from the page published now, kept, or typed. */
export type DerivedFill = "page" | "kept" | "typed";

export interface FileAssembly {
  files: Map<string, TreeFile & { origin: "unit" | "generated"; unit: string }>;
  /** Chapters with at least one page on the website. */
  publishedChapters: Set<string>;
  /** Pages that stay at their last published version (drafts; completed pages that link to something private). */
  kept: string[];
  /** First-time files held back in this Publish. */
  held: string[];
  /** Completed pages not published as they are now because they link to something private. */
  linksPrivate: string[];
  /** The derived details the course chose (`detailSources` "from"), and how each was filled (course-map-v3 §4.1). */
  derived: Record<string, DerivedFill>;
}

/**
 * The public details (course-map-v3 §4.1, contract draft 21): a detail the course takes from its page (`detailSources`
 * "from") is that page's section as published NOW (a completed page going out as it is now; never a draft, a held or
 * kept page, or anything under private/); when that gives nothing (the page a draft, the heading missing or twice, the
 * section empty), the value the public copy holds stays; with none, the typed value. Every other detail as typed.
 */
export function publicDetailsOf(
  manifest: WorkingManifestV3, def: SiteType,
  published: ReadonlyMap<string, { text?: string; origin: string }>, status: StatusMap | undefined, kept: ReadonlySet<string>,
  publicDetails: Readonly<Record<string, string>> | undefined,
): { details: Record<string, string>; derived: Record<string, DerivedFill> } {
  const details: Record<string, string> = { ...(manifest.details ?? {}) };
  const derived: Record<string, DerivedFill> = {};
  for (const d of derivedDetails(def)) {
    const id = d.detail.id;
    if (detailSourceOf(manifest, id) !== "from") continue;
    const f = published.get(d.path);
    const fresh = f && f.origin === "unit" && f.text !== undefined && !kept.has(d.path) && statusOf(status, d.path) === "completed" && !inPrivateSpace(d.path)
      ? derivedValue(f.text, d.heading, d.detail.max, d.detail.type) : null;
    const before = publicDetails?.[id];
    if (fresh) { details[id] = fresh; derived[id] = "page"; }
    else if (typeof before === "string" && before.trim()) { details[id] = before.slice(0, d.detail.max); derived[id] = "kept"; }
    else derived[id] = "typed";
  }
  return { details, derived };
}

/**
 * What the public copy holds after a Publish (it mirrors this; anything else goes): each placed file by `fileFate`
 * (completed pages as they are now, planning pages included; drafts at their last published version; other public
 * files as they are now, unless withdrawn; held and private-linking pages not as they are now); a figure deleted
 * since stays only while a kept draft still shows it. Nothing about content is decided here.
 */
export function assembleByFile(i: FileAssembleInput): FileAssembly {
  const files: FileAssembly["files"] = new Map();
  // The course's own type (an unknown type throws: Publish stops before this).
  definitionOf(i.manifest);
  const kept: string[] = [];
  const held: string[] = [];
  const linksPrivate: string[] = [];
  for (const [path, f] of i.working) {
    const before = i.published.get(path);
    const fate = fileFate({
      path, status: statusOf(i.status, path), before: before !== undefined, changed: true,
      held: i.held?.has(path) ?? false, linksPrivate: i.linksPrivate?.has(path) ?? false,
    });
    if (fate.reason === "held") held.push(path);
    if (fate.reason === "links-private") linksPrivate.push(path);
    if (fate.fate === "up" || fate.fate === "stays") { files.set(path, { blobSha: f.blobSha, text: f.text, sourceBlob: f.sourceBlob, origin: "unit", unit: f.unit }); continue; }
    // Kept at its last published version.
    if (fate.fate === "kept" && before) { files.set(path, { blobSha: before.blobSha, text: before.text, sourceBlob: before.sourceBlob, origin: "unit", unit: before.unit }); kept.push(path); }
  }
  // Deleted figures (and other non-page files) a kept draft's published version still shows.
  const keptLinks = new Set<string>();
  for (const path of kept) {
    const text = i.publishedTexts?.get(path);
    if (text) for (const target of relativeLinks(path, text)) keptLinks.add(target);
  }
  // Only a file deleted from the course (P-M4): one still in it but not placed (a term item switched off, an upcoming
  // term, an add-on off) follows its own rule and leaves; never anything under private/ or in This semester's folders
  // (a term moved to Private, an item off), and never a picture whose content now sits under private/ (moved there).
  const privateBlobs = new Set([...(i.workingTree ?? new Map<string, string>())].filter(([p]) => p.startsWith("private/") || inPrivateSpace(p)).map(([, b]) => b));
  for (const [path, f] of i.published) {
    if (files.has(path) || i.working.has(path) || isPage(path)) continue;
    if (statusOf(i.status, path) === "withdrawn" || !keptLinks.has(path)) continue;
    if (!i.workingTree || i.workingTree.has(path)) continue;
    if (path.startsWith("private/") || inPrivateSpace(path) || path.startsWith(`${TERM_ROOT}/`)) continue;
    const source = f.sourceBlob ?? f.blobSha;
    if ((source && privateBlobs.has(source)) || (f.blobSha && privateBlobs.has(f.blobSha))) continue;
    files.set(path, { blobSha: f.blobSha, text: f.text, sourceBlob: f.sourceBlob, origin: "unit", unit: f.unit });
  }
  // Chapters with a page LISTED on the website (a chapter with only planning pages public isn't on the website's lists).
  const def = definitionOf(i.manifest);
  const publishedChapters = new Set<string>();
  for (const [path, f] of files) if (f.unit.startsWith("chapter:") && isPage(path) && isOnWebsite(path, def)) publishedChapters.add(f.unit.slice(8));

  // The course's own pages the public copy holds, each with its title read from the page as published (the title's one
  // home, owner 2026-12-06); their order and titles go in the public manifest for the website.
  const publishedPages = new Map<string, string>();
  for (const [p, f] of files) if (isCoursePagePath(p)) publishedPages.set(p, coursePageTitleOf(f.text ?? i.publishedTexts?.get(p)));
  // The details as published (a derived detail from its page's published version, course-map-v3 §4.1).
  const { details, derived } = publicDetailsOf(i.manifest, def, files, i.status, new Set(kept), i.publicDetails);
  // The public manifest names only what the public copy holds (term items: on and published, course-map-v3 §5, V2).
  // Term items' titles likewise (owner 2026-12-07): each from its page as it goes out (else as it is public now).
  const titled = withTermTitles(i.manifest, (p) => coursePageTitleOf(files.get(p)?.text ?? i.publishedTexts?.get(p)));
  const pub = toPublicManifest(titled, publishedChapters, publishedPages, details, new Set(files.keys()));
  files.set("alembic.json", { text: JSON.stringify(pub, null, 2) + "\n", origin: "generated", unit: "course" });
  for (const [path, f] of i.generated ?? []) files.set(path, { ...f, origin: "generated", unit: "course" });
  for (const [path, f] of files) assertPublishWritable(path, f.origin);
  return { files, publishedChapters, kept, held, linksPrivate, derived };
}

/**
 * The public manifest after a removal-only Publish (closed-loop round 1, P-L1): only what the public copy still holds
 * is named — the course's own pages, term items (a term with none left is dropped, the current term kept) and chapters
 * (`chapters`: those with a page left). Everything else as the last Publish wrote it. Anything not an object: as it is.
 */
export function prunePublicManifest(pm: unknown, remaining: ReadonlySet<string>, chapters?: ReadonlySet<string>): unknown {
  if (!pm || typeof pm !== "object" || Array.isArray(pm)) return pm;
  const out: Record<string, unknown> = { ...(pm as Record<string, unknown>) };
  if (Array.isArray(out.pages)) {
    const pages = out.pages.filter((e) => { const p = typeof e === "string" ? e : (e as { path?: unknown } | null)?.path; return typeof p === "string" && remaining.has(p); });
    if (pages.length) out.pages = pages; else delete out.pages;
  }
  if (Array.isArray(out.terms)) {
    out.terms = (out.terms as Array<Record<string, unknown> | null>).flatMap((t) => {
      if (!t || typeof t.slug !== "string") return [];
      // A term written before step 4 (no `items`): the website lists its pages from the public tree, so it stays as it
      // is (closed-loop round 2, L1): an empty list would hide every page of it from the menu.
      if (!Array.isArray(t.items)) return [t];
      const items = Array.isArray(t.items) ? (t.items as Array<{ id?: unknown } | null>).filter((i) => typeof i?.id === "string" && itemPublicPaths(t.slug as string, i.id, remaining).length) : [];
      return items.length || t.slug === out.currentTerm ? [{ ...t, items }] : [];
    });
  }
  if (chapters && Array.isArray(out.units)) out.units = (out.units as Array<{ slug?: unknown } | null>).filter((u) => typeof u?.slug === "string" && chapters.has(u.slug));
  return out;
}

/* -------------------------------------------------------------------------- *
 * Links (closed-loop round 1, P-M3: one reading, `link-scan.ts`)
 * -------------------------------------------------------------------------- */

/**
 * The course paths a page's text links to or embeds (Markdown links with any title form, `<…>` with spaces, reference
 * definitions, images, `src`/`href` in raw HTML quoted or not), read by orz-markdown's own parser and as written.
 */
export function relativeLinks(fromPath: string, text: string): string[] {
  return linkTargets(fromPath, text);
}
