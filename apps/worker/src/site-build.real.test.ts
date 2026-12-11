/**
 * The website build on the real substrate: orz-site (0.4.0) with the installed
 * 1.x carriers (1.4.0), exactly as the worker's child runs it (no fakes).
 */
import { describe, expect, it } from "vitest";
import { extract as extractMd } from "orz-mdhtml";
import { extract as extractSlides, upgradeText } from "orz-slides";
import { VERSION as ORZ_SITE_VERSION } from "orz-site";
import { inProcessBuilder, knowsFrontPagePages, READER_NOTICE, siteFrontPage, siteInputFiles } from "./orz-site-builder";

const enc = (t: string) => new TextEncoder().encode(t);
const legacyDeck = "<!-- deck\ntitle: Chapter 5: Gases\nratio: 16:9\n-->\n\n<!-- slide template=title -->\n# Gases\n\n<!-- slide -->\n## Pressure\n- force per area\n";
const guide = "{{nyml\nkind: document\nformat: 1\ntitle: Gases\n}}\n\n# Gases\n\nSee the [slides](../slides/gases.slides.md).\n";

describe("website build, real orz-site", () => {
  it("[RC.1] a 0.x deck with only a header added is left out of the website (the rest builds, the link to it doesn't stop it); the same deck after orz-slides' upgrade builds", async () => {
    const site = await inProcessBuilder();
    const base = { "study-guide/gases.md": guide, "alembic.json": JSON.stringify({ title: "General Chemistry" }) };
    const headerOnly = `{{nyml\nkind: document\nformat: 1\ntitle: Gases\n}}\n\n${legacyDeck}`;
    const build = async (deck: string) => {
      const input = siteInputFiles(new Map(Object.entries({ ...base, "slides/gases.slides.md": deck }).map(([p, t]) => [p, enc(t)])));
      return site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/" });
    };
    const partial = await build(headerOnly);
    expect(partial.ok).toBe(true); // family SITE-TYPE-CONTRACT §8: one page never stops the website
    expect(partial.leftOut).toEqual(["slides/gases.slides.md"]);
    expect([...partial.files.keys()]).toContain("study-guide/gases.md.html");
    const built = await build(upgradeText(legacyDeck).text);
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    expect([...built.files.keys()]).toEqual(expect.arrayContaining(["index.html", "slides/gases.slides.html", "study-guide/gases.md.html"]));
    expect([...built.files.keys()]).not.toContain("alembic.json");
  }, 60_000);
});

describe("the course website's front page (RC.16)", () => {
  it("[RC.16] the website opens on the course: title, then chapters in the course's order with their parts by name, not folders in file-name order", async () => {
    const site = await inProcessBuilder();
    const doc = (t: string) => enc(`{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`);
    const manifest = { title: "General Chemistry", description: "A two-semester course.", chapters: [
      { slug: "introduction", title: "Introduction to Chemistry" }, { slug: "stoichiometry", title: "Stoichiometry" }, { slug: "gases", title: "Gases" },
    ] };
    const files = new Map<string, Uint8Array>([
      ["alembic.json", enc(JSON.stringify(manifest))],
      ["study-guide/gases.md", doc("Gases")], ["practice/gases.md", doc("Practice: Gases")],
      ["study-guide/introduction.md", doc("Introduction")], ["study-guide/stoichiometry.md", doc("Stoichiometry")],
      ["metadata/ATTRIBUTION.md", doc("Attribution")],
    ]);
    const input = siteInputFiles(files);
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex });
    expect(built.errors).toEqual([]);
    const index = new TextDecoder().decode(built.files.get("index.md.html")!);
    const order = ["Introduction to Chemistry", "Stoichiometry", "Gases"].map((t) => index.indexOf(t));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new TextDecoder().decode(built.files.get("index.html")!)).toMatch(/url=index\.md\.html/);
  }, 60_000);
});

