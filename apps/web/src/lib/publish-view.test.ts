import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allLiveLine, chaptersOnWebsiteLine, discoverLine, keptLine, publishedSuffix, publishSummary, siteView } from "./publish-view";

describe("the website line on the Publish page", () => {
  it("[RC.3] a failed website build names each problem with its file (at most 20)", () => {
    const problems = Array.from({ length: 25 }, (_, k) => `slides/ch${k}.slides.md:7: deck-block: a <!-- deck … --> block`);
    const v = siteView({ status: "site-failed", results: { site: { error: "The website build found problems; the previous one stays up.", problems } } });
    expect(v).toMatchObject({ kind: "failed", error: "The website build found problems; the previous one stays up." });
    expect(v.kind === "failed" && v.problems).toEqual(problems.slice(0, 20));
  });
  it("shows only a GitHub Pages address as a link; building and none are told apart", () => {
    expect(siteView({ status: "site-built", results: { site: { url: "https://fishdream25.github.io/x/" } } })).toEqual({ kind: "live", url: "https://fishdream25.github.io/x/", note: null, leftOut: [], settingsIgnored: false });
    expect(siteView({ status: "site-built", results: { site: { url: "javascript:alert(1)" } } })).toEqual({ kind: "updated" });
    expect(siteView({ status: "committed", results: {} })).toEqual({ kind: "building" });
    expect(siteView(undefined)).toEqual({ kind: "none" });
  });
});

describe("the Publish page's counted lines", () => {
  it("says one page and many pages in proper English", () => {
    expect(allLiveLine(1, 0)).toBe("✓ 1 page on the website");
    expect(allLiveLine(3, 0)).toBe("✓ All 3 pages on the website");
    expect(allLiveLine(2, 1)).toBe("✓ All 2 pages on the website (1 planning page kept private)");
    expect(allLiveLine(0, 2)).toBe("✓ No pages for the website (2 planning pages kept private)");
    expect(chaptersOnWebsiteLine(1, 1)).toBe("1 of 1 chapter has pages on the website.");
    expect(chaptersOnWebsiteLine(2, 5)).toBe("2 of 5 chapters have pages on the website.");
  });
  it("says that an open licence lists the course on Discover and a closed one keeps it off", () => {
    expect(discoverLine(true)).toMatch(/also lists the course on Discover/);
    expect(discoverLine(false)).toMatch(/stays off Discover/);
  });
});

describe("G9 re-check: the Publish page's result and summary lines", () => {
  const page = () => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/publish/page.tsx"), "utf8");

  it("B4: a Publish that kept a draft at its published version says what stayed and why, not 'nothing had changed'", () => {
    expect(publishedSuffix(true, 1)).toBe(": the website stayed as it was");
    expect(keptLine(["Atoms: Study guide"])).toBe("1 page stayed as published: it's a draft (Atoms: Study guide). Mark it completed to put the newer version up.");
    expect(keptLine(["A", "B", "C", "D"])).toMatch(/^4 pages stayed as published: they're drafts \(A, B, C, and 1 more\)/);
    expect(publishedSuffix(true, 0)).toBe(" (nothing had changed)");
    expect(publishedSuffix(false, 2)).toBe("");
    expect(keptLine([])).toBeNull();
    expect(page()).toMatch(/publishedSuffix\(Boolean\(last\.outcome\.unchanged\), last\.outcome\.kept\?\.length \?\? 0\)/);
    expect(page()).not.toMatch(/\(nothing had changed\)/);
  });

  it("while a change is being saved, the line says Publish waits and why, with no counts that may be stale", () => {
    const t = publishSummary({ saving: 1, goingUp: 1, comingOff: 0, otherChanges: 0, chapterDrafts: 2, courseDrafts: [] });
    expect(t).toMatch(/^Publish waits until a change to this course is saved/);
    expect(t).not.toMatch(/will put up|goes up|draft/);
    expect(page()).toMatch(/publishSummary\(\{ saving,/);
  });

  it("drafts are counted as the overview counts them (pages in chapters), whole-course pages named apart", () => {
    const base = { saving: 0, goingUp: 0, comingOff: 0, otherChanges: 0 };
    expect(publishSummary({ ...base, chapterDrafts: 2, courseDrafts: ["About this course"] })).toBe("Everything completed is already on the website. Drafts: 2 pages in chapters, and About this course.");
    expect(publishSummary({ ...base, chapterDrafts: 2, courseDrafts: [] })).toBe("Everything completed is already on the website. 2 pages in chapters are drafts.");
    expect(publishSummary({ ...base, chapterDrafts: 0, courseDrafts: ["About this course"] })).toBe("Everything completed is already on the website. About this course is a draft.");
    expect(publishSummary({ ...base, goingUp: 1, otherChanges: 2, chapterDrafts: 1, courseDrafts: [] })).toBe("Publish will put up 1 page and update 2 other files. 1 page in chapters is a draft.");
  });
});
