/**
 * What the conversation panel tells the rest of the studio in this tab (assistant-sessions-v3 §22.5, second blind check
 * 2026-12-08), through the browser only (nothing here reaches the server):
 *
 * - **A Keep was saved** (`ASSISTANT_KEPT_EVENT`): an editor open on one of the kept pages stops taking typing until
 *   the kept version arrives through its own live update, and says so (the editor lagged ~40 s behind "Saved to the
 *   course" and could be typed into meanwhile).
 * - **A reply is running** (`workingKey`): the Assistant button shows that the assistant is working while the panel is
 *   closed, and looks up the conversation's state now and then until it is not.
 * - **The transcript last seen** (`cacheKey`): reopening the panel or reloading shows it at once (skeleton, then the
 *   cached thread), while the server's read catches up (it took 6–12 s of a blank "Opening…").
 *
 * The cache is the person's own (sessionStorage: this tab only, gone when it closes), bounded, and only ever what the
 * panel already showed them.
 */
import type { ConversationView, ViewEvent } from "./assistant-thread";

export const ASSISTANT_KEPT_EVENT = "alembic:assistant-kept";
export const ASSISTANT_WORKING_EVENT = "alembic:assistant-working";

export interface KeptDetail { packageId: string; paths: string[]; waiting: boolean }

/** Tell open editors that these pages' kept versions are on their way (`waiting`: after the person's own typing pauses). */
export function announceKept(packageId: string, paths: readonly string[], waiting: boolean): void {
  try { window.dispatchEvent(new CustomEvent<KeptDetail>(ASSISTANT_KEPT_EVENT, { detail: { packageId, paths: [...paths], waiting } })); } catch { /* no window */ }
}

/** Does a Keep announcement concern this open page? */
export function keptConcerns(d: unknown, packageId: string, path: string): KeptDetail | null {
  if (!d || typeof d !== "object") return null;
  const k = d as Partial<KeptDetail>;
  if (k.packageId !== packageId || !Array.isArray(k.paths) || !k.paths.includes(path)) return null;
  return { packageId, paths: k.paths, waiting: k.waiting === true };
}

// ---- A reply running (the Assistant button) ------------------------------------------------------------------------

export const workingKey = (packageId: string) => `alembic.assistant.working.${packageId}`;

/** The panel says whether a reply of this conversation is running (null: none). */
export function noteWorking(packageId: string, conversationId: string | null, store: Pick<Storage, "setItem" | "removeItem"> | null = safeSession()): void {
  if (!store) return;
  try {
    if (conversationId) store.setItem(workingKey(packageId), JSON.stringify({ id: conversationId, at: Date.now() }));
    else store.removeItem(workingKey(packageId));
    window.dispatchEvent(new CustomEvent(ASSISTANT_WORKING_EVENT, { detail: { packageId } }));
  } catch { /* storage off */ }
}

/** The conversation whose reply was last seen running, if any (older than 30 minutes: forgotten). */
export function workingConversation(packageId: string, store: Pick<Storage, "getItem"> | null = safeSession(), now = Date.now()): string | null {
  if (!store) return null;
  try {
    const v = JSON.parse(store.getItem(workingKey(packageId)) ?? "null") as { id?: unknown; at?: unknown } | null;
    if (!v || typeof v.id !== "string" || !/^ac-[a-z0-9]{12}$/.test(v.id) || typeof v.at !== "number" || now - v.at > 30 * 60_000) return null;
    return v.id;
  } catch { return null; }
}

// ---- The transcript last seen ---------------------------------------------------------------------------------------

export const cacheKey = (conversationId: string) => `alembic.assistant.conv.${conversationId}`;
export const lastKey = (packageId: string) => `alembic.assistant.last.${packageId}`;
/** At most this much of a transcript is kept in the tab (its events from the start; the read after its cursor brings the rest). */
export const CACHE_BYTES = 400_000;

export interface CachedConversation { view: ConversationView; events: ViewEvent[] }

/**
 * A transcript as kept in the tab: the view and its events in order, as many as fit CACHE_BYTES, the cursor set to the
 * last event kept so a read after it brings the rest.
 * Null when even its turns don't fit.
 */
export function toCache(view: ConversationView, events: readonly ViewEvent[], max = CACHE_BYTES): string | null {
  const keep: ViewEvent[] = [];
  let bytes = JSON.stringify({ ...view, events: [] }).length;
  if (bytes > max) return null;
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  // Events are kept from the start (the cursor can only move forward): those that fit, in order.
  for (const e of sorted) {
    const n = JSON.stringify(e).length + 1;
    if (bytes + n > max) break;
    keep.push(e);
    bytes += n;
  }
  const cursor = keep.length ? keep[keep.length - 1]!.seq : 0;
  return JSON.stringify({ view: { ...view, events: [], cursor, more: keep.length < sorted.length }, events: keep });
}

export function fromCache(raw: string | null): CachedConversation | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as CachedConversation;
    if (!c?.view?.conversation?.id || !Array.isArray(c.events) || !Array.isArray(c.view.turns)) return null;
    return c;
  } catch { return null; }
}

export function saveCached(packageId: string | null, view: ConversationView, events: readonly ViewEvent[], store: Pick<Storage, "setItem" | "removeItem"> | null = safeSession()): void {
  if (!store) return;
  const v = toCache(view, events);
  try {
    if (v) store.setItem(cacheKey(view.conversation.id), v); else store.removeItem(cacheKey(view.conversation.id));
    if (packageId) store.setItem(lastKey(packageId), view.conversation.id);
  } catch { /* full or off: nothing kept */ }
}

export function readCached(conversationId: string, store: Pick<Storage, "getItem"> | null = safeSession()): CachedConversation | null {
  if (!store) return null;
  try { return fromCache(store.getItem(cacheKey(conversationId))); } catch { return null; }
}

/** The conversation last shown on this course in this tab (for the panel's opening skeleton), if cached. */
export function lastCached(packageId: string, store: Pick<Storage, "getItem"> | null = safeSession()): CachedConversation | null {
  if (!store) return null;
  try {
    const id = store.getItem(lastKey(packageId));
    return id && /^ac-[a-z0-9]{12}$/.test(id) ? readCached(id, store) : null;
  } catch { return null; }
}

function safeSession(): Storage | null {
  try { return typeof window !== "undefined" ? window.sessionStorage : null; } catch { return null; }
}

// ---- An open editor while a kept change comes in --------------------------------------------------------------------

/** How long an editor holds typing for a kept change before it offers Reload (or typing anyway). */
export const KEPT_HOLD_MS = 45_000;
export type KeptState = "holding" | "waiting" | "late" | "arrived";
/** What an open editor says while the assistant's kept change comes into its page (§22.5). */
export function keptNotice(s: KeptState): string {
  switch (s) {
    case "holding": return "Bringing in the assistant’s change you kept. This page takes typing again as soon as it is here.";
    case "waiting": return "The assistant’s change you kept comes into this page once your typing pauses for 2 minutes; what you type meanwhile is kept with it.";
    case "late": return "This page changed: the assistant’s change you kept hasn’t reached this screen yet. Reload to see the page as saved.";
    case "arrived": return "The assistant’s change you kept is in this page now.";
  }
}
