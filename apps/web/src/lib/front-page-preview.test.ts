import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { defaultFrontPage } from "@alembic/package-ops/front-page";
import { renderFrontPagePreview } from "./front-page-preview";
import type { FrontPagePreviewFacts } from "./front-page-facts";

const def = siteType(DEFAULT_SITE_TYPE).definition;
const facts: FrontPagePreviewFacts = {
  def,
  manifest: { title: "General Chemistry", details: { description: "An open course." }, units: [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }], license: "CC-BY-4.0" },
  paths: ["study-guide/gases.md", "slides/gases.slides.md", "study-guide/atoms.md", "README.md", "LICENSE"],
  texts: { "README.md": "{{nyml\nkind: document\ntitle: About\n}}\n\n# About\n\nThis course covers the basics.\n" },
  pages: { "study-guide/gases.md": { title: "Gases", theme: "dark-elegant-1" } },
  owner: { displayName: "Yu Wang", githubName: "wangyu16", title: "Professor", affiliation: "UL Lafayette", bio: null },
  coursePages: [],
  packageId: "abc123", updated: "2026-11-28", siteUrl: null,
};

describe("[FP.4] the live preview is drawn by orz-site from the same config the website build uses", () => {
  it("a template gives orz-site's front page: the chapters, the instructor, the credit; links don't navigate", async () => {
    const site = await import("orz-site");
    const r = await renderFrontPagePreview(site as never, facts, { ...defaultFrontPage(def), template: "cards" });
    expect(r.kind).toBe("page");
    const html = (r as { html: string }).html;
    expect(html).toContain("Gases");
    expect(html).toContain("Atoms");
    expect(html).toContain("Yu Wang");
    expect(html).toContain("Made with Alembic");
    expect(html).toContain("https://alembic.orz.how");
    expect(html).toContain("pointer-events:none");
    // its fonts inline, no folder reference left
    expect(html).not.toMatch(/url\(orz-site-fonts\//);
  });

  it("the teacher's own course pages show in every template (orz-site 0.5), titles escaped", async () => {
    const site = await import("orz-site");
    const withPages = { ...facts, paths: [...facts.paths, "pages/lab-safety.md"], coursePages: [{ title: "Lab safety <rules>", href: "pages/lab-safety.md" }] };
    for (const template of ["classic", "cards", "sidebar", "compact"]) {
      const r = await renderFrontPagePreview(site as never, withPages, { ...defaultFrontPage(def), template });
      expect(r.kind, template).toBe("page");
      const html = (r as { html: string }).html;
      expect(html, template).toContain("Lab safety &lt;rules&gt;");
      expect(html, template).not.toContain("Lab safety <rules>");
    }
  });

  it("no template: the simple list (no orz-site page)", async () => {
    const site = await import("orz-site");
    expect((await renderFrontPagePreview(site as never, facts, defaultFrontPage(def))).kind).toBe("simple");
  });
});
