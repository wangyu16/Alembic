/**
 * Go to… knows the newest headings (2026-11-12 hands-on check: a heading saved moments ago was "Nothing by that name",
 * even after a reload, until the course's index caught up). The course's index is read once in a while; on top of it:
 * - the page open in the editor, as it is on screen now (typed, not yet saved), and
 * - pages this person saved since that index was read (kept for the browser tab's session, so a reload has them).
 * Kept per person (audit 1 LOW-2): another person signing in in the same tab never sees them, and sign-out clears every
 * `alembic.goto.*` key (`clearGotoSession`). Pure apart from the session storage passed in; tested without a browser.
 */
import { headingsOf } from "./headings";

export type GotoIndex = Array<{ path: string; title: string | null; sections: string[] }>;
type Headings = { title: string | null; sections: string[] };

/** Saved since the index was read: kept for a while, at most a few pages. */
const SAVED_MS = 30 * 60_000;
const SAVED_MAX = 40;
/** The course's index may be read a little before a just-saved page is in it: a save this close before it still counts. */
const LAG_MS = 2 * 60_000;

/** Whose and which course: the lists are this person's, in this course. */
export interface GotoScope { packageId: string; person: string }

const live = new Map<string, Headings>();
const savedKey = (s: GotoScope) => `alembic.goto.saved.${s.person}.${s.packageId}`;
/** The course's index as read for this person (their role decides which pages it has). */
export const gotoIndexKey = (s: GotoScope) => `alembic.goto.v3.${s.person}.${s.packageId}`;

/** Sign-out: everything Go to… kept in this tab goes (audit 1 LOW-2). */
export function clearGotoSession(store: Pick<Storage, "key" | "length" | "removeItem"> | null = (() => { try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; } })()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    // Go to…'s lists, and the assistant's kept selection and "here" notes (page text; Door F audit 1 F3).
    for (let k = 0; k < store.length; k++) { const name = store.key(k); if (name && /^alembic\.(goto|selection|here)\./.test(name)) keys.push(name); }
    for (const name of keys) store.removeItem(name);
  } catch { /* storage off */ }
  live.clear();
}

/** The page open in the editor, as it is now. `text` null: the page is closed. */
export function noteLivePage(scope: GotoScope, path: string, text: string | null): void {
  const k = `${scope.person}\n${scope.packageId}\n${path}`;
  if (text === null) live.delete(k); else live.set(k, headingsOf(text));
}

type SavedEntry = Headings & { at: number };
type Store = Pick<Storage, "getItem" | "setItem">;
const session = (): Store | null => { try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; } };

function readSaved(scope: GotoScope, store: Store | null): Record<string, SavedEntry> {
  try { return (JSON.parse(store?.getItem(savedKey(scope)) ?? "{}") as Record<string, SavedEntry>) ?? {}; } catch { return {}; }
}

/** This person's text of a page reached the course: Go to… lists its headings until the index has them. */
export function noteSavedPage(scope: GotoScope, path: string, text: string, now = Date.now(), store: Store | null = session()): void {
  const all = readSaved(scope, store);
  all[path] = { ...headingsOf(text), at: now };
  const kept = Object.entries(all).filter(([, e]) => now - e.at < SAVED_MS).sort((a, b) => b[1].at - a[1].at).slice(0, SAVED_MAX);
  try { store?.setItem(savedKey(scope), JSON.stringify(Object.fromEntries(kept))); } catch { /* storage full or off */ }
}

/** The index read at `readAt`, with the open page's headings and those of pages saved since put in. */
export function withNewest(scope: GotoScope, index: GotoIndex | null, readAt: number, now = Date.now(), store: Store | null = session()): GotoIndex | null {
  const newer = new Map<string, Headings>();
  for (const [path, e] of Object.entries(readSaved(scope, store))) if (now - e.at < SAVED_MS && e.at > readAt - LAG_MS) newer.set(path, e);
  for (const [k, h] of live) { const [who, pkg, path] = k.split("\n") as [string, string, string]; if (who === scope.person && pkg === scope.packageId) newer.set(path, h); }
  if (!newer.size) return index;
  const out: GotoIndex = (index ?? []).map((p) => {
    const h = newer.get(p.path);
    if (!h) return p;
    newer.delete(p.path);
    return { path: p.path, title: h.title ?? p.title, sections: h.sections };
  });
  for (const [path, h] of newer) out.push({ path, title: h.title, sections: h.sections }); // a page new since the index
  return out;
}
