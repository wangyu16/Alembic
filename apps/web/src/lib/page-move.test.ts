/**
 * Moving a page into or out of Private (course-map-v3 V6, step 2b): adversarial where the boundary is involved. A
 * must-have can't move into Private; moving out needs the owner or deputy; pictures go only when that page alone uses
 * them; links follow the move. CM2b.4–CM2b.8.
 */
import { describe, expect, it } from "vitest";
import { siteType, DEFAULT_SITE_TYPE } from "@alembic/package-contract";
import { relativeLinks } from "@alembic/package-ops";
import { cameOutOfPrivate, filesTo, freePath, intoPrivateRefusal, linkedFiles, onlyUsedHere, outOfPrivatePlaces, outOfPrivateRefusal, privatePlaceFor, relativeHref, retargetLinks, linkFollowers, rewriteLinksForMove } from "./page-move";

const def = siteType(DEFAULT_SITE_TYPE).definition;

describe("[CM2b.4] what may move", () => {
  it("the course type's own pages (course-wide and every chapter part) never move into Private, with a plain reason", () => {
    for (const p of ["concepts/course.md", "README.md", "study-guide/gases.md", "slides/gases.slides.md", "concepts/gases.md", "practice/gases.md"]) {
      const why = intoPrivateRefusal(def, p);
      expect(why, p).toMatch(/every course of this type has/);
      expect(why).not.toMatch(/repository|path|manifest/i);
    }
    expect(intoPrivateRefusal(def, "current/fall-2026/syllabus.md")).toBeNull();
    expect(intoPrivateRefusal(def, "study-guide/chapters/gases/extra-reading.md")).toBeNull();
    expect(intoPrivateRefusal(def, "private/instructor/key.md")).toMatch(/already in Private/);
    expect(intoPrivateRefusal(def, "assets/a.png")).toMatch(/Only pages/);
  });
  it("moving out of Private: the owner or deputy only, and only from Private", () => {
    expect(outOfPrivateRefusal("private/instructor/key.md", false)).toMatch(/owner or deputy/);
    expect(outOfPrivateRefusal("private/instructor/key.md", true)).toBeNull();
    expect(outOfPrivateRefusal("current/fall-2026/x.md", true)).toMatch(/isn't in Private/);
  });
});

describe("[CM2b.5] where it goes", () => {
  it("into Private: the type's place for private pages, its own name, made free", () => {
    expect(privatePlaceFor("private/instructor", "current/fall-2026/notes.md", new Set())).toBe("private/instructor/notes.md");
    expect(privatePlaceFor("private/instructor", "current/fall-2026/deck.slides.md", new Set(["private/instructor/deck.slides.md"]))).toBe("private/instructor/deck-2.slides.md");
    expect(freePath("a/", "x.png", new Set(["a/x.png", "a/x-2.png"]))).toBe("a/x-3.png");
  });
  it("out of Private: back where it was (known, free, writable, same kind), a course page, This semester when it is on; never a private place", () => {
    const base = { path: "private/instructor/notes.md", taken: new Set<string>(), mayWrite: () => true };
    expect(outOfPrivatePlaces({ ...base, origin: "current/fall-2026/notes.md", term: { slug: "fall-2026", title: "Fall 2026" } }).map((x) => [x.id, x.path]))
      .toEqual([["origin", "current/fall-2026/notes.md"], ["page", "pages/notes.md"]]);
    expect(outOfPrivatePlaces({ ...base, origin: "current/fall-2025/notes.md", term: { slug: "fall-2026", title: "Fall 2026" } }).map((x) => x.id)).toEqual(["origin", "page", "term"]);
    expect(outOfPrivatePlaces({ ...base, origin: "private/exams/x.md", term: null }).map((x) => x.id)).toEqual(["page"]);
    expect(outOfPrivatePlaces({ ...base, origin: "current/fall-2026/notes.md", taken: new Set(["current/fall-2026/notes.md"]), term: null }).map((x) => x.id)).toEqual(["page"]);
    expect(outOfPrivatePlaces({ ...base, origin: "current/fall-2026/notes.slides.md", term: null }).map((x) => x.id)).toEqual(["page"]);
    expect(outOfPrivatePlaces({ ...base, origin: "current/fall-2026/notes.md", term: null, mayWrite: () => false })).toEqual([]);
  });
  it("[CP.10] a course page is the default when where it came from isn't known; a free slug of its name; plain pages only", () => {
    const base = { taken: new Set<string>(["pages/notes.md"]), mayWrite: () => true, origin: null, term: null };
    expect(outOfPrivatePlaces({ ...base, path: "private/instructor/notes.md" })).toEqual([{ id: "page", label: "A course page (listed under Course)", path: "pages/notes-2.md" }]);
    expect(outOfPrivatePlaces({ ...base, path: "private/instructor/My Notes!.md" })[0]!.path).toBe("pages/my-notes.md");
    expect(outOfPrivatePlaces({ ...base, path: "private/instructor/deck.slides.md" })).toEqual([]);
    expect(outOfPrivatePlaces({ ...base, path: "private/instructor/print.paged.md" })).toEqual([]);
    // With a term on, the course page still comes first (the default), This semester after it.
    expect(outOfPrivatePlaces({ ...base, path: "private/instructor/x.md", term: { slug: "fall-2026", title: "Fall 2026" } }).map((x) => x.id)).toEqual(["page", "term"]);
  });
});

describe("[CM2b.6] pictures go only when that page alone uses them", () => {
  const files = new Set(["assets/notes/a.png", "assets/notes/b.png", "assets/shared/c.png", "study-guide/gases.md", "private/instructor/figures/x/p.png"]);
  const text = "![a](../../assets/notes/a.png)\n![b](<../../assets/notes/b.png>)\n<img src=\"../../assets/shared/c.png\">\n[g](../../study-guide/gases.md)\n![p](../../private/instructor/figures/x/p.png)\n";
  const pub = (p: string) => p.startsWith("assets/");
  it("only files (never pages), only in the place asked, by path", () => {
    expect(linkedFiles("current/fall-2026/notes.md", text, files, pub)).toEqual(["assets/notes/a.png", "assets/notes/b.png", "assets/shared/c.png"]);
  });
  it("a file another page links to stays; any page that couldn't be read keeps every file where it is", () => {
    const cands = ["assets/notes/a.png", "assets/notes/b.png", "assets/shared/c.png"];
    expect(onlyUsedHere(cands, new Map([["study-guide/gases.md", new Set(["assets/shared/c.png"])], ["README.md", new Set()]]))).toEqual({ only: ["assets/notes/a.png", "assets/notes/b.png"], shared: ["assets/shared/c.png"] });
    expect(onlyUsedHere(cands, new Map([["study-guide/gases.md", null]]))).toEqual({ only: [], shared: cands });
    expect(onlyUsedHere(cands, new Map())).toEqual({ only: cands, shared: [] });
  });
  it("their new places, free and distinct", () => {
    expect([...filesTo("private/instructor/figures/notes", ["assets/x/a.png", "assets/y/a.png"], new Set()).values()]).toEqual(["private/instructor/figures/notes/a.png", "private/instructor/figures/notes/a-2.png"]);
  });
});

describe("[CM2b.7] links follow the move", () => {
  it("relative addresses are rewritten for the new place; moved pictures point to theirs; the rest is untouched", () => {
    const from = "current/fall-2026/notes.md";
    const to = "private/instructor/notes.md";
    const text = [
      "# Notes", "", "![a](../../assets/notes/a.png =300x)", "![t](../../assets/notes/a.png \"A\")", "![c](<../../assets/shared/my c.png>)", "<img src='../../assets/shared/c%20d.png'>",
      "[guide](../../study-guide/gases.md#gases)", "[root](/study-guide/gases.md)", "[web](https://example.org/x.png)", "[here](#top)", "",
      "[ref]: ../../assets/notes/a.png", "",
    ].join("\n");
    const moved = new Map([["assets/notes/a.png", "private/instructor/figures/notes/a.png"]]);
    const out = rewriteLinksForMove(text, from, to, moved);
    // A size and a title as orz-markdown reads them (`=300x "A"` together is text to it, never a picture: round 3 left it).
    expect(out).toContain("![a](figures/notes/a.png =300x)");
    expect(out).toContain("![t](figures/notes/a.png \"A\")");
    expect(out).toContain("![c](<../../assets/shared/my c.png>)");
    expect(out).toContain("<img src='../../assets/shared/c%20d.png'>");
    expect(out).toContain("[guide](../../study-guide/gases.md#gases)");
    expect(out).toContain("[root](/study-guide/gases.md)");
    expect(out).toContain("[web](https://example.org/x.png)");
    expect(out).toContain("[here](#top)");
    expect(out).toContain("[ref]: figures/notes/a.png");
    // Every address resolves from the new place to the same file (or the moved file's new place).
    const before = relativeLinks(from, text).map((t) => moved.get(t) ?? t).sort();
    expect(relativeLinks(to, out).sort()).toEqual(before);
  });
  it("a page moving to a place of another depth keeps every link working", () => {
    const text = "![a](../assets/x/a.png)\n[b](other.md)\n";
    const out = rewriteLinksForMove(text, "study-guide/chapters/x.md".replace("/chapters", ""), "private/instructor/sub/x.md", new Map());
    expect(relativeLinks("private/instructor/sub/x.md", out).sort()).toEqual(relativeLinks("study-guide/x.md", text).sort());
    expect(relativeHref("", "a/b.png")).toBe("a/b.png");
    expect(relativeHref("a/b", "a/c/d.png")).toBe("../c/d.png");
  });
});

describe("[CP.16] links to a moved page follow it (owner 2026-12-06)", () => {
  it("only links to the moved page change; anchors and queries stay; other links stay exactly as written", () => {
    const moved = new Map([["pages/lab-safety.md", "private/instructor/lab-safety.md"]]);
    const text = [
      "See [safety](lab-safety.md#goggles) and [again](./lab-safety.md?v=2#top).",
      "Unrelated [x](./other.md) and [y](../README.md) and [web](https://e.org/lab-safety.md).",
      "<a href=\"lab-safety.md\">raw</a>",
      "", // a definition can't interrupt a paragraph: without the blank line it is text, and a move leaves it (round 3)
      "[ref]: lab-safety.md",
      "[anchor only](#lab-safety)",
    ].join("\n");
    const out = retargetLinks(text, "pages/notes.md", moved);
    expect(out).toContain("[safety](../private/instructor/lab-safety.md#goggles)");
    expect(out).toContain("[again](../private/instructor/lab-safety.md?v=2#top)");
    expect(out).toContain("[x](./other.md)"); // left exactly as written (not re-spelled)
    expect(out).toContain("[y](../README.md)");
    expect(out).toContain("https://e.org/lab-safety.md");
    expect(out).toContain('href="../private/instructor/lab-safety.md"');
    expect(out).toContain("[ref]: ../private/instructor/lab-safety.md");
    expect(out).toContain("[anchor only](#lab-safety)");
    expect(retargetLinks(text, "pages/notes.md", new Map())).toBe(text);
  });
  it("relative paths from pages at different depths (and from the root) all reach the new place", () => {
    const moved = new Map([["private/instructor/notes/field-trips.md", "pages/field-trips.md"]]);
    expect(retargetLinks("[a](field-trips.md)", "private/instructor/notes/plan.md", moved)).toBe("[a](../../../pages/field-trips.md)");
    expect(retargetLinks("[a](../instructor/notes/field-trips.md)", "private/exams/final.md", moved)).toBe("[a](../../pages/field-trips.md)");
    expect(retargetLinks("[a](private/instructor/notes/field-trips.md)", "README.md", moved)).toBe("[a](pages/field-trips.md)");
    expect(retargetLinks("[a](/private/instructor/notes/field-trips.md#x)", "study-guide/gases.md", moved)).toBe("[a](/pages/field-trips.md#x)");
    expect(retargetLinks("[a](../../private/instructor/notes/field-trips.md)", "current/fall-2026/syllabus.md", moved)).toBe("[a](../../pages/field-trips.md)");
    // Each result resolves to the new place.
    for (const [from, t] of [["private/instructor/notes/plan.md", "[a](field-trips.md)"], ["current/fall-2026/syllabus.md", "[a](../../private/instructor/notes/field-trips.md)"]] as const) {
      expect(relativeLinks(from, retargetLinks(t, from, moved))).toEqual(["pages/field-trips.md"]);
    }
  });
  it("into Private: a public page that links to it is never rewritten (it would link into Private), only named; private pages follow", () => {
    const links = new Map<string, Set<string> | null>([
      ["pages/notes.md", new Set(["pages/lab-safety.md"])],
      ["README.md", new Set(["pages/lab-safety.md", "assets/x.png"])],
      ["private/instructor/plan.md", new Set(["pages/lab-safety.md"])],
      ["study-guide/gases.md", new Set(["assets/y.png"])],
      ["private/exams/final.md", null],
    ]);
    const f = linkFollowers({ movedFrom: "pages/lab-safety.md", to: "private/instructor/lab-safety.md", links, mayWrite: () => true });
    expect(f.rewrite).toEqual(["private/instructor/plan.md"]);
    expect(f.publicLinkers).toEqual(["README.md", "pages/notes.md"]);
    expect(f.rewrite.some((p) => !p.startsWith("private/"))).toBe(false);
  });
  it("out of Private: every page that links to it follows, private pages too; pages the person can't change are named, not rewritten", () => {
    const links = new Map<string, Set<string> | null>([
      ["pages/notes.md", new Set(["private/instructor/x.md"])],
      ["private/instructor/plan.md", new Set(["private/instructor/x.md"])],
      ["README.md", new Set(["private/instructor/x.md"])],
      ["private/instructor/x.md", new Set(["private/instructor/x.md"])],
    ]);
    const f = linkFollowers({ movedFrom: "private/instructor/x.md", to: "pages/x.md", links, mayWrite: (p) => p !== "README.md" });
    expect(f.rewrite).toEqual(["pages/notes.md", "private/instructor/plan.md"]);
    expect(f.publicLinkers).toEqual([]);
    expect(f.notYours).toEqual(["README.md"]);
  });
});

describe("[CM2b.8] came out of Private (the Publish dialog's mark)", () => {
  it("a move out of Private marks the new place; a move on keeps the mark; back into Private drops it; a move between public places doesn't mark", () => {
    expect([...cameOutOfPrivate([{ from: "private/instructor/a.md", to: "current/fall-2026/a.md" }])]).toEqual(["current/fall-2026/a.md"]);
    expect([...cameOutOfPrivate([{ from: "private/instructor/a.md", to: "current/fall-2026/a.md" }, { from: "current/fall-2026/a.md", to: "current/fall-2026/b.md" }])]).toEqual(["current/fall-2026/b.md"]);
    expect([...cameOutOfPrivate([{ from: "private/instructor/a.md", to: "current/fall-2026/a.md" }, { from: "current/fall-2026/a.md", to: "private/instructor/a.md" }])]).toEqual([]);
    expect([...cameOutOfPrivate([{ from: "current/x/a.md", to: "current/y/a.md" }, { from: "private/instructor/figures/a/p.png", to: "private/instructor/figures/b/p.png" }])]).toEqual([]);
  });
});

describe("[R1.O-M1] out of Private into This semester never lands on a stored item (closed-loop round 1)", () => {
  it("a stored item whose page isn't there yet keeps its id; the place offered is free of it", () => {
    const base = { path: "private/instructor/notes.md", taken: new Set<string>(), mayWrite: () => true, origin: null };
    const term = { slug: "fall-2026", title: "Fall 2026", items: ["notes", "notes-2"] };
    const at = outOfPrivatePlaces({ ...base, term }).find((x) => x.id === "term")!;
    expect(at.path).toBe("current/fall-2026/notes-3.md");
    expect(at.label).toMatch(/switched off until you switch it on there/);
  });
  it("back where it was in This semester says it lands switched off", () => {
    const out = outOfPrivatePlaces({ path: "private/instructor/notes.md", taken: new Set<string>(), mayWrite: () => true, origin: "current/fall-2025/notes.md", term: null });
    expect(out[0]).toMatchObject({ id: "origin", path: "current/fall-2025/notes.md" });
    expect(out[0]!.label).toMatch(/switched off until you switch it on/);
    expect(outOfPrivatePlaces({ path: "private/instructor/notes.md", taken: new Set<string>(), mayWrite: () => true, origin: "pages/notes.md", term: null })[0]!.label).not.toMatch(/switched off/);
  });
});

describe("[R2.L5] back where it was inside an item's folder: it lands as a draft and its item stays as it is (closed-loop round 2)", () => {
  const base = { taken: new Set<string>(), mayWrite: () => true, term: null };
  it("the label says what happens; never that it is switched off", () => {
    const folder = outOfPrivatePlaces({ ...base, path: "private/instructor/midterm.md", origin: "current/fall-2025/past-exams/midterm.md" })[0]!;
    expect(folder).toMatchObject({ id: "origin", path: "current/fall-2025/past-exams/midterm.md" });
    expect(folder.label).toMatch(/as a draft in its item/);
    expect(folder.label).not.toMatch(/switched off/);
    const loose = outOfPrivatePlaces({ ...base, path: "private/instructor/Odd Name.md", origin: "current/fall-2025/Odd Name.md" })[0]!;
    expect(loose.label).toMatch(/not listed in This semester and not published/);
  });
});
