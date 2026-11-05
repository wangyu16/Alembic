import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { courseIndexText } from "./orz-site-builder";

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
