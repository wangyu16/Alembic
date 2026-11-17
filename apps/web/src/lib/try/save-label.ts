/**
 * The demo editor's Save button says what it does (G9 re-check): try mode keeps nothing, and its save hook downloads
 * the visitor's own copy, but the editor names the button "Save now" whenever the host gives its own save words
 * ("Not kept"). The editors offer no label of their own, so the demo renames its button once it is drawn.
 */
export const TRY_SAVE_LABEL = "Download a copy";

type El = { textContent: string | null; title: string; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void; querySelector(s: string): El | null };
type Root = { querySelector(s: string): El | null; querySelectorAll?(s: string): ArrayLike<{ shadowRoot?: Root | null }> };

/** The editor's Save button under `root`, also inside the shadow root the editor draws itself in. */
function findSave(root: Root): El | null {
  const b = root.querySelector(".orz-editor__save");
  if (b) return b;
  for (const e of Array.from(root.querySelectorAll?.("*") ?? [])) {
    const inner = e.shadowRoot ? findSave(e.shadowRoot) : null;
    if (inner) return inner;
  }
  return null;
}

/** Rename the editor's Save button under `host` (keeps its shortcut in the tooltip); false when there is none yet. */
export function labelSaveButton(host: Root, label: string = TRY_SAVE_LABEL): boolean {
  const b = findSave(host);
  if (!b) return false;
  const span = b.querySelector(".orz-editor__label");
  if (span) span.textContent = label; else b.textContent = label;
  b.setAttribute("aria-label", label);
  const key = /\(([^)]+)\)\s*$/.exec(b.title ?? "")?.[1];
  b.title = key ? `${label} (${key})` : label;
  return true;
}
