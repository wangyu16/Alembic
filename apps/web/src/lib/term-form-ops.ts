/**
 * This semester's forms' changes (course-map-v3 §5, owner 2026-12-09): each change is read from the page's text as it
 * is now and written back into it, the page's header and everything the change doesn't touch kept exactly. The shapes
 * are package-contract's (`term-forms.ts`); this is the thin client's arithmetic over them. Pure.
 *
 * Every change goes from the editor's current text (a co-author's change that came in meanwhile is in it), so the form
 * never writes over what it didn't show. A text no longer in the shape is never written: `edit` says so instead.
 */
import {
  normalizeTermForm, placeAnnouncement, readTermForm, TERM_TABLE_COLUMNS, writeTermForm,
  type Announcement, type TermFormKind, type TermFormValues, type TermLink, type TermTableKind,
} from "@alembic/package-contract";

/**
 * Why a change wasn't made: the text isn't in the form's shape now; nothing changed; the entry was changed or removed
 * meanwhile (by someone else); the result would not read back as the form (a list left with only its text above).
 */
export type FormEdit = { ok: true; text: string } | { ok: false; why: "not-shape" | "unchanged" | "changed" | "would-leave-shape" };

/** A change's answer that the entry it was about isn't there as the person saw it any more. */
export const CHANGED = Symbol("changed");

/** The page's text with `change` made to its form's value (made valid), or why not. */
export function edit<K extends TermFormKind>(kind: K, text: string, change: (v: TermFormValues[K]) => TermFormValues[K] | typeof CHANGED): FormEdit {
  const read = readTermForm(kind, text);
  if (!read) return { ok: false, why: "not-shape" };
  const v = change(structuredClone(read.value));
  if (v === CHANGED) return { ok: false, why: "changed" };
  const value = normalizeTermForm(kind, v);
  // Nothing changed: never rewritten (a page in the earlier shape stays as it is until a real change).
  if (JSON.stringify(value) === JSON.stringify(read.value) && read.start === "shape") return { ok: false, why: "unchanged" };
  // A real change writes the current shape (a page in the earlier one is written over in it: term-forms.ts).
  const next = writeTermForm(kind, read.head, value);
  if (next === text) return { ok: false, why: "unchanged" };
  // Never write what the form couldn't open again (it would open as text next time).
  return readTermForm(kind, next) ? { ok: true, text: next } : { ok: false, why: "would-leave-shape" };
}

// ——— announcements ———

/** Post one, at its date's place (newest first). */
export const postAnnouncement = (text: string, a: Announcement) =>
  edit("announcements", text, (v) => ({ ...v, items: placeAnnouncement(v.items, a) }));

/**
 * Change the one the person opened (`was`, seen at `index`; else refused as changed meanwhile).
 * A new date moves it to that date's place; the same date keeps its place.
 */
export function editAnnouncement(text: string, index: number, was: Announcement, now: Announcement): FormEdit {
  return edit("announcements", text, (v) => {
    const at = findEntry(v.items, index, was);
    if (at < 0) return CHANGED;
    if (now.date === was.date) { v.items[at] = now; return v; }
    const rest = v.items.filter((_, k) => k !== at);
    return { ...v, items: placeAnnouncement(rest, now) };
  });
}

/** Remove the one the person saw at `index` (only while it is still `was`). */
export function removeAt<K extends "announcements" | "links">(kind: K, text: string, index: number, was: K extends "announcements" ? Announcement : TermLink): FormEdit {
  return edit(kind, text, (v) => {
    const list = (kind === "announcements" ? (v as TermFormValues["announcements"]).items : (v as TermFormValues["links"]).links) as Array<Announcement | TermLink>;
    const at = findEntry(list, index, was);
    if (at < 0) return CHANGED;
    list.splice(at, 1);
    return v;
  });
}

/** Put a removed entry back where it was (Undo), or at the end when the list is shorter now. */
export function restoreAt<K extends "announcements" | "links">(kind: K, text: string, index: number, entry: K extends "announcements" ? Announcement : TermLink): FormEdit {
  return edit(kind, text, (v) => {
    const list = (kind === "announcements" ? (v as TermFormValues["announcements"]).items : (v as TermFormValues["links"]).links) as Array<Announcement | TermLink>;
    list.splice(Math.min(index, list.length), 0, entry);
    return v;
  });
}

