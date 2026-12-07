/**
 * The left panel as the only map of the course (course-map-v3 §2, step 2a): its sections in order (Course, Chapters,
 * This semester while the course website is on, Pictures & media, Private; Settings is on the course home, under the
 * course's name: owner 2026-12-06), each page with its mark, the
 * course type's must-haves always listed (a missing one "not started"), extra chapter pages marked "extra". Pure: from
 * the studio outline (lib/studio-outline), so the panel, the section pages and the course home count the same way.
 * Every word about a page's kind comes from the course type (its labels); nothing here names a course's documents.
 */
import { EXAMS_FOLDER } from "@alembic/package-contract";
import type { ExpectedPage, OutlineItem, PageState, StudioOutline } from "./studio-outline";

/** One set of marks, everywhere (§2): completed, draft, not started (expected by the type), taken off the website. */
export type PanelMark = "completed" | "draft" | "missing" | "withdrawn";

export interface PanelRow {
  label: string;
  path: string;
  mark: PanelMark;
  /** Public, not listed (a planning page: the type's `website: false`). Never shown without those words (V7). */
  planning?: boolean;
  private?: boolean;
  /** An extra page inside a chapter (from before): listed, published as before, no new ones offered. */
  extra?: boolean;
  /** Expected by the course type (a must-have): counted in completion. */
  must?: boolean;
  /** One of the course's own pages (renamed, moved and removed from the Course section). */
  own?: boolean;
  /** A term item (This semester): on = public at the next Publish; off = muted, not published (no draft/completed). */
  termOn?: boolean;
  /** An upcoming term's item (round 1, P-M1): on, public only once its term is current. */
  termLater?: true;
  /** To start it when missing: a unit part's id, or a course-wide document's id. */
  part?: string;
  doc?: string;
}

export interface PanelChapter { slug: string; title: string; rows: PanelRow[]; done: number; total: number }

export interface PanelModel {
  course: PanelRow[];
  chapters: PanelChapter[];
  /** Chapters whose must-have pages are all completed. */
  chaptersDone: number;
  unitsLabel: string;
  /**
   * This semester, only while the course website is on (null: off): the current term's items that exist, and the
   * earlier terms (a public archive, folded: course-map-v3 §5).
   */
  semester: { title: string | null; rows: PanelRow[]; earlier: Array<{ slug: string; title: string; rows: PanelRow[] }>; upcoming: Array<{ slug: string; title: string; rows: PanelRow[] }> } | null;
  media: number;
  private: { pages: number; exams: number; files: number };
  /** Completed must-have pages ÷ all must-have pages (§2: the course home's completion). */
  completion: { done: number; total: number };
}

const markOf = (state: PageState | undefined): PanelMark => (state === "completed" ? "completed" : state === "withdrawn" ? "withdrawn" : "draft");

const rowOf = (i: OutlineItem, extra = false): PanelRow => ({
  label: i.label, path: i.path, mark: markOf(i.state),
  ...(i.planning ? { planning: true } : {}), ...(i.private ? { private: true } : {}), ...(extra || i.extra ? { extra: true } : {}),
  ...(i.own ? { own: true } : {}), ...(i.termOn !== undefined ? { termOn: i.termOn } : {}), ...(i.termLater ? { termLater: true as const } : {}),
});

/**
 * A section's rows: the type's must-haves first, in its order (the page if it exists, else "not started"), then the
 * section's other pages as they are (in a chapter: its extra pages, marked "extra"). Without must-haves (a type this
 * Alembic doesn't carry), the pages as they are.
 */
