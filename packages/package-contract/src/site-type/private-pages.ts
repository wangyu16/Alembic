/**
 * New private pages from the Private tab (owner 2026-12-03): the kinds of page offered and where a new one goes, from
 * the course's type definition (FD-10), never a list of Alembic's own folders. Pure.
 *
 * - **Kinds:** the page formats a site type may use (the schema's `Format`: a page, slides, a printable page — the
 *   carriers Alembic has editors for). Each starts with its header (the carrier named for slides and printable pages)
 *   and its title only: the type's starters are shaped for its chapters' parts (objectives, a concept map …), which is
 *   content, and a private page is the person's own.
 * - **Where:** the type's first private place people edit (`private: [{ path, who: "editor" }]`, Coursewerk's
 *   `private/instructor`); a type that declares none: Alembic's own private files folder.
 */
import { PRIVATE_FILES_FOLDER } from "../private-files";
import { Format, type SiteType } from "./schema";

export type PageFormat = (typeof Format.options)[number];

export interface PrivatePageKind {
  format: PageFormat;
  /** What people call it. */
  label: string;
  /** The file name's ending. */
  ext: string;
}

const LABELS: Record<PageFormat, string> = { md: "Page", slides: "Slides", paged: "Printable page" };
const ENDINGS: Record<PageFormat, string> = { md: ".md", slides: ".slides.md", paged: ".paged.md" };

/** The kinds of private page a course of this type may start, in the schema's order. */
export function privatePageKinds(_def: SiteType): PrivatePageKind[] {
  return Format.options.map((format) => ({ format, label: LABELS[format], ext: ENDINGS[format] }));
}

/** The folder new private pages go to (no trailing slash). */
export function privatePagesFolder(def: SiteType): string {
  const own = (def.private ?? []).find((p) => p.who === "editor" && !/\.[a-z0-9]+$/i.test(p.path));
  return (own?.path ?? PRIVATE_FILES_FOLDER).replace(/\/+$/, "");
}

/** A file stem from a title: lowercase letters, digits and single hyphens, at most 60 characters ("page" if none). */
export function privatePageSlug(title: string): string {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "page";
}

const oneLine = (t: string) => t.replace(/\}\}/g, "} }").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || "Untitled";

/** A new private page's starting text: its header (FC-18) and its title. */
export function privatePageText(format: PageFormat, title: string, uid: string): string {
  const t = oneLine(title);
  const carrier = format === "md" ? "" : `carrier: ${format}\n`;
  return `{{nyml\nkind: document\nformat: 1\n${carrier}title: ${t}\nuid: ${uid.replace(/[^A-Za-z0-9_-]/g, "")}\n}}\n\n# ${t}\n\n`;
}

/** Where a new private page of this format and title goes, avoiding the names in `taken` ("-2", "-3", …). */
export function privatePagePath(def: SiteType, format: PageFormat, title: string, taken: ReadonlySet<string>): string {
  const folder = privatePagesFolder(def);
  const stem = privatePageSlug(title);
  const ending = ENDINGS[format];
  let path = `${folder}/${stem}${ending}`;
  for (let n = 2; taken.has(path) && n < 1000; n++) path = `${folder}/${stem}-${n}${ending}`;
  return path;
}