const sameEntry = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where the entry the person saw (`was`, at `index` then) is now: at `index` still, or the one place it moved to (a
 * co-author added or removed one above it meanwhile); -1 when it was changed or removed, or is there more than once
 * elsewhere (then which one the person meant can't be told: refused, never guessed).
 */
export function findEntry(list: readonly unknown[], index: number, was: unknown): number {
  if (sameEntry(list[index], was)) return index;
  const at = list.flatMap((x, k) => (sameEntry(x, was) ? [k] : []));
  return at.length === 1 ? at[0]! : -1;
}

// ——— tables (schedule, assignments) ———

/** The next row: a schedule's next week number when the last row's week is a number; else empty. */
export function newRow(kind: TermTableKind, rows: readonly string[][]): string[] {
  const n = TERM_TABLE_COLUMNS[kind].length;
  const row = Array.from({ length: n }, () => "");
  const last = rows[rows.length - 1]?.[0];
  if (kind === "schedule") row[0] = last === undefined ? "1" : /^\d+$/.test(last) ? String(Number(last) + 1) : "";
  return row;
}

export const addRow = (kind: TermTableKind, text: string) => edit(kind, text, (v) => ({ ...v, rows: [...v.rows, newRow(kind, v.rows)] }));

/**
 * Set one cell of the row the person saw (`was`, at `row` then), changing nothing else: refused when that cell is no
 * longer what they saw (someone else changed it meanwhile), or the row can't be found. The row is found as it was, or
 * at `row` with the same first cell (week, assignment) when a co-author changed another of its cells meanwhile (kept).
 */
export function setCell(kind: TermTableKind, text: string, row: number, col: number, was: readonly string[], value: string): FormEdit {
  return edit(kind, text, (v) => {
    let at = findEntry(v.rows, row, was);
    if (at < 0 && was[0] && v.rows[row]?.[0] === was[0]) at = row;
    if (at < 0 || v.rows[at]?.[col] !== was[col]) return CHANGED;
    v.rows[at]![col] = value;
    return v;
  });
}

/**
 * Set one cell over whatever it holds now (the person chose to replace a co-author's value, F4): the row found as
 * `setCell` finds it, or at `row` when only this cell differs from what the person saw.
 */
export function setCellOver(kind: TermTableKind, text: string, row: number, col: number, was: readonly string[], value: string): FormEdit {
  return edit(kind, text, (v) => {
    let at = findEntry(v.rows, row, was);
    const sameElse = (r: readonly string[] | undefined) => !!r && r.length === was.length && r.every((x, j) => j === col || x === was[j]);
    if (at < 0 && ((was[0] && v.rows[row]?.[0] === was[0]) || sameElse(v.rows[row]))) at = row;
    if (at < 0 || !v.rows[at]) return CHANGED;
    v.rows[at]![col] = value;
    return v;
  });
}

/** Remove a row (only while it is still `was`). */
export function removeRow(kind: TermTableKind, text: string, row: number, was: readonly string[]): FormEdit {
  return edit(kind, text, (v) => {
    const at = findEntry(v.rows, row, was);
    return at < 0 ? CHANGED : { ...v, rows: v.rows.filter((_, k) => k !== at) };
  });
}

/** Put a removed row back (Undo). */
export const restoreRow = (kind: TermTableKind, text: string, row: number, cells: string[]) =>
  edit(kind, text, (v) => { v.rows.splice(Math.min(row, v.rows.length), 0, cells); return v; });

/** Move an entry (still `was`) one place up (-1) or down (+1): rows, links. */
export function move<K extends TermTableKind | "links">(kind: K, text: string, index: number, by: -1 | 1, was: unknown): FormEdit {
  return edit(kind, text, (v) => {
    const list = (kind === "links" ? (v as TermFormValues["links"]).links : (v as TermFormValues["schedule"]).rows) as unknown[];
    const at = findEntry(list, index, was);
    const to = at + by;
    if (at < 0 || to < 0 || to >= list.length) return CHANGED;
    [list[at], list[to]] = [list[to], list[at]];
    return v;
  });
}

// ——— office hours, links, the text above ———

/** Set an office-hours field (still `was`, else someone else changed it meanwhile). */
export const setField = (text: string, key: "who" | "when" | "where" | "book", was: string, value: string) =>
  edit("office-hours", text, (v) => (v[key] === was ? { ...v, [key]: value } : CHANGED));

/** Set an office-hours field over whatever it holds now (the person chose to replace a co-author's value, F4). */
export const setFieldOver = (text: string, key: "who" | "when" | "where" | "book", value: string) =>
  edit("office-hours", text, (v) => ({ ...v, [key]: value }));

export const addLink = (text: string, l: TermLink) => edit("links", text, (v) => ({ ...v, links: [...v.links, l] }));

export function editLink(text: string, index: number, was: TermLink, now: TermLink): FormEdit {
  return edit("links", text, (v) => {
    const at = findEntry(v.links, index, was);
    if (at < 0) return CHANGED;
    v.links[at] = now;
    return v;
  });
}

/** Set the text above (still `was`). */
export const setIntro = (kind: TermFormKind, text: string, was: string, intro: string) => edit(kind, text, (v) => (v.intro === was ? { ...v, intro } : CHANGED));
/** Set the text above over whatever it holds now (F4). */
export const setIntroOver = (kind: TermFormKind, text: string, intro: string) => edit(kind, text, (v) => ({ ...v, intro }));

// ——— a field being typed in ———

/**
 * A field the person is typing in: the page's value when they started (`was`, what their change is checked against) and
 * what they typed (`draft`). The form keeps no other copy of the page: everything else is drawn from the editor's text.
 */
export interface FieldSession { was: string; draft: string }

/**
 * The page's value changed while the field is open (a co-author's version came in): a field not typed in yet follows it
 * (and starts from it); one typed in keeps what was typed and its start, so its change is refused if that field changed.
 */
export function followPage(s: FieldSession | null, value: string): FieldSession | null {
  return s && s.draft === s.was && s.was !== value ? { was: value, draft: value } : s;
}

/** What leaving the field asks for: nothing when it still says what it started with (`same`), else this change from that start. */
export function leaveField(s: FieldSession, same: (a: string, b: string) => boolean): { was: string; next: string } | null {
  return same(s.draft, s.was) ? null : { was: s.was, next: s.draft };
}
