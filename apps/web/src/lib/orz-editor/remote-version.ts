/**
 * What an open editor does with a version of its page that comes in live (doc-editor's Realtime listener → the
 * editor's `applyRemote`). Pure, so the rule is tested against the real committer without a browser
 * (remote-version.sql.test.ts).
 *
 * The editor edits from `base` (the version its screen was last in step with) and sends that as the save's
 * `baseVersion`; the committer's version rule merges the save over whatever the course holds since `base`. So `base`
 * may only move to a version whose text is on screen (or merged into it): a base that names a text the screen doesn't
 * hold makes the next save look like an edit of that text, and it lands over it whole.
 *
 * Our own save coming back ("echo", RC.17) moves `base` without touching the screen, since the screen already holds
 * that text (and perhaps typing since). An echo is recognised by its text being the one we sent last (`lastSent`), but
 * only while nobody else's version came in after it: once one has, the same text again is someone bringing it back (an
 * Undo or a restore in History, a revert on GitHub) and the screen must follow it (assistant-sessions-v3 §22.7: a page
 * saved here, then the assistant's change kept, then undone, brought back the text this editor had saved; it was taken
 * as our echo, the screen kept the undone section, `base` named the restored text, and the next save put the section
 * back over the Undo with no conflict).
 */
import { mergeRemote } from "./merge";

export interface VersionState {
  /** The version the screen is edited from (the next save's `baseVersion`). */
  base: string | null;
  /** Its text: the merge base for versions that come in. */
  baseText: string;
  /** Our own text the course accepted last, while no one else's version came in after it; else null. */
  lastSent: string | null;
  /** How many versions of others this editor has brought in (a save sent before one can't mark its echo after it). */
  taken: number;
  /** The text this editor sent last, its version, and `taken` when it was sent (`ownEchoText`); null before any. */
  sending?: { text: string; version: string; taken: number } | null;
  /**
   * The versions whose text the screen was in step with (its base now and the latest before it; `honestBase`): a save
   * may only claim one of these as what it was edited from.
   */
  applied?: string[];
  /**
   * The text of our last save when the course didn't keep it as sent (it COMBINED it with a co-author's change, or kept
   * it beside another version): the next version that holds all of it is merged into the screen from it (`takeRemote`).
   */
  unadopted?: { text: string; from: string; kept?: boolean } | null;
}

/**
 * Our save went through but the course holds another text because of it (combined with a co-author's change made
 * meanwhile, 2026-12-10 re-check F2): the screen is still edited from the version before; the version that comes in next
 * holds this text and the co-author's (`takeRemote` merges from this text then, so our own change is not taken for
 * theirs, and typing since stays).
 */
export function noteUnadopted(s: VersionState, text: string, from: string | null, kept = false): void {
  s.unadopted = from === null ? null : { text, from, ...(kept ? { kept: true } : {}) };
}

/**
 * The text to merge a version that came in from: our last save's change put on the screen's base (it may have moved
 * while the save was on its way), when that version holds it all (the course combined it), or when the course kept our
 * text beside it with the other version on top (`kept`, BV12 D2: our text is safe in Needs you, so the screen shows
 * the course's text, keeping only what was typed since); else the base.
 */
function mergeBase(s: VersionState, remote: string): string {
  const u = s.unadopted;
  if (!u) return s.baseText;
  const own = mergeRemote(u.from, u.text, s.baseText);
  if (!own.applied) return s.baseText;
  return u.kept || holdsOwn(s.baseText, own.text, remote) ? own.text : s.baseText;
}

/** Does `remote` hold everything `sent` changed from `base` (our save, combined into it)? */
function holdsOwn(base: string, sent: string, remote: string): boolean {
  const m = mergeRemote(base, sent, remote);
  return m.applied && m.text === remote;
}

/** A page's header (FC-18: a leading `{{nyml … }}` block), as the course reads it at the top of the text. */
const HEADER = /^\uFEFF?[ \t\r\n]*\{\{nyml[ \t]*\r?\n[\s\S]*?\r?\n\}\}/;
const splitHeader = (t: string): { head: string | null; body: string } => {
  const m = HEADER.exec(t);
  return m ? { head: m[0], body: t.slice(m[0].length) } : { head: null, body: t };
};
const lead = (t: string): string => /^[ \t\r\n]*/.exec(t)![0];

/**
 * The screen's text under the course's header, when `remote` is our last save (`unadopted`, written not as sent) with
 * only the page's header put back: the same body under a header (2026-12-11, `keepPageHeader` in the course
 * committer). Else null (the general merge decides). What was typed since stays: only the header is the course's.
 */
function headerKept(s: VersionState, remote: string, local: string): string | null {
  const u = s.unadopted;
  if (!u || u.kept) return null;
  const r = splitHeader(remote);
  if (r.head === null) return null;
  const sent = splitHeader(u.text);
  if (sent.body.trimStart() !== r.body.trimStart() || (sent.head === r.head && sent.body === r.body)) return null;
  if (local === u.text) return remote;
  const here = splitHeader(local).body;
  const rest = here.trimStart();
  return r.head + (rest ? lead(r.body) || "\n\n" : lead(r.body)) + rest;
}

