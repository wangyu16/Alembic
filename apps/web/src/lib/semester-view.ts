/**
 * This semester's page as a catalogue (course-map-v3 §5, step 4; the agreed mock-up): the chosen term's items in
 * order, then the common items it doesn't list yet (off, to switch on), each with its page and its uploaded files.
 * Pure: from the terms with their items (`termsWithItems`) and the course's files.
 */
import { COMMON_TERM_ITEMS, commonTermItem, isPage, itemPublicPaths, termItemPath, termPageState, termPlace, type StatusMap, type TermItem, type TermPageState } from "@alembic/package-contract";

/**
 * This semester's address: a term (none: the current one), an outcome line, a part of the page. With an outcome line the
 * part is named in the query too (`at`), so the page says the outcome inside that part, where the person looks (UI-3):
 * the part after `#` never reaches the server.
 */
export function semesterHref(packageId: string, term: string | null, msg?: string, at?: string): string {
  const q = new URLSearchParams();
  if (term) q.set("term", term);
  if (msg) q.set("m", msg);
  if (msg && at) q.set("at", at);
  const s = q.toString();
  return `/workspace/${packageId}/s/semester${s ? `?${s}` : ""}${at ? `#${at}` : ""}`;
}

/** The parts of This semester an action comes back to. */
export type SemesterPart = "catalogue" | "own" | "files" | "terms";

/** The part whose outcome line it is (`?at=`; none or anything else: the catalogue, where most actions are). */
export function outcomePart(at: string | undefined): SemesterPart {
  return at === "own" || at === "files" || at === "terms" ? at : "catalogue";
}

/**
 * A stored line with one kind of apostrophe: an ASCII one right after a curly-quoted name (“Summer 2026”'s items, in
 * lines written before 2026-12-07) is said ’, as everywhere else.
 */
