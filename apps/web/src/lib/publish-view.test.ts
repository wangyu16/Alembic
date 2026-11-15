import { describe, expect, it } from "vitest";
import { allLiveLine, chaptersOnWebsiteLine, discoverLine, siteView } from "./publish-view";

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