describe("the course's own site settings (SITE-TYPE-CONTRACT §5, §8)", () => {
  const doc = (t: string) => enc(`{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`);
  it("[K1.24] settings that aren't valid JSON, or that orz-site refuses, are ignored and the site builds with Alembic's defaults", async () => {
    const site = await inProcessBuilder();
    for (const settings of ["{not json", JSON.stringify({ format: 1, notAKey: true })]) {
      const input = siteInputFiles(new Map([["alembic.json", enc(JSON.stringify({ title: "Chem" }))], ["orz-site.json", enc(settings)], ["study-guide/a.md", doc("A")]]));
      const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex });
      expect(built.ok, settings).toBe(true);
      expect(input.settingsIgnored === true || built.settingsIgnored === true, settings).toBe(true);
      expect([...built.files.keys()]).toContain("study-guide/a.md.html");
    }
  }, 60_000);
  it("[K1.24] a link to a page that isn't published is a note, never a stop, even if the course's settings say error", async () => {
    const site = await inProcessBuilder();
    const page = enc("{{nyml\nkind: document\nformat: 1\ntitle: A\n}}\n\n# A\n\nSee [B](b.md).\n");
    const input = siteInputFiles(new Map([["alembic.json", enc(JSON.stringify({ title: "Chem" }))], ["orz-site.json", enc(JSON.stringify({ format: 1, links: { missing: "error" } }))], ["study-guide/a.md", page]]));
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/" });
    expect(built.ok).toBe(true);
    expect(built.leftOut ?? []).toEqual([]);
  }, 60_000);
});


describe("the course-website add-on's front page (course-website-addon §3)", () => {
  it("[K1.30] the front page shows this semester's pages, then the chapters; a retired home page's text (course-map-v3 §5) never shows, even if one is in the public files", async () => {
    const site = await inProcessBuilder();
    const doc = (t: string, body = "") => enc(`{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n\n${body}`);
    const manifest = { title: "Chem", chapters: [{ slug: "gases", title: "Gases" }], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" };
    const files = new Map<string, Uint8Array>([
      ["alembic.json", enc(JSON.stringify(manifest))], ["home.md", doc("Chem", "Welcome to Chem, a friendly course.")],
      ["current/fall-2026/syllabus.md", doc("Syllabus")], ["study-guide/gases.md", doc("Gases")],
    ]);
    const input = siteInputFiles(files);
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex });
    expect(built.ok).toBe(true);
    const index = new TextDecoder().decode(built.files.get("index.md.html")!);
    const at = (s: string) => index.indexOf(s);
    expect(at("Welcome to Chem")).toBe(-1);
    expect(at("This semester")).toBeGreaterThan(0);
    expect(at("Gases")).toBeGreaterThan(at("This semester"));
  }, 60_000);
});

describe("the generated front page never carries markup from names (round 1 audit H1)", () => {
  it("[K1.30] a term title or a file name with HTML in it shows as text on the front page", async () => {
    const site = await inProcessBuilder();
    const doc = (t: string) => enc(`{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`);
    const manifest = { title: "Chem <b>x</b>", chapters: [{ slug: "gases", title: "Gases <img src=z onerror=alert(3)>" }], terms: [{ slug: "fall-2026", title: "Fall <img src=y onerror=alert(2)>" }], currentTerm: "fall-2026" };
    const files = new Map<string, Uint8Array>([
      ["alembic.json", enc(JSON.stringify(manifest))], ["study-guide/gases.md", doc("Gases")],
      ["current/fall-2026/<img src=x onerror=alert(1)>.md", doc("Odd")],
    ]);
    const input = siteInputFiles(files);
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex });
    const index = new TextDecoder().decode(input.files.get("index.md")!);
    expect(index).not.toMatch(/<img/);
    // The bare address's stub carries the course's title, escaped.
    const stub = new TextDecoder().decode(input.files.get("index.html")!);
    expect(stub).toContain("<title>Chem &#60;b&#62;x&#60;/b&#62;</title>");
    expect(stub).not.toContain("<b>");
    expect(built.ok).toBe(true);
  }, 60_000);
});

describe("a retired home page never reaches the front page (round 2 H-A; course-map-v3 §5)", () => {
  it("[K1.30] raw HTML hidden in a home page (an indented line, an empty heading before a fence) never becomes markup on the front page: the home page isn't read at all", async () => {
    for (const body of ["# Home\n    <img src=x onerror=alert(1)>\n", "#\n```\n<img src=x onerror=alert(1)>\n```\n", "    <img src=x onerror=alert(1)>\n"]) {
      const files = new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify({ title: "R&D 101_intro", chapters: [] }))], ["home.md", enc(`{{nyml\nkind: document\nformat: 1\ntitle: H\n}}\n${body}`)]]);
      const input = siteInputFiles(files);
      const index = new TextDecoder().decode(input.files.get("index.md")!);
      const { md } = await import("orz-markdown");
      expect(md.render(index), JSON.stringify(body)).not.toMatch(/<img[^>]*onerror/);
      expect(index).not.toContain("onerror");
      expect(index).toContain("title: R&D 101_intro"); // the browser tab shows the title as written (round 2 L1)
    }
  }, 60_000);
});

