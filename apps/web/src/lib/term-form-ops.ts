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
  const next = writeTermForm(kind, read.head, normalizeTermForm(kind, v));
  if (next === text) return { ok: false, why: "unchanged" };
  // Never write what the form couldn't open again (it would open as text next time).
  return readTermForm(kind, next) ? { ok: true, text: next } : { ok: false, why: "would-leave-shape" };
}

// ——— announcements ———

/** Post one, at its date's place (newest first). */
export const postAnnouncement = (text: string, a: Announcement) =>
  edit("announcements", text, (v) => ({ ...v, items: placeAnnouncement(v.items, a) }));

/**
 * Change the one at `index` (still the one the person opened, else refused as changed meanwhile).
 * A new date moves it to that date's place; the same date keeps its place.
 */
export function editAnnouncement(text: string, index: number, was: Announcement, now: Announcement): FormEdit {
  return edit("announcements", text, (v) => {
    if (!sameEntry(v.items[index], was)) return CHANGED;
    if (now.date === was.date) { v.items[index] = now; return v; }
    const rest = v.items.filter((_, k) => k !== index);
    return { ...v, items: placeAnnouncement(rest, now) };
  });
}

/** Remove the one at `index` (only while it is still `was`). */
export function removeAt<K extends "announcements" | "links">(kind: K, text: string, index: number, was: K extends "announcements" ? Announcement : TermLink): FormEdit {
  return edit(kind, text, (v) => {
    const list = (kind === "announcements" ? (v as TermFormValues["announcements"]).items : (v as TermFormValues["links"]).links) as Array<Announcement | TermLink>;
    if (!sameEntry(list[index], was)) return CHANGED;
    list.splice(index, 1);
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

/** Set one cell (the row still has `was` there, else nothing changes: someone else changed it meanwhile). */
export function setCell(kind: TermTableKind, text: string, row: number, col: number, was: string, value: string): FormEdit {
  return edit(kind, text, (v) => {
    if (v.rows[row]?.[col] !== was) return CHANGED;
    v.rows[row]![col] = value;
    return v;
  });
}

/** Remove a row (only while it is still `was`). */
export function removeRow(kind: TermTableKind, text: string, row: number, was: readonly string[]): FormEdit {
  return edit(kind, text, (v) => (sameEntry(v.rows[row], was) ? { ...v, rows: v.rows.filter((_, k) => k !== row) } : CHANGED));
}

/** Put a removed row back (Undo). */
export const restoreRow = (kind: TermTableKind, text: string, row: number, cells: string[]) =>
  edit(kind, text, (v) => { v.rows.splice(Math.min(row, v.rows.length), 0, cells); return v; });

/** Move an entry (still `was`) one place up (-1) or down (+1): rows, links. */
export function move<K extends TermTableKind | "links">(kind: K, text: string, index: number, by: -1 | 1, was: unknown): FormEdit {
  return edit(kind, text, (v) => {
    const list = (kind === "links" ? (v as TermFormValues["links"]).links : (v as TermFormValues["schedule"]).rows) as unknown[];
    const to = index + by;
    if (!sameEntry(list[index], was) || to < 0 || to >= list.length) return CHANGED;
    [list[index], list[to]] = [list[to], list[index]];
    return v;
  });
}

// ——— office hours, links, the text above ———

/** Set an office-hours field (still `was`, else someone else changed it meanwhile). */
export const setField = (text: string, key: "who" | "when" | "where" | "book", was: string, value: string) =>
  edit("office-hours", text, (v) => (v[key] === was ? { ...v, [key]: value } : CHANGED));

export const addLink = (text: string, l: TermLink) => edit("links", text, (v) => ({ ...v, links: [...v.links, l] }));

export function editLink(text: string, index: number, was: TermLink, now: TermLink): FormEdit {
  return edit("links", text, (v) => {
    if (!sameEntry(v.links[index], was)) return CHANGED;
    v.links[index] = now;
    return v;
  });
}

/** Set the text above (still `was`). */
export const setIntro = (kind: TermFormKind, text: string, was: string, intro: string) => edit(kind, text, (v) => (v.intro === was ? { ...v, intro } : CHANGED));