export function panelRows(items: readonly OutlineItem[], expected: readonly ExpectedPage[] | undefined, othersExtra = false): PanelRow[] {
  if (!expected?.length) return items.map((i) => rowOf(i));
  const byPath = new Map(items.map((i) => [i.path, i]));
  const must = new Set(expected.map((e) => e.path));
  const rows: PanelRow[] = expected.map((e) => {
    const i = byPath.get(e.path);
    const start = { ...(e.part ? { part: e.part } : {}), ...(e.doc ? { doc: e.doc } : {}) };
    if (i) return { ...rowOf(i), label: e.label, must: true, ...start };
    return { label: e.label, path: e.path, mark: "missing" as const, must: true, ...(e.planning ? { planning: true } : {}), ...start };
  });
  for (const i of items) if (!must.has(i.path)) rows.push(rowOf(i, othersExtra));
  return rows;
}

/**
 * A chapter's progress: its must-have pages completed of all of them (§2: "1/5"). Without must-haves (a type this
 * Alembic doesn't carry): its pages completed of its pages.
 */
export function rowsProgress(rows: readonly PanelRow[]): { done: number; total: number } {
  const counted = rows.some((r) => r.must) ? rows.filter((r) => r.must) : rows.filter((r) => !r.private);
  return { done: counted.filter((r) => r.mark === "completed").length, total: counted.length };
}

export function panelModel(o: StudioOutline): PanelModel {
  const course = panelRows(o.course, o.courseExpected);
  const chapters = o.units.map((u) => {
    const rows = panelRows(u.items, u.expected, true);
    return { slug: u.slug, title: u.title, rows, ...rowsProgress(rows) };
  });
  const mustRows = [...course, ...chapters.flatMap((c) => c.rows)].filter((r) => r.must);
  const counts = o.privateCounts ?? {
    pages: o.private.filter((i) => !i.path.startsWith(`${EXAMS_FOLDER}/`)).length,
    exams: o.private.filter((i) => i.path.startsWith(`${EXAMS_FOLDER}/`)).length,
    files: 0,
  };
  return {
    course,
    chapters,
    chaptersDone: chapters.filter((c) => c.total > 0 && c.done === c.total).length,
    unitsLabel: o.unitsLabel,
    semester: o.semester ? {
      title: o.semester.title, rows: o.semester.items.map((i) => rowOf(i)),
      earlier: (o.semester.earlier ?? []).map((t) => ({ slug: t.slug, title: t.title, rows: t.items.map((i) => rowOf(i)) })),
      upcoming: (o.semester.upcoming ?? []).map((t) => ({ slug: t.slug, title: t.title, rows: t.items.map((i) => rowOf(i)) })),
    } : null,
    media: o.assets,
    private: counts,
    completion: { done: mustRows.filter((r) => r.mark === "completed").length, total: mustRows.length },
  };
}

/** A mark in words (the same words in the panel's accessible names, its tooltips and the section pages). */
export function markWords(mark: PanelMark): string {
  return mark === "completed" ? "completed" : mark === "missing" ? "not started" : mark === "withdrawn" ? "taken off the website" : "draft";
}

/** The words the eye-off mark always comes with (V7). */
export const NOT_LISTED_WORDS = "public, not listed";

/** A row's full description for a screen reader or a tooltip: "Slides, draft", "Course map, draft, public, not listed". */
export function rowWords(r: Pick<PanelRow, "label" | "mark" | "planning" | "private" | "extra" | "termOn" | "termLater">): string {
  // A term item is on (public) or off (not published); an upcoming term's item that is on is public only once current.
  if (r.termOn !== undefined) return [r.label, r.termOn ? (r.termLater ? TERM_LATER_WORDS : TERM_ON_WORDS) : TERM_OFF_WORDS].join(", ");
  return [r.label, markWords(r.mark), r.planning ? NOT_LISTED_WORDS : null, r.extra ? "extra" : null, r.private ? "private" : null].filter(Boolean).join(", ");
}

/** A term item's two states in words (course-map-v3 §5: on means published at the next Publish). */
export const TERM_ON_WORDS = "on: public";
export const TERM_OFF_WORDS = "off: not published";
export const TERM_LATER_WORDS = "on: public once its term is current";
