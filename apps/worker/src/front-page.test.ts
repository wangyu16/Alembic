import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { frontPageSiteConfig } from "@alembic/package-ops";
import { courseIndexText, courseNav, frontCoursePages, knowsFrontPagePages, siteConfig, siteFrontPage, withoutFrontPages } from "./orz-site-builder";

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
    const text = courseIndexText(m, paths, def);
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

describe("the front page template and the credit reach orz-site 0.4 (FP.3, owner 2026-11-28)", () => {
  const v4 = { format: 1, readerCopy: false, nav: null, credit: null, index: { mode: "auto", title: null, theme: null, lang: "en", template: null, blocks: null, data: null } };
  const v3 = { format: 1, readerCopy: false, nav: null, index: { mode: "auto", title: null, theme: null, lang: "en" } };
  const front = frontPageSiteConfig(base, { template: "classic", blocks: [{ id: "header" }, { id: "chapters", kinds: ["study-guide"] }] }, {
    manifest: m, paths, read: () => null, owner: { displayName: "Yu Wang" }, packageId: "p1", updated: "2026-11-28", siteUrl: "https://x.github.io/y/",
  });
  it("[FP.3] the credit on every course (also over the course's own settings); a template sets index.template/blocks/data with the index on", () => {
    const plain = siteConfig(null, "Chem", v4, { courseIndex: true, front: { credit: front.credit } });
    expect(plain.credit).toEqual({ text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" });
    expect((plain.index as { mode: string }).mode).toBe("off");
    expect(siteConfig({ format: 1, credit: null }, "Chem", v4, { front: { credit: front.credit } }).credit).toEqual(front.credit);
    const t = siteConfig(null, "Chem", v4, { front });
    expect(t.index).toMatchObject({ mode: "auto", title: "Chem", template: "classic", blocks: front.index!.blocks, data: front.index!.data });
    // An orz-site before 0.4 never gets the keys (an unknown key would stop the build).
    const old = siteConfig(null, "Chem", v3, { front });
    expect(old).not.toHaveProperty("credit");
    expect(old.index).not.toHaveProperty("template");
  });
  it("[FP.3] the simple list Alembic writes ends with the credit, as orz-site ends its own index", () => {
    expect(courseIndexText(m, paths).trimEnd().endsWith("---\n\n[Made with Alembic](https://alembic.orz.how)")).toBe(true);
  });
  it("[FP.3] the facts for a build come from the public tree, the run's recorded choice, About you and the publish date", () => {
    const enc = (t: string) => new TextEncoder().encode(t);
    const files = new Map([
      ["alembic.json", enc(JSON.stringify({ title: "Chem", license: "CC-BY-4.0", details: { description: "About." }, units: [{ slug: "gases", title: "Gases" }] }))],
      ["study-guide/gases.md", enc("# g")], ["README.md", enc("# About\n\nIntro words.\n")],
    ]);
    const c = siteFrontPage(files, { template: "compact", blocks: [{ id: "header" }, { id: "about" }] }, { owner: { displayName: null, githubName: "wangyu16" }, packageId: "p1", updated: "2026-11-27", siteUrl: "https://x.github.io/y/" });
    expect(c.credit.text).toBe("Made with Alembic");
    expect(c.index!.template).toBe("compact");
    expect(c.index!.data).toMatchObject({ title: "Chem", instructor: { name: "wangyu16" }, updated: "2026-11-27", about: { href: "README.md", opening: "Intro words." }, chapters: [{ title: "Gases", pages: ["study-guide/gases.md"] }] });
    // No choice recorded (a run before front pages): the credit only.
    expect(siteFrontPage(files, null, { owner: null, packageId: "p1", updated: null, siteUrl: "https://x.github.io/y/" })).toEqual({ credit: { text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" } });
  });
});

describe("[WT-4] the website build gives orz-site the website's theme (contract draft 17, owner 2026-12-05)", () => {
  const v4 = { format: 1, index: { mode: "auto", title: "Contents", theme: null, lang: "en", template: null, blocks: null, data: null }, credit: null };
  it("[WT-4a] index.theme is the website's theme, with a front page or the contents page; a course's own index.theme wins", () => {
    expect((siteConfig(null, "Chem", v4, { front: { credit: { text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" }, theme: "light-academic-1" } }).index as Record<string, unknown>).theme).toBe("light-academic-1");
    expect((siteConfig({ format: 1, index: { theme: "dark-elegant-1" } }, "Chem", v4, { front: { credit: { text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" }, theme: "light-academic-1" } }).index as Record<string, unknown>).theme).toBe("dark-elegant-1");
    expect((siteConfig(null, "Chem", v4, { front: { credit: { text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" } } }).index as Record<string, unknown>).theme).toBeNull();
  });
});

describe("public, not listed (contract draft 19: website:false documents are published but never listed)", () => {
  // A public copy holding completed planning pages: the unit ones and the course map.
  const p = ["index.md", "study-guide/gases.md", "concepts/gases.md", "assessment-support/gases.md", "practice/gases.md", "README.md", "concepts/course.md"];
  const planning = ["concepts/gases.md", "assessment-support/gases.md", "concepts/course.md"];
  it("the navigation and the front page never list them, even when the type lists every unit document by default", () => {
    const nav = courseNav(m, p)!;
    for (const x of planning) expect(nav.pages).not.toContain(x);
    const text = courseIndexText(m, p);
    for (const x of planning) expect(text).not.toContain(x);
    // A definition with no unitLinks (every unit document by default) and a front link to a planning page (bypassing
    // the schema's own refusal): still never listed.
    const def = { ...base, website: { ...base.website, unitLinks: undefined, front: [{ show: "title" }, { show: "units" }, { show: "link", doc: "course-map" }] } } as unknown as typeof base;
    const nav2 = courseNav(m, p, def)!;
    for (const x of planning) expect(nav2.pages).not.toContain(x);
    expect(nav2.pages).toContain("study-guide/gases.md");
    const text2 = courseIndexText(m, p, def);
    for (const x of planning) expect(text2).not.toContain(x);
  });
  it("the generated front page (siteInputFiles) keeps them as files (reachable by address) but lists none", async () => {
    const { siteInputFiles } = await import("./orz-site-builder");
    const enc = (t: string) => new TextEncoder().encode(t);
    const files = new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify({ title: "Chem", units: [{ slug: "gases", title: "Gases" }] }))], ...p.filter((x) => x !== "index.md").map((x) => [x, enc(`# ${x}`)] as [string, Uint8Array])]);
    const out = siteInputFiles(files);
    for (const x of planning) expect(out.files.has(x)).toBe(true);
    const index = new TextDecoder().decode(out.files.get("index.md")!);
    for (const x of planning) expect(index).not.toContain(x);
    for (const x of planning) expect(out.nav?.pages ?? []).not.toContain(x);
  });
});

describe("[FP.7] the front page lists the teacher's own course pages (orz-site 0.5 index.data.pages, owner 2026-12-06)", () => {
  const enc = (t: string) => new TextEncoder().encode(t);
  const manifest = {
    title: "Chem", units: [{ slug: "gases", title: "Gases" }],
    pages: [{ path: "pages/lab-safety.md", title: "Lab <b>safety</b>\u200b & more" }, { path: "pages/draft.md", title: "Not published" }, { path: "pages/field-trips.md" }, { path: "../x.md", title: "Outside" }],
  };
  const files = new Map([
    ["alembic.json", enc(JSON.stringify(manifest))], ["study-guide/gases.md", enc("# g")],
    ["pages/lab-safety.md", enc("# Lab")], ["pages/field-trips.md", enc("# Trips")],
  ]);
  const facts = { owner: null, packageId: "p1", updated: "2026-12-06", siteUrl: "https://x.github.io/y/" };

  it("[FP.7] published own pages only, in their order, titles as plain text (markup stays text for orz-site to escape), text paths as hrefs", () => {
    expect(frontCoursePages(manifest, files.keys())).toEqual([
      { title: "Lab <b>safety</b> & more", href: "pages/lab-safety.md" },
      { title: "Field trips", href: "pages/field-trips.md" },
    ]);
    const c = siteFrontPage(files, { template: "classic", blocks: [{ id: "header" }, { id: "chapters" }] }, facts);
    expect(c.index!.data.pages).toEqual(frontCoursePages(manifest, files.keys()));
  });

  it("[FP.7] none published, or no template: no pages key at all (the data is as before)", () => {
    const none = new Map([...files].filter(([p]) => !p.startsWith("pages/")));
    expect(siteFrontPage(none, { template: "cards", blocks: [{ id: "header" }] }, facts).index!.data).not.toHaveProperty("pages");
    expect(siteFrontPage(files, null, facts)).not.toHaveProperty("index");
  });

  it("[FP.7] only an orz-site that knows the key (0.5 and later) gets it; withoutFrontPages takes it out and nothing else", () => {
    for (const v of ["0.5.0", "0.5.3", "0.10.0", "1.0.0"]) expect(knowsFrontPagePages(v), v).toBe(true);
    for (const v of ["0.4.0", "0.4.9", "0.3.0", "", null, undefined, 5, "x"]) expect(knowsFrontPagePages(v), String(v)).toBe(false);
    const c = siteFrontPage(files, { template: "compact", blocks: [{ id: "header" }] }, facts);
    const stripped = withoutFrontPages(c)!;
    expect(stripped.index!.data).not.toHaveProperty("pages");
    expect({ ...stripped.index!.data, pages: c.index!.data.pages }).toEqual(c.index!.data);
    expect(stripped.credit).toEqual(c.credit);
    expect(withoutFrontPages(null)).toBeNull();
    const plain = { credit: c.credit };
    expect(withoutFrontPages(plain)).toBe(plain);
  });
});