export function tidyApostrophes(text: string): string {
  return text.replace(/([”’])'(?=s\b)/g, "$1’");
}

/** A term in Private, in one line: its files and where its pages are, or that none of it is in Private (now). */
export function privateTermLine(count: number, pagesFolder: string): string {
  if (count === 0) return "no pages or files of it in Private";
  return `${count === 1 ? "1 file" : `${count} files`} · pages in ${pagesFolder.replace(/\/$/, "")}`;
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
  /**
   * Its pages that are drafts while it is on (closed-loop round 1, O-H1): `kept` (the website keeps the last published
   * version) or `unpublished` (stays out until marked completed). Off (round 2, M1): the drafts in its folder, each
   * `unpublished` (switching it on marks only its own page completed).
   */
  drafts: Array<{ path: string; state: Exclude<TermPageState, "completed" | "withdrawn"> }>;
  /** A common item's form and line ("dated list"; what it is); an own page: none. */
  form?: string;
  what?: string;
  takesFiles: boolean;
}

/** The catalogue of one term: its items in order, then the common items it doesn't list (off). */
export function catalogueRows(slug: string, items: readonly TermItem[], paths: Iterable<string>, status?: StatusMap, published?: ReadonlySet<string>): CatalogueRow[] {
  const all = [...paths];
  const has = new Set(all);
  const row = (i: TermItem, listed: boolean): CatalogueRow => {
    const page = has.has(termItemPath(slug, i.id)) ? termItemPath(slug, i.id) : null;
    const owned = itemPublicPaths(slug, i.id, all).filter((p) => p !== page);
    const c = commonTermItem(i.kind);
    const on = listed && i.on;
    // On: its pages that are drafts. Off (closed-loop round 2, M1): the drafts in its folder, which switching it on
    // leaves off the website (only its own page is marked completed by the switch), so the teacher sees them first.
    const drafts = on
      ? [page, ...owned.filter((p) => isPage(p))].filter((p): p is string => !!p && isPage(p))
        .map((p) => ({ path: p, state: termPageState(status, p, published) }))
        .filter((d): d is CatalogueRow["drafts"][number] => d.state === "kept" || d.state === "unpublished")
      : listed ? owned.filter((p) => isPage(p) && termPageState(status, p, published) !== "completed" && termPageState(status, p, published) !== "withdrawn")
        .map((p) => ({ path: p, state: "unpublished" as const })) : [];
    return {
      id: i.id, title: i.title, kind: i.kind, listed, on, page, drafts,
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

/**
 * Files in a term folder no item owns (an older term's pictures …): kept in the course; a picture is published only while
 * a page of an on item that goes out shows it, anything else never (closed-loop round 2, M2).
 */
export function looseTermFiles(slug: string, items: readonly TermItem[], paths: Iterable<string>): string[] {
  const ids = new Set(items.map((i) => i.id));
  return [...paths].filter((p) => {
    const at = termPlace(p);
    return at?.term === slug && (!at.id || !ids.has(at.id));
  }).sort();
}

/**
 * The pages that link into some folders (a whole term's move, closed-loop round 1, O-M3), from every page's links
 * (`links`: page → the paths it links to; null: it couldn't be read). `all`: every such page outside the folders (their
 * links follow the move); `publicLinkers`: those outside Private (into Private their links are never rewritten: the
 * confirmation names them, their links stop working on the website); `unknown`: some page couldn't be read.
 */
export function linkersInto(links: ReadonlyMap<string, ReadonlySet<string> | null>, folders: readonly string[]): { all: string[]; publicLinkers: string[]; unknown: boolean } {
  const inside = (p: string) => folders.some((f) => p.startsWith(f));
  const all: string[] = [];
  let unknown = false;
  for (const [page, targets] of links) {
    if (inside(page)) continue;
    if (targets === null) { unknown = true; continue; }
    if ([...targets].some(inside)) all.push(page);
  }
  all.sort();
  return { all, publicLinkers: all.filter((p) => p !== "private" && !p.startsWith("private/")), unknown };
}

/** A page of an item that is on, as the Publish dialog shows it (closed-loop round 1). */
export interface PublishTermPage { path: string; how: "out" | "stays" | "kept" | "unpublished" | "held" | "links-private" }
export interface PublishTermSection { slug: string; title: string; standing: "current" | "earlier" | "upcoming"; items: Array<{ id: string; title: string; pages: PublishTermPage[]; files: number }> }

/**
 * The Publish dialog's This semester section (closed-loop round 1): each term that publishes (current, earlier) with its
 * items that are on and their pages, each page with what this Publish does with it — goes out, stays, a draft that
 * keeps its last published version (kept) or stays out (unpublished) — and an upcoming term named as not public yet.
 * `plan`: the Publish page's plan (`publishPlan`, the job's own rule), by path.
 */
export function publishTermSection(terms: ReadonlyArray<{ slug: string; title: string; standing: "current" | "earlier" | "upcoming"; items: readonly TermItem[] }>, paths: Iterable<string>,
  plan: ReadonlyMap<string, { fate: string; reason?: string }>): PublishTermSection[] {
  const all = [...paths];
  return terms.map((t) => ({
    slug: t.slug, title: t.title, standing: t.standing,
    items: t.items.filter((i) => i.on).map((i) => {
      const owned = itemPublicPaths(t.slug, i.id, all);
      const pages = owned.filter((p) => isPage(p)).map((p): PublishTermPage => {
        const f = plan.get(p);
        const how: PublishTermPage["how"] = t.standing === "upcoming" || !f ? "unpublished"
          : f.fate === "up" ? "out" : f.fate === "stays" ? "stays"
          : f.reason === "held" ? "held" : f.reason === "links-private" ? "links-private"
          : f.fate === "kept" ? "kept" : "unpublished";
        return { path: p, how };
      });
      return { id: i.id, title: i.title, pages, files: owned.length - pages.length };
    }),
  })).filter((t) => t.items.length);
}
