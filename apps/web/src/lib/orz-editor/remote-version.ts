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
  return { base, baseText: text, lastSent: null, taken: 0, sending: null };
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
    return { kind: "echo" };
  }
  if (resumingUnsynced) return { kind: "waiting" };
  const m = mergeRemote(s.baseText, local, remote.text);
  if (!m.applied) return { kind: "conflict" };
  s.base = remote.version;
  s.baseText = remote.text;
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
  return true;
}
