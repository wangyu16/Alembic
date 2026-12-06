/**
 * Every control answers at once (docs/specs/ui-response.md, owner 2026-12-05): no bare submitting <button> (UI-1,
 * UI-2: a submit is SubmitButton), and no type="button" whose click starts async work without a busy state (UI-1).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname);

/** Files of the older course model (v3 courses never reach them; they leave with it, A1). Nothing else, without the owner. */
const OLD_MODEL = new Set([
  "app/workspace/[packageId]/edit/studio-shell.tsx",
  "app/workspace/[packageId]/edit/current-collection-view.tsx",
  "app/workspace/[packageId]/edit/assets-collection-view.tsx",
  "app/workspace/[packageId]/edit/collection-editor-pane.tsx",
  "app/workspace/[packageId]/edit/document-actions-bar.tsx",
  "app/workspace/[packageId]/edit/replace-file-button.tsx",
  "app/workspace/[packageId]/chapter-nav.tsx",
  "app/workspace/[packageId]/plot-editor.tsx",
]);
/** The controls themselves (they are the rule's implementation). */
const IMPLEMENTATION = new Set(["app/workspace/submit-button.tsx", "components/busy-button.tsx"]);

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") tsxFiles(p, out); continue; }
    if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(p);
  }
  return out;
}

/** Each `<button …>` opening tag (JSX attributes may hold `>` inside braces: read to the matching close). */
function buttonTags(src: string): Array<{ tag: string; line: number }> {
  const out: Array<{ tag: string; line: number }> = [];
  const re = /<button\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0, i = m.index + 7, quote: string | null = null;
    for (; i < src.length; i++) {
      const c = src[i]!;
      if (quote) { if (c === quote && src[i - 1] !== "\\") quote = null; continue; }
      if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    out.push({ tag: src.slice(m.index, i + 1), line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

const files = tsxFiles(ROOT).map((p) => ({ rel: relative(ROOT, p).split("\\").join("/"), src: readFileSync(p, "utf8") }))
  .filter((f) => !OLD_MODEL.has(f.rel) && !IMPLEMENTATION.has(f.rel));

describe("[UI-1] [UI-2] every control answers at once (owner 2026-12-05)", () => {
  it("[UI-2] no bare <button> submits: a page action is type=\"button\", a submit is SubmitButton (or, in a form the page's own code sends, type=\"submit\" disabled while it is busy)", () => {
    const ok = (tag: string) => /\btype=(?:"button"|\{"button"\})/.test(tag) || (/\btype=(?:"submit"|\{"submit"\})/.test(tag) && /\bdisabled=\{/.test(tag));
    const bad = files.flatMap((f) => buttonTags(f.src).filter((b) => !ok(b.tag)).map((b) => `${f.rel}:${b.line}`));
    expect(bad).toEqual([]);
  });
  it("[UI-1] a type=\"button\" whose click starts async work shows that it is busy (disabled while it runs), or is a BusyButton", () => {
    const bad = files.flatMap((f) => buttonTags(f.src)
      .filter((b) => /\bonClick=\{[^]*?(?:\basync\b|\bawait\b|\bvoid\s)/.test(b.tag) && !/\bdisabled=/.test(b.tag))
      .map((b) => `${f.rel}:${b.line}`));
    expect(bad).toEqual([]);
  });
  it("the old model's list names only files that exist", () => {
    for (const rel of OLD_MODEL) expect(() => statSync(join(ROOT, rel))).not.toThrow();
  });
});
