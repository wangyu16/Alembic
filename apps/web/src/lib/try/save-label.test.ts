/** G9 re-check: the try demo's Save button read "Save now" beside "Not kept"; it downloads a copy, and says so. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { labelSaveButton, TRY_SAVE_LABEL } from "./save-label";

/** The editor shell's Save button as it draws it (orz-markdown shell: a label span, aria-label, title with the shortcut). */
function shellButton() {
  const attrs = new Map<string, string>([["aria-label", "Save now"]]);
  const span = { textContent: "Save now" as string | null, title: "", getAttribute: () => null, setAttribute() {}, querySelector: () => null };
  const button = {
    textContent: "Save now" as string | null, title: "Save now (⌘S)",
    getAttribute: (n: string) => attrs.get(n) ?? null, setAttribute: (n: string, v: string) => { attrs.set(n, v); },
    querySelector: (s: string) => (s === ".orz-editor__label" ? span : null),
  };
  return { host: { querySelector: (s: string) => (s === ".orz-editor__save" ? button : null) }, button, span };
}

describe("the try demo's Save button", () => {
  it("reads Download a copy, for screen readers too, keeping its shortcut", () => {
    const { host, button, span } = shellButton();
    expect(labelSaveButton(host)).toBe(true);
    expect(span.textContent).toBe(TRY_SAVE_LABEL);
    expect(button.getAttribute("aria-label")).toBe("Download a copy");
    expect(button.title).toBe("Download a copy (⌘S)");
  });

  it("finds the button inside the shadow root the editor draws itself in", () => {
    const { host, span } = shellButton();
    const outer = { querySelector: () => null, querySelectorAll: () => [{ shadowRoot: null }, { shadowRoot: host }] };
    expect(labelSaveButton(outer)).toBe(true);
    expect(span.textContent).toBe("Download a copy");
  });

  it("the demo renames its editor's button after mounting it", () => {
    const src = readFileSync(join(__dirname, "../../app/try/try-app.tsx"), "utf8");
    expect(src).toMatch(/labelSaveButton\(host\.current\)/);
  });
});