describe("published pages are reader copies (K1.55, family D-150)", () => {
  it("[K1.55] with orz-site 0.2 every built page carries the reader notice with the student words, also over the course's own setting", async () => {
    const site = await inProcessBuilder();
    const deck = upgradeText(legacyDeck).text;
    const raw = { "study-guide/gases.md": guide, "slides/gases.slides.md": deck, "alembic.json": JSON.stringify({ title: "General Chemistry" }), "orz-site.json": JSON.stringify({ format: 1, readerCopy: false }) };
    const input = siteInputFiles(new Map(Object.entries(raw).map(([p, t]) => [p, enc(t)])));
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/" });
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    const page = (p: string) => new TextDecoder().decode(built.files.get(p)!);
    expect(extractMd(page("study-guide/gases.md.html"))?.readerCopy).toEqual({ notice: READER_NOTICE });
    expect((extractSlides(page("slides/gases.slides.html")) as { readerCopy?: unknown } | null)?.readerCopy).toEqual({ notice: READER_NOTICE });
  }, 60_000);
});

describe("published pages carry the course's navigation bar (K1.56, orz-site 0.3 nav, FC-18 §8.2 siteNav)", () => {
  /** The page's own `#orz-shell` JSON, as the file's read view reads it. */
  const shellOf = (html: string): Record<string, unknown> | null => {
    const m = html.match(/<script[^>]*\bid="orz-shell"[^>]*>([\s\S]*?)<\/script>/);
    return m ? (JSON.parse(m[1]!) as Record<string, unknown>) : null;
  };
  const doc = (t: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`;
  const course = (settings?: unknown) => {
    const raw: Record<string, string> = {
      "alembic.json": JSON.stringify({ title: "General Chemistry", units: [{ slug: "gases", title: "Gases" }, { slug: "intro", title: "Intro" }] }),
      "study-guide/gases.md": doc("Gases"), "slides/gases.slides.md": upgradeText(legacyDeck).text,
      "practice/gases.md": doc("Practice: Gases"), "study-guide/intro.md": doc("Intro"),
      ...(settings === undefined ? {} : { "orz-site.json": JSON.stringify(settings) }),
    };
    return siteInputFiles(new Map(Object.entries(raw).map(([p, t]) => [p, enc(t)])));
  };
  const build = async (input: ReturnType<typeof siteInputFiles>) => {
    const site = await inProcessBuilder();
    const built = await site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex, ...(input.nav ? { nav: input.nav } : {}) });
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    expect(built.leftOut).toEqual([]);
    const pages = [...built.files.keys()].filter((p) => /\.(md|slides)\.html$/.test(p)).sort();
    expect(pages).toEqual(expect.arrayContaining(["practice/gases.md.html", "slides/gases.slides.html", "study-guide/gases.md.html", "study-guide/intro.md.html"]));
    const html = (p: string) => new TextDecoder().decode(built.files.get(p)!);
    return { pages, html, shell: (p: string) => shellOf(html(p)) };
  };

  it("[K1.56] with the real orz-site 0.3 and 1.4 carriers, every page of a course with Alembic's course nav carries siteNav in #orz-shell: title → home, Previous / Next in the course's order", async () => {
    const input = course();
    expect(input.nav?.pages).toEqual(["study-guide/gases.md", "slides/gases.slides.md", "practice/gases.md", "study-guide/intro.md"]);
    const { pages, html, shell } = await build(input);
    expect(pages).toContain("index.md.html");
    for (const p of pages) expect(shell(p)?.siteNav, p).toMatchObject({ title: "General Chemistry" });
    expect(shell("index.md.html")?.siteNav).toEqual({ title: "General Chemistry", home: "index.md.html" });
    expect(shell("study-guide/gases.md.html")?.siteNav).toEqual({ title: "General Chemistry", home: "../index.md.html", next: { href: "../slides/gases.slides.html", label: "Gases · Slides" } });
    expect(shell("slides/gases.slides.html")?.siteNav).toEqual({
      title: "General Chemistry", home: "../index.md.html",
      previous: { href: "../study-guide/gases.md.html", label: "Gases · Study guide" },
      next: { href: "../practice/gases.md.html", label: "Gases · Practice questions" },
    });
    expect(shell("study-guide/intro.md.html")?.siteNav).toEqual({ title: "General Chemistry", home: "../index.md.html", previous: { href: "../practice/gases.md.html", label: "Gases · Practice questions" } });
    // The carriers' own extract reads it back too (the 1.4 FC-18 §8.2 surface).
    expect((extractMd(html("practice/gases.md.html")) as { siteNav?: unknown } | null)?.siteNav).toEqual(shell("practice/gases.md.html")?.siteNav);
    expect((extractSlides(html("slides/gases.slides.html")) as { siteNav?: unknown } | null)?.siteNav).toEqual(shell("slides/gases.slides.html")?.siteNav);
  }, 60_000);

  it("[K1.56] a course whose own settings opt out with nav: null builds pages with no siteNav at all", async () => {
    const input = course({ format: 1, nav: null });
    expect(input.nav).toBeDefined(); // Alembic still computes it; the course's own null wins
    const { pages, shell } = await build(input);
    for (const p of pages) {
      const s = shell(p);
      expect(s, p).not.toBeNull();
      expect(s, p).not.toHaveProperty("siteNav");
    }
  }, 60_000);
});

describe("the front page from a template, and the credit on every website (FP.6, orz-site 0.4, owner 2026-11-28)", () => {
  const doc = (t: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`;
  const raw: Record<string, string> = {
    "alembic.json": JSON.stringify({ title: "General Chemistry", license: "CC-BY-4.0", details: { description: "An open course." }, units: [{ slug: "gases", title: "Gases" }, { slug: "intro", title: "Intro" }] }),
    "study-guide/gases.md": doc("Gases"), "slides/gases.slides.md": upgradeText(legacyDeck).text,
    "practice/gases.md": doc("Practice: Gases"), "study-guide/intro.md": doc("Intro"),
    "README.md": "{{nyml\nkind: document\nformat: 1\ntitle: About this course\n}}\n\n# About this course\n\nWhat this course is about.\n",
    "LICENSE": "CC BY 4.0\n",
  };
  const files = new Map(Object.entries(raw).map(([p, t]) => [p, enc(t)]));
  const facts = { owner: { displayName: "Yu Wang", title: "Professor", affiliation: "UL Lafayette" }, packageId: "abc123", updated: "2026-11-28", siteUrl: "https://x.github.io/y/" };
  const blocks = [{ id: "header" }, { id: "semester" }, { id: "chapters", kinds: ["study-guide", "slides"] }, { id: "description" }, { id: "about" }, { id: "instructor" }, { id: "licence" }, { id: "updated" }];
  const build = async (front: ReturnType<typeof siteFrontPage>) => {
    const input = siteInputFiles(files);
    const site = await inProcessBuilder();
    return site.build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex, ...(input.nav ? { nav: input.nav } : {}), front });
  };
  const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b!);

  it("[FP.6] a template: index.html is orz-site's plain front page (chapters, instructor, licence, adapt link, the credit), Alembic's own index stays out, every page's bar links home to it", async () => {
    const built = await build(siteFrontPage(files, { template: "cards", blocks }, facts));
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    expect(built.frontPage).toBe("template");
    const index = text(built.files.get("index.html"));
    expect(index).not.toMatch(/<script/i);
    expect(index).not.toMatch(/url=index\.md\.html/);
    for (const t of ["General Chemistry", "Gases", "Intro", "Yu Wang", "UL Lafayette", "An open course.", "Creative Commons Attribution 4.0", "https://alembic.orz.how/p/abc123", "2026"]) expect(index, t).toContain(t);
    expect(index).toContain('href="study-guide/gases.md.html"');
    expect(index).toContain('href="slides/gases.slides.html"');
    expect(index).toMatch(/<p class="credit"><a class="tap" href="https:\/\/alembic\.orz\.how">[\s\S]*<span>Made with Alembic<\/span><\/a><\/p>/);
    expect([...built.files.keys()]).not.toContain("index.md.html");
    expect([...built.files.keys()].some((p) => p.startsWith("orz-site-fonts/"))).toBe(true);
    const shell = text(built.files.get("study-guide/gases.md.html")).match(/<script[^>]*\bid="orz-shell"[^>]*>([\s\S]*?)<\/script>/)![1]!;
    expect((JSON.parse(shell) as { siteNav?: { home?: string } }).siteNav?.home).toBe("../index.html");
  }, 60_000);

  it("[FP.6] no template: Alembic's simple list as before, ending with the credit line", async () => {
    const built = await build(siteFrontPage(files, null, facts));
    expect(built.ok).toBe(true);
    expect(built.frontPage).toBeUndefined();
    expect(text(built.files.get("index.html"))).toMatch(/url=index\.md\.html/);
    const page = text(built.files.get("index.md.html"));
    expect(page).toContain("Made with Alembic");
    expect(page).toContain("https://alembic.orz.how");
  }, 60_000);

  it("[FP.6] a front page orz-site refuses never stops the website: the simple list is built instead, and said", async () => {
    const front = siteFrontPage(files, { template: "classic", blocks }, facts);
    const bad = { ...front, index: { ...front.index!, data: { ...front.index!.data, updated: "yesterday" } } };
    const built = await build(bad);
    expect(built.ok).toBe(true);
    expect(built.frontPage).toBe("fallback");
    expect(text(built.files.get("index.html"))).toMatch(/url=index\.md\.html/);
    expect(text(built.files.get("index.md.html"))).toContain("Made with Alembic");
  }, 60_000);
  // Owner 2026-12-06: the template lists the teacher's own course pages (orz-site 0.5 `index.data.pages`). With an
  // orz-site before 0.5 the builder never passes the key (it would drop the whole template), so the same course
  // builds the template without them; with 0.5 they are a "Course pages" group linking each page.
  it(`[FP.7] own course pages on a template front page (installed orz-site ${ORZ_SITE_VERSION}: ${knowsFrontPagePages(ORZ_SITE_VERSION) ? "listed" : "left out, the template kept"})`, async () => {
    const withPages = new Map(files);
    withPages.set("alembic.json", enc(JSON.stringify({ ...JSON.parse(raw["alembic.json"]!), pages: [{ path: "pages/lab-safety.md", title: "Lab <safety>" }, { path: "pages/draft.md", title: "Draft" }, { path: "pages/office-hours.md", title: "Office hours" }] })));
    withPages.set("pages/lab-safety.md", enc(doc("Lab safety")));
    withPages.set("pages/office-hours.md", enc(doc("Office hours")));
    const front = siteFrontPage(withPages, { template: "classic", blocks }, facts);
    expect(front.index!.data.pages).toEqual([{ title: "Lab <safety>", href: "pages/lab-safety.md" }, { title: "Office hours", href: "pages/office-hours.md" }]);
    const input = siteInputFiles(withPages);
    const built = await (await inProcessBuilder()).build(input.files, { ownConfig: input.ownConfig, title: input.title, baseUrl: "https://x.github.io/y/", courseIndex: !input.ownIndex, ...(input.nav ? { nav: input.nav } : {}), front });
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    expect(built.frontPage).toBe("template");
    expect(built.leftOut ?? []).toEqual([]);
    expect([...built.files.keys()]).toEqual(expect.arrayContaining(["pages/lab-safety.md.html", "pages/office-hours.md.html"]));
    const index = text(built.files.get("index.html"));
    expect(index).toContain("General Chemistry");
    if (knowsFrontPagePages(ORZ_SITE_VERSION)) {
      expect(index).toContain('id="pages-h">Course pages</h2>');
      expect(index).toContain('<li><a href="pages/lab-safety.md.html">Lab &lt;safety&gt;</a></li><li><a href="pages/office-hours.md.html">Office hours</a></li>');
      expect(index).not.toContain("<safety>");
      expect(index).not.toContain("Draft");
      // never a chapter's page kind
      expect(index).not.toMatch(/class="tl" href="pages\//);
    } else {
      expect(index).not.toContain("Course pages");
    }
  }, 60_000);
  it("[FP.7] course pages orz-site refuses are left out, never the template (nor the website)", async () => {
    const front = siteFrontPage(files, { template: "sidebar", blocks }, facts);
    const bad = { ...front, index: { ...front.index!, data: { ...front.index!.data, pages: [{ title: "\u0007", href: "javascript:alert(1)" }] } } };
    const built = await build(bad);
    expect(built.errors).toEqual([]);
    expect(built.ok).toBe(true);
    expect(built.frontPage).toBe("template");
    const index = text(built.files.get("index.html"));
    expect(index).not.toContain("Course pages");
    expect(index).not.toContain("javascript:");
  }, 60_000);
});
