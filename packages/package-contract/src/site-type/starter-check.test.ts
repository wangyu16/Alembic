/** "Not started" is a mechanical comparison with the starter, never a judgement of content (G9 critic 4). */
import { describe, expect, it } from "vitest";
import { profileFor } from "../profile";
import { siteType, DEFAULT_SITE_TYPE } from "./index";
import { starterTemplateFor, stillStarter } from "./starter-check";

const t = siteType(DEFAULT_SITE_TYPE);
const parts = profileFor({ type: DEFAULT_SITE_TYPE }).unitParts;
const made = (id: string, title = "Atoms", uid = "u-123") => {
  const p = parts.find((x) => x.id === id)!;
  return { path: p.path("atoms"), text: p.starter(title, uid) };
};

describe("still the starter text", () => {
  it("every unit document with a starter, exactly as created, is not started", () => {
    for (const p of parts) {
      const { path, text } = made(p.id);
      const tpl = starterTemplateFor(t.definition, t.files, path);
      if (tpl === undefined) continue;
      expect(stillStarter(text, tpl), p.id).toBe(true);
    }
  });
  it("line endings, spaces at line ends and blank lines at the ends don't count; header settings don't either", () => {
    const { path, text } = made("slides");
    const tpl = starterTemplateFor(t.definition, t.files, path)!;
    expect(stillStarter(`${text.replace(/\n/g, "  \r\n")}\n\n`, tpl)).toBe(true);
    expect(stillStarter(text.replace("uid: u-123", "uid: u-123\ntheme: dark"), tpl)).toBe(true);
  });
  it("one character changed in the body, or a line added, and it is started", () => {
    const { path, text } = made("study-guide");
    const tpl = starterTemplateFor(t.definition, t.files, path)!;
    expect(stillStarter(text.replace("Start writing here.", "Start writing here!"), tpl)).toBe(false);
    expect(stillStarter(`${text}\nA covalent bond shares a pair of electrons.\n`, tpl)).toBe(false);
  });
  it("a page renamed since (its heading no longer matches its header) counts as started: never a guess", () => {
    const { path, text } = made("study-guide");
    const tpl = starterTemplateFor(t.definition, t.files, path)!;
    expect(stillStarter(text.replace("title: Atoms", "title: Atoms and ions"), tpl)).toBe(false);
  });
  it("no starter, no header, or a path the type doesn't place: never 'not started'", () => {
    expect(stillStarter("{{nyml\ntitle: x\n}}\n", undefined)).toBe(false);
    const { path } = made("study-guide");
    expect(stillStarter("# Atoms\n\nStart writing here.", starterTemplateFor(t.definition, t.files, path))).toBe(false);
    expect(starterTemplateFor(t.definition, t.files, "notes/atoms.md")).toBeUndefined();
    expect(starterTemplateFor(t.definition, t.files, "study-guide/Not A Slug.md")).toBeUndefined();
  });
});
