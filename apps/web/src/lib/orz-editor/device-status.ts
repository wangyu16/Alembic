/**
 * Offline, the editor's own bar and toast say "Kept on this device" (amber), never "Saved" (blind re-check F3: on a
 * phone the editor's green "Saved" and its "Saved." toast were the only messages for a change that is only on the
 * device). The orz editors (FC-19 1.x) have no way to set that text, so their status and toasts are adjusted in place:
 * the editor's own text node is changed (never replaced), so it keeps updating it; back online, its words return.
 * A stopgap until the editors take a status label from the host.
 */
export const KEPT_LABEL = "Kept on this device";
/** On a phone (narrow screens). */
export const KEPT_SHORT = "Kept on device";
export const KEPT_TOAST = "Kept on this device; it goes to the course when you're back online.";
const STYLE_ID = "alembic-kept-style";
const CSS = `.orz-editor__status[data-alembic-kept]{color:var(--orz-chrome-warning,#b45309)}
.orz-editor__status[data-alembic-kept]::before{background:var(--orz-chrome-warning,#d97706)!important}`;

/** The editor's shadow roots under `host` (it draws in its own). */
export function editorRoots(host: ParentNode): ParentNode[] {
  const out: ParentNode[] = [host];
  for (let k = 0; k < out.length; k++) for (const el of out[k]!.querySelectorAll("*")) if ((el as Element).shadowRoot) out.push((el as Element).shadowRoot!);
  return out;
}

function firstText(el: Node): Text | null {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) return n as Text;
    const t = firstText(n);
    if (t) return t;
  }
  return null;
}

/** What the editor's bar should say: offline "Kept on this device"; online its own words. */
export function statusWords(offline: boolean, dirty: boolean, narrow = false): string {
  return offline ? (narrow ? KEPT_SHORT : KEPT_LABEL) : dirty ? "Unsaved changes" : "Saved";
}

/** Apply (offline) or undo (online) the device wording in the editor under `host`. */
export function showKept(host: ParentNode, offline: boolean, dirty: () => boolean): void {
  for (const r of editorRoots(host)) {
    for (const st of Array.from(r.querySelectorAll(".orz-editor__status"))) {
      const marked = st.hasAttribute("data-alembic-kept");
      if (!offline && !marked) continue;
      const doc = st.ownerDocument;
      const root = st.getRootNode() as ShadowRoot | Document;
      if (offline && "getElementById" in root && !root.getElementById?.(STYLE_ID) && doc) {
        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = CSS;
        (root instanceof doc.defaultView!.ShadowRoot ? root : doc.head).append(style);
      }
      if (offline) st.setAttribute("data-alembic-kept", ""); else st.removeAttribute("data-alembic-kept");
      const want = statusWords(offline, dirty(), (doc?.defaultView?.innerWidth ?? 1024) < 640);
      const textEl = st.querySelector(".orz-editor__status-text") ?? st;
      const t = firstText(textEl);
      if (t && t.data !== want) t.data = want;
      if (st.getAttribute("title") !== want) st.setAttribute("title", want);
    }
    if (!offline) continue;
    for (const toast of Array.from(r.querySelectorAll('.orz-toast[data-tone="success"]'))) {
      const tx = toast.querySelector(".orz-toast__text");
      if (tx && tx.textContent === "Saved.") { tx.textContent = KEPT_TOAST; toast.setAttribute("data-tone", "warning"); }
    }
  }
}
