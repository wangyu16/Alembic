/**
 * The course's own pages on the website (owner 2026-12-06): listed in the navigation after the course type's course
 * pages, in their order, by their titles, and linked on the generated front page; only those in the public copy.
 * Claim CP.14. Adversarial: a title carrying markup or a line break stays text; a page named in the list but not
 * published is never linked; a path outside pages/<slug>.md in the list is ignored.
 */
import { describe, expect, it } from "vitest";
import { courseIndexText, courseNav, siteInputFiles } from "./orz-site-builder";

const m = {
  title: "Chem", units: [{ slug: "gases", title: "Gases" }],
  pages: [
    { path: "pages/lab-safety.md", title: "Lab <b>safety</b> [x](javascript:y)" },
    { path: "pages/draft.md", title: "Not published" },
    { path: "pages/field-trips.md", title: "Field\ntrips" },
    { path: "private/instructor/key.md", title: "Answers" },
  ],
};
const paths = ["index.md", "study-guide/gases.md", "README.md", "pages/lab-safety.md", "pages/field-trips.md", "private/instructor/key.md"];

describe("[CP.14] the website lists the course's own pages", () => {
  it("navigation: after the type's pages, in their order, by title; never one not published or outside the place", () => {
    const nav = courseNav(m, paths)!;
    expect(nav.pages).toEqual(["study-guide/gases.md", "README.md", "pages/lab-safety.md", "pages/field-trips.md"]);
    expect(nav.labels["pages/field-trips.md"]).toBe("Field trips");
    expect(nav.pages).not.toContain("pages/draft.md");
    expect(nav.pages).not.toContain("private/instructor/key.md");
  });
  it("only own pages published: the bar still shows them", () => {
    expect(courseNav({ title: "C", units: [], pages: [{ path: "pages/a.md", title: "A" }] }, ["pages/a.md"])!.pages).toEqual(["pages/a.md"]);
  });
  it("the generated front page links them, titles as text, after the type's entries and before the last line", () => {
    const text = courseIndexText(m, paths);
    expect(text).toContain("[Lab &lt;b&gt;safety&lt;/b&gt; \\[x\\](javascript:y)](<pages/lab-safety.md>)");
    expect(text).toContain("[Field trips](<pages/field-trips.md>)");
    expect(text).not.toContain("Not published");
    expect(text).not.toContain("Answers");
    expect(text.indexOf("pages/lab-safety.md")).toBeLessThan(text.indexOf("pages/field-trips.md"));
    expect(text.indexOf("pages/field-trips.md")).toBeLessThan(text.indexOf("Made with Alembic"));
  });
  it("from the public copy as Publish writes it (the public manifest names only the published pages)", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const files = new Map<string, Uint8Array>([
      ["alembic.json", enc(JSON.stringify({ title: "Chem", units: [], pages: [{ path: "pages/lab-safety.md", title: "Lab safety" }] }))],
      ["pages/lab-safety.md", enc("# Lab safety\n")],
    ]);
    const out = siteInputFiles(files);
    expect(out.nav?.pages).toContain("pages/lab-safety.md");
    expect(new TextDecoder().decode(out.files.get("index.md"))).toContain("[Lab safety](<pages/lab-safety.md>)");
  });
});
