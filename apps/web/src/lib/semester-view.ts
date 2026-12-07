/**
 * This semester's page as a catalogue (course-map-v3 §5, step 4; the agreed mock-up): the chosen term's items in
 * order, then the common items it doesn't list yet (off, to switch on), each with its page and its uploaded files.
 * Pure: from the terms with their items (`termsWithItems`) and the course's files.
 */
import { COMMON_TERM_ITEMS, commonTermItem, isPage, itemPublicPaths, termItemPath, termPlace, type TermItem } from "@alembic/package-contract";

/** This semester's address: a term (none: the current one), an outcome line, a part of the page. */
export function semesterHref(packageId: string, term: string | null, msg?: string, at?: string): string {
  const q = new URLSearchParams();
  if (term) q.set("term", term);
  if (msg) q.set("m", msg);
  const s = q.toString();
  return `/workspace/${packageId}/s/semester${s ? `?${s}` : ""}${at ? `#${at}` : ""}`;
}

export interface CatalogueRow {
  id: string;
  title: string;
  kind: TermItem["kind"];
  /** Listed in the term (false: a common item not switched on yet). */
  listed: boolean;
  on: boolean;
  /** Its page, when it is in the course. */
  page: string | null;
  /** Its other pages (an older term's folder) and its uploaded files. */
  pages: string[];
  files: string[];
  /** A common item's form and line ("dated list"; what it is); an own page: none. */
  form?: string;
  what?: string;
  takesFiles: boolean;
}

/** The catalogue of one term: its items in order, then the common items it doesn't list (off). */
export function catalogueRows(slug: string, items: readonly TermItem[], paths: Iterable<string>): CatalogueRow[] {
  const all = [...paths];
  const has = new Set(all);
  const row = (i: TermItem, listed: boolean): CatalogueRow => {
    const page = has.has(termItemPath(slug, i.id)) ? termItemPath(slug, i.id) : null;
    const owned = itemPublicPaths(slug, i.id, all).filter((p) => p !== page);
    const c = commonTermItem(i.kind);
    return {
      id: i.id, title: i.title, kind: i.kind, listed, on: listed && i.on, page,
      pages: owned.filter((p) => isPage(p) && termPlace(p)?.how === "folder"),
      files: owned.filter((p) => termPlace(p)?.how === "files" || (termPlace(p)?.how === "folder" && !isPage(p))),
      ...(c ? { form: c.form, what: c.what } : {}),
      takesFiles: true,
    };
  };
  const listed = items.map((i) => row(i, true));
  const missing = COMMON_TERM_ITEMS.filter((c) => !items.some((i) => i.id === c.kind)).map((c) => row({ id: c.kind, kind: c.kind, title: c.label, on: false }, false));
  return [...listed, ...missing];
}

/** Files in a term folder no item owns (an older term's pictures …): kept in the course, published while any item is on. */
export function looseTermFiles(slug: string, items: readonly TermItem[], paths: Iterable<string>): string[] {
  const ids = new Set(items.map((i) => i.id));
  return [...paths].filter((p) => {
    const at = termPlace(p);
    return at?.term === slug && (!at.id || !ids.has(at.id));
  }).sort();
}
