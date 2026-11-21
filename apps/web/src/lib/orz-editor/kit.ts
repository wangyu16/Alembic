/**
 * The 1.x orz editors (FC-19), loaded client-side on demand (K4 §3 step 3).
 * Each kind's package is a separate dynamic import, so a page pays only for
 * the editor it opens (slides with reveal.js is about 1 MB).
 */
import type { Editor, EditorHooks, EditorMode } from "orz-mdhtml-browser";

export type OrzKind = "md" | "slides" | "paged";

/** What Alembic uses from any of the three packages. */
export interface OrzKit {
  mountEditor(el: HTMLElement, options: {
    text: string;
    mode?: EditorMode;
    chrome?: "full" | "compact" | "none";
    readOnly?: boolean;
    nonce?: string;
    includes?: Record<string, string>;
    fileName?: string;
    hooks?: OrzHooks;
    /** FC-19 2.7.0: the {{nyml}} header shown as one folded "Document settings" line (default on). */
    foldHeader?: boolean;
  }): OrzEditor;
  assemble(text: string, options?: Record<string, unknown>): Promise<string>;
  extract(html: string): { text: string; kind?: string } | null;
  readDocument(text: string): { uid?: string | null; title?: string | null };
  /** FC-18 §9 header edit (null removes a key); never re-serializes the header. */
  editHeader(text: string, changes: Readonly<Record<string, string | null>>): string;
  version: string;
}

/** The save words' colour (FC-19 2.7.0): saved green, pending neutral, unsaved amber, error red. */
export type SaveTone = "saved" | "pending" | "unsaved" | "error";
export interface SaveStatus { text: string; tone?: SaveTone }

/** FC-19 hooks with the 2.7.0 `saveStatus` (the packages' typings still lag at 1.3.0, family D-143; present at run time from 1.2.0). */
export interface OrzHooks extends EditorHooks {
  /** The words of the editor's save status. With it, the editor's Save button reads "Save now". */
  saveStatus?(state: { dirty: boolean; saving: boolean }): SaveStatus | string | null | undefined;
}

/** A place to show: a range of the exact text, a heading's words or "#id", or { heading }. */
export type RevealTarget = { from: number; to?: number } | string | { heading: string };

/**
 * FC-19 2.4.0 and 2.7.0 additions, present at run time on all three (typings still lag at 1.3.0, family D-143);
 * optional for older kits. 2.9.0 `setWords` is declared by the packages themselves (`Editor`).
 */
export interface OrzEditor extends Editor {
  applyEdits?(edits: ReadonlyArray<{ from: number; to: number; insert: string }>, options?: { label?: string }): boolean;
  flash?(ranges: ReadonlyArray<{ from: number; to: number }>, options?: { ms?: number }): void;
  /** 2.7.0 (D-134): scroll the source to a place, put the caret there, move the preview along; null if not found. */
  reveal?(target: RevealTarget, options?: { select?: boolean }): { from: number; to: number } | null;
  /** 2.7.0 (D-131): ask `hooks.saveStatus` again (the host's own save state changed). */
  refreshSaveStatus?(): void;
}

export async function loadKit(kind: OrzKind): Promise<OrzKit> {
  switch (kind) {
    case "md": return (await import("orz-mdhtml-browser")) as unknown as OrzKit;
    case "slides": return (await import("orz-slides-browser")) as unknown as OrzKit;
    case "paged": return (await import("orz-paged-browser")) as unknown as OrzKit;
  }
}

/** The kind of a working-repo text file, from its name. */
export function kindOfPath(path: string): OrzKind | null {
  if (/\.slides\.md$/i.test(path)) return "slides";
  if (/\.paged\.md$/i.test(path)) return "paged";
  if (/\.md$/i.test(path)) return "md";
  return null;
}

/**
 * The smallest single replacement turning `from` into `to` (common prefix and
 * suffix kept), for bringing another person's synced change into the open
 * editor without resetting the cursor or the undo history.
 */
export function diffEdit(from: string, to: string): { from: number; to: number; insert: string } | null {
  if (from === to) return null;
  let a = 0;
  const max = Math.min(from.length, to.length);
  while (a < max && from.charCodeAt(a) === to.charCodeAt(a)) a++;
  let b = 0;
  while (b < max - a && from.charCodeAt(from.length - 1 - b) === to.charCodeAt(to.length - 1 - b)) b++;
  return { from: a, to: from.length - b, insert: to.slice(a, to.length - b) };
}
