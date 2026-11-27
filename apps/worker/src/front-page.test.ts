import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { courseIndexText, courseNav } from "./orz-site-builder";

const base = siteType(DEFAULT_SITE_TYPE).definition;
const m = { title: "Chem", details: { description: "About." }, units: [{ slug: "gases", title: "Gases" }] };
const paths = ["study-guide/gases.md", "practice/gases.md", "README.md", "concepts/course.md"];

describe("the website's front page comes from the site type definition (FD-10)", () => {
  it("unit links, their order and labels, the units heading and the end links follow the definition", () => {
    const text = courseIndexText(m, paths);
    expect(text).toContain("## Chapters");
    expect(text.indexOf("[Study guide]")).toBeLessThan(text.indexOf("[Practice questions]"));
    expect(text).toContain("[About this course](<README.md>)");
    // The course map is kept off the website (contract draft 13), so the front page doesn't link it.
    expect(text).not.toContain("concepts/course.md");
    expect(text).toContain("About.");
    // an older published manifest kept the detail at the top level
    expect(courseIndexText({ title: "Chem", description: "Older.", chapters: [] } as never, [])).toContain("Older.");
    // and named its units `chapters` (SITE-TYPE-CONTRACT §14)
    expect(courseIndexText({ title: "Chem", chapters: [{ slug: "gases", title: "Gases" }] } as never, paths)).toContain("**Gases**");
  });

  it("[CD.5] a description typed in paragraphs keeps them on the front page, each as text (no heading, list or markup)", () => {
    const text = courseIndexText({ ...m, details: { description: "An open course.\nOn two lines.\n\n# Not a heading\n\n1. Not a list <b>x</b>" } }, paths);
    expect(text).toContain("\nAn open course. On two lines.\n\n\\# Not a heading\n\n1\\. Not a list &lt;b&gt;x&lt;/b&gt;\n\n");
  });

  it("another definition gives another page: no folder or label is Alembic's own", () => {
    const def = {
      ...base,
      names: { ...base.names, units: "weeks" },
      website: { ...base.website, unitLinks: ["practice"], front: [{ show: "title" }, { show: "units" }] },
    } as typeof base;
    const text = courseIndexText(m, paths, null, def);
    expect(text).toContain("## Weeks");
    expect(text).toContain("[Practice questions]");
    expect(text).not.toContain("Study guide");
    expect(text).not.toContain("README.md");
    expect(text).not.toContain("About.");
  });
});

describe("the website's navigation bar comes from the site type definition too (K1.56, FD-10)", () => {
  it("[K1.56] title = the course's; home = the front page; pages = each unit's published documents in unitLinks order, unit by unit, then the site documents the front page links; labels {unit} · {document}; another definition gives another order; nothing published, no bar", () => {
    const course = { title: "Chem\u0007 101", units: [{ slug: "gases", title: "Gases" }, { slug: "intro", title: "Intro" }] };
    const p = ["index.md", "study-guide/gases.md", "practice/gases.md", "study-guide/intro.md", "README.md", "concepts/course.md"];
    const nav = courseNav(course, p)!;
    expect(nav.title).toBe("Chem 101");
    expect(nav.home).toBe("index.md");
    expect(nav.pages).toEqual(["study-guide/gases.md", "practice/gases.md", "study-guide/intro.md", "README.md"]);
    expect(nav.labels["study-guide/gases.md"]).toBe("Gases · Study guide");
    expect(nav.labels["practice/gases.md"]).toBe("Gases · Practice questions");
    expect(nav.labels["README.md"]).toBe("About this course");
    const def = { ...base, website: { ...base.website, unitLinks: ["practice"], front: [{ show: "title" }, { show: "units" }] } } as typeof base;
    expect(courseNav(course, p, def)!.pages).toEqual(["practice/gases.md"]);
    expect(courseNav(course, ["index.md"])).toBeNull();
    expect(courseNav({ units: [{ slug: "gases" }] }, ["study-guide/gases.md"])).toMatchObject({ title: "Course", home: null, labels: { "study-guide/gases.md": "gases · Study guide" } });
  });
});
