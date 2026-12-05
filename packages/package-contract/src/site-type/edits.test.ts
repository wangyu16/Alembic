/**
 * `editsFor` honours the unit folders' own `edits` (most specific wins: the document the path is, else the unit
 * folder it sits in, else `whole`), and changes nothing for the vendored definition but the folders that declare one.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from ".";
import { editsFor } from "./edits";
import type { SiteType } from "./schema";

const vendored = siteType(DEFAULT_SITE_TYPE).definition;
const variant = (patch: (d: SiteType) => void): SiteType => { const d = structuredClone(vendored) as SiteType; patch(d); return d; };

describe("editsFor and unit folders", () => {
  it("the vendored definition: documents follow their declared edits; files in a unit's folder follow the folder's declared edits", () => {
    // Documents (definition 1.0.0-dev.2: slides and the README combine by block).
    expect(editsFor(vendored, "concepts/gases.md")).toBe("keep-both");
    expect(editsFor(vendored, "study-guide/gases.md")).toBe("sections");
    expect(editsFor(vendored, "practice/gases.md")).toBe("sections");
    expect(editsFor(vendored, "slides/gases.slides.md")).toBe("blocks");
    expect(editsFor(vendored, "README.md")).toBe("blocks");
    // Unit folders that declare `sections` or `blocks`.
    expect(editsFor(vendored, "study-guide/chapters/gases/part-1.md")).toBe("sections");
    expect(editsFor(vendored, "practice/chapters/gases/extra/set-2.md")).toBe("sections");
    expect(editsFor(vendored, "slides/chapters/gases/intro.slides.md")).toBe("blocks");
    // A unit folder with no `edits`: the default.
    expect(editsFor(variant((x) => { delete x.unitFolders!.find((f) => f.path === "slides/chapters/{unit}/")!.edits; }), "slides/chapters/gases/intro.slides.md")).toBe("whole");
    // Not inside a unit's folder: the default.
    expect(editsFor(vendored, "study-guide/chapters/gases")).toBe("whole");
    expect(editsFor(vendored, "study-guide/chapters/gases/")).toBe("whole");
    expect(editsFor(vendored, "study-guide/chapters/Not_A_Slug/x.md")).toBe("whole");
    expect(editsFor(vendored, "notes/gases/x.md")).toBe("whole");
  });

  it("a folder's declared value is used (slides/chapters/<u>/ declaring keep-both)", () => {
    const d = variant((x) => { x.unitFolders!.find((f) => f.path === "slides/chapters/{unit}/")!.edits = "keep-both"; });
    expect(editsFor(d, "slides/chapters/gases/intro.slides.md")).toBe("keep-both");
    expect(editsFor(d, "slides/gases.slides.md")).toBe("blocks"); // the unit's document keeps its own
  });

  it("most specific wins: an explicit document beats its unit folder; the longest folder beats a shorter one", () => {
    const d = variant((x) => {
      x.documents.push({ ...x.documents.find((doc) => doc.path === "slides/{unit}.slides.md")!, id: "deck-intro", path: "slides/chapters/{unit}/intro.slides.md", edits: "keep-both" });
      x.unitFolders = [
        { path: "slides/chapters/{unit}/", group: "material", edits: "blocks" },
        { path: "slides/chapters/{unit}/", group: "material" }, // a duplicate with no value never overrides a longer match
        { path: "slides/{unit}/", group: "material", edits: "sections" },
      ];
    });
    expect(editsFor(d, "slides/chapters/gases/intro.slides.md")).toBe("keep-both");
    expect(editsFor(d, "slides/chapters/gases/other.slides.md")).toBe("blocks");
    expect(editsFor(d, "slides/gases/other.slides.md")).toBe("sections");
  });

  it("a definition with no unit folders: the default", () => {
    const d = variant((x) => { delete x.unitFolders; });
    expect(editsFor(d, "study-guide/chapters/gases/part-1.md")).toBe("whole");
  });
});
