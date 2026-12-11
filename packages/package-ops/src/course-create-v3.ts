/**
 * Create a v3 course's working repo (A1/A3; package-contract-v3 §1, R26):
 * one private repository, generated from the private template into the
 * owner's GitHub account through the owner's App installation, then one
 * commit with the v3 manifest and its first chapters (all at once for
 * someone who knows their table of contents). Every path is checked
 * against the working-repo rule before it is written.
 */
import {
  generatedDocument,
  regenerate,
  profileFor,
  siteTypeOf,
  DEFAULT_SITE_TYPE,
  siteStartFiles,
  siteType,
  assertPathAllowedInWorkingRepo,
  newDocId,
  newPackageId,
  WorkingManifestV3Schema,
  type WorkingManifestV3,
} from "@alembic/package-contract";
import { addChapters, chapterPartPath, chapterPartText, chapterParts } from "./chapter-parts";

export { chapterSlug } from "./chapter-parts";

/** A file of a new course's first version: text, or bytes (pictures and other files brought in). */
export type FirstFile = { path: string; content: string } | { path: string; bytes: Uint8Array };

export interface CourseRepoDeps {
  generateFromTemplate(i: { templateOwner: string; templateRepo: string; owner: string; name: string; private: boolean; description: string }): Promise<{ owner: string; repo: string }>;
  /** The branch head once the generated repo is ready (GitHub fills it shortly after the call). */
  waitForHead(coords: { owner: string; repo: string }): Promise<string>;
  commit(coords: { owner: string; repo: string }, i: { expectedHead: string; message: string; files: FirstFile[] }): Promise<string>;
}

/** Where a new course's repository is made: the owner's account through their App installation, from the private template. */
export interface CourseRepoPlace {
  owner: string;            // the GitHub account the App is installed on
  templateOwner: string;
  privateTemplate: string;
}

export interface NewCourse extends CourseRepoPlace {
  title: string;
  license: WorkingManifestV3["license"];
  /** Chapter titles in order (blank ones skipped); none gives one, titled as the site type says (`units.first`). */
  chapters?: string[];
  /** Start every chapter's parts at once (otherwise only the required ones). */
  startParts?: boolean;
  /** The owner's name, credited in the citation (falls back to the GitHub account). */
  authorName?: string;
  /** The release of the type package's tools pinned now: a new course is made up to date with it (D5/D6). */
  harness?: { name: string; version: string };
}

export function repoNameFor(title: string, packageId: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "course";
  return `${slug}-${packageId.slice(-6)}-private`;
}

export async function createCourseRepoV3(n: NewCourse, deps: CourseRepoDeps): Promise<{
  packageId: string; manifest: WorkingManifestV3; repo: { owner: string; name: string }; head: string; files: string[];
}> {
  const packageId = newPackageId(n.title);
  // A new course gets the default type (the one place a course's type is chosen); everything after reads it from the course.
  const empty = WorkingManifestV3Schema.parse({ schemaVersion: 3, packageId, title: n.title, license: n.license, createdAt: new Date().toISOString(), chapters: [], type: DEFAULT_SITE_TYPE, ...(n.harness ? { harness: n.harness } : {}) });
  const t = siteTypeOf(empty);
  const profile = profileFor(empty);
  const titles = (n.chapters ?? []).filter((x) => x.trim());
  const { manifest, added } = addChapters(empty, titles.length ? titles : [t.definition.units?.first ?? "1"]);
  const files = [{ path: "alembic.json", content: `${JSON.stringify(manifest, null, 2)}\n` }];
  for (const ch of added) {
    for (const { part } of chapterParts(profile)) {
      if (n.startParts || profile.requiredParts.includes(part)) files.push({ path: chapterPartPath(part, ch.slug, profile), content: chapterPartText(part, ch.title, newDocId(), profile) });
    }
  }
  // The site type's own starting files (family SITE-TYPE-CONTRACT §5): template files, required site documents,
  // the licence's files and the citation.
  const start = siteStartFiles(t.definition, t.files, { title: n.title, licence: n.license, authors: n.authorName?.trim() || n.owner, year: new Date().getFullYear(), newUid: newDocId });
  for (const [path, content] of start) if (!files.some((f) => f.path === path)) files.push({ path, content });
  // A required document with a generated block (course-map-v3 §4.2) starts with the course's first chapters in it.
  const gen = generatedDocument(t.definition);
  const genFile = gen ? files.find((f) => f.path === gen.doc.path) : undefined;
  if (gen && genFile) {
    const r = regenerate(genFile.content, gen.spec, manifest.units);
    if (r.state === "written") genFile.content = r.text;
  }

  const made = await makeCourseRepo(n, { packageId, title: n.title, message: `Create course “${n.title}”`, files }, deps);
  return { packageId, manifest, ...made };
}

/**
 * The one way a new course's working repo is made, whatever its first version holds (a new course's starting files,
 * or a course brought in from a computer, §7.5a): every path is checked against the working-repo rule first, then
 * the repo is generated from the private template and the first version committed in one change.
 */
export async function makeCourseRepo(
  place: CourseRepoPlace,
  first: { packageId: string; title: string; message: string; files: FirstFile[] },
  deps: CourseRepoDeps,
): Promise<{ repo: { owner: string; name: string }; head: string; files: string[] }> {
  for (const f of first.files) assertPathAllowedInWorkingRepo(f.path);
  const files = withOwnReadme(first.files, first.title);
  const coords = await deps.generateFromTemplate({
    templateOwner: place.templateOwner, templateRepo: place.privateTemplate, owner: place.owner,
    name: repoNameFor(first.title, first.packageId), private: true, description: `Alembic course: ${first.title}`.slice(0, 300),
  });
  const base = await deps.waitForHead(coords);
  const head = await deps.commit(coords, { expectedHead: base, message: first.message, files });
  return { repo: { owner: coords.owner, name: coords.repo }, head, files: files.map((f) => f.path) };
}

/**
 * The private template's own README describes the template, not the course; at the repo's root it is the course's
 * "About this course" page, which Publish copies to the public copy once it is completed. So a first version without
 * one (a course brought in without it) gets the site type's starter instead, and the template's text never stays.
 */
function withOwnReadme(files: FirstFile[], title: string): FirstFile[] {
  if (files.some((f) => f.path === README)) return files;
  // The course's own type, from the first version's settings (an unknown type was refused before the repo was made).
  let settings: unknown = null;
  try { const a = files.find((f) => f.path === "alembic.json"); settings = a && "content" in a && typeof a.content === "string" ? JSON.parse(a.content) : null; } catch { settings = null; }
  const t = siteTypeOf(settings as { type?: unknown } | null);
  const readme = siteStartFiles(t.definition, t.files, { title, licence: "", authors: "", year: new Date().getFullYear(), newUid: newDocId }).get(README);
  return readme === undefined ? files : [...files, { path: README, content: readme }];
}
const README = "README.md";
