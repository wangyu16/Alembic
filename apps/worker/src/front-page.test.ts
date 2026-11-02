import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { courseIndexText } from "./orz-site-builder";

const base = siteType(DEFAULT_SITE_TYPE).definition;
const m = { title: "Chem", description: "About.", chapters: [{ slug: "gases", title: "Gases" }] };
const paths = ["study-guide/gases.md", "practice/gases.md", "README.md", "concepts/course.md"];

describe("the website's front page comes from the site type definition (FD-10)", () => {
  it("unit links, their order and labels, the units heading and the end links follow the definition", () => {
    const text = courseIndexText(m, paths);
    expect(text).toContain("## Chapters");
    expect(text.indexOf("[Study guide]")).toBeLessThan(text.indexOf("[Practice questions]"));
    expect(text).toContain("[About this course](<README.md>)");
    expect(text).toContain("[Course map](<concepts/course.md>)");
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