/** How many earlier bases are remembered (a save is sent within moments of its text being kept). */
const APPLIED_KEPT = 16;

/** The screen is now edited from `version` (its text on screen or merged into it). */
export function noteApplied(s: VersionState, version: string | null): void {
  if (version === null) return;
  const a = (s.applied ??= []);
  if (a[a.length - 1] === version) return;
  a.push(version);
  if (a.length > APPLIED_KEPT) a.splice(0, a.length - APPLIED_KEPT);
}

/**
 * The version a save may say it was edited from (2026-12-10 re-check, F2b): the draft's own, when the screen was in
 * step with it; else (never expected: a base named without its text applied would make the course take the save as an
 * edit of a text this person never saw, and put it over that text whole) the version the screen is edited from now.
 */
export function honestBase(s: VersionState, claimed: string | null): string | null {
  if (claimed === null || claimed === s.base || (s.applied ?? []).includes(claimed)) return claimed;
  return s.base;
}

export type RemoteOutcome =
  /** The version the editor is already edited from. */
  | { kind: "same" }
  /** Our own save coming back: `base` moved, the screen stays. */
  | { kind: "echo" }
  /** A resumed text not yet in the course: left alone, the version rule combines them when it lands. */
  | { kind: "waiting" }
  /** The same place changed here and there: the screen stays, `base` stays (the next save keeps both). */
  | { kind: "conflict" }
  /** Someone else's version: show `text` (the screen with it merged in; may equal the screen already). */
  | { kind: "show"; text: string };

export function versionState(base: string | null, text: string): VersionState {
  return { base, baseText: text, lastSent: null, taken: 0, sending: null, applied: base === null ? [] : [base] };
}

/** A save is being sent: its text and version (sha256 of the text), as of the versions of others brought in so far. */
export function noteSending(s: VersionState, text: string, version: string): void {
  s.sending = { text, version, taken: s.taken };
}

/**
 * The text of a live update that is our latest save coming back (save speed, 2026-12-08): its version is that save's,
 * and no one else's version came in since it was sent. Then the text is the one we sent (a version names its text), so
 * the editor needn't read it from the course: it takes `{ text, version }` through `takeRemote` exactly as if read
 * (the echo rule, §22.7, decides as before). Anything else (another version, or ours after someone else's came in): null,
 * and the editor reads it.
 */
export function ownEchoText(s: VersionState, version: string): string | null {
  const x = s.sending;
  return x && x.version === version && x.taken === s.taken ? x.text : null;
}

/** A version that came in live: what the editor shows, and where its base moves (in `s`). */
export function takeRemote(s: VersionState, remote: { text: string; version: string }, local: string, resumingUnsynced = false): RemoteOutcome {
  if (remote.version === s.base) return { kind: "same" };
  if (s.lastSent !== null && remote.text === s.lastSent) {
    s.base = remote.version;
    s.baseText = remote.text;
    noteApplied(s, remote.version);
    return { kind: "echo" };
  }
  if (resumingUnsynced) return { kind: "waiting" };
  // Our last save, written with the page's header kept (sent without it, or with another page's uid: the course puts
  // the page's own back, `keepPageHeader`, 2026-12-11): the screen takes the course's header over what it holds now.
  const headed = headerKept(s, remote.text, local);
  if (headed !== null) {
    s.unadopted = null;
    s.base = remote.version;
    s.baseText = remote.text;
    noteApplied(s, remote.version);
    s.lastSent = null;
    s.taken += 1;
    return { kind: "show", text: headed };
  }
  // A version holding our last save as the course combined it: merged from the text we sent (our change is in both).
  const m = mergeRemote(mergeBase(s, remote.text), local, remote.text);
  if (!m.applied) return { kind: "conflict" };
  s.unadopted = null;
  s.base = remote.version;
  s.baseText = remote.text;
  noteApplied(s, remote.version);
  // From here on our earlier text coming back is someone else bringing it back, never our echo.
  s.lastSent = null;
  s.taken += 1;
  return { kind: "show", text: m.text };
}

/**
 * A save went through (the scheduler's onSynced): its text marks our echo only if no one else's version came in while
 * it was on its way (`takenAtSend` = `s.taken` when it was sent); else a later return of that text is someone's restore.
 */
export function noteSent(s: VersionState, text: string, takenAtSend: number | undefined): void {
  if (takenAtSend === s.taken) s.lastSent = text;
}

/**
 * The course holds this very text of our save (own-landing's onOwnVersion): the editor edits on from it, unless another
 * version came in while it was on its way (then that one is the base, and this one's live update follows). By count,
 * not only by version: a version brought in and then undone back to `sentFrom` is not "nothing came in".
 */
export function adoptOwn(s: VersionState, landed: { version: string }, text: string, sentFrom: string | null, takenAtSend: number | undefined): boolean {
  const moved = s.base !== sentFrom || s.taken !== takenAtSend;
  if (moved && s.base !== landed.version) return false;
  s.base = landed.version;
  s.baseText = text;
  s.lastSent = text;
  s.unadopted = null;
  noteApplied(s, landed.version);
  return true;
}
