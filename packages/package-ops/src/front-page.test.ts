/**
 * The website's front page (owner decisions 2026-11-28): Course options → Front page stores a template and blocks as
 * one course operation; the website build (and the live preview) turn them and the course's facts into orz-site 0.4's
 * config; every website carries the "Made with Alembic" credit. Claims FP.1–FP.3, FP.5.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, SITE_TYPES, type Role, type SiteType } from "@alembic/package-contract";
import {
  ALEMBIC_CREDIT, aboutOpening, canonical, chapterKinds, defaultFrontPage, frontPageChangedSincePublish, frontPageChoice, frontPageLine,
  frontPageSiteConfig, latestAnnouncement, parseFrontPage, plainLine, readCitation, type FrontPageFacts,
} from "./front-page";
import { applyCourseOp, parseCourseOp } from "./course-ops";
import { historyOf } from "./history";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";
import { parseHandIn } from "./agent-api";

const def = SITE_TYPES.get(DEFAULT_SITE_TYPE)!.definition;
const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-front", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-11-28T00:00:00Z", units: [], ...extra }, null, 2)}\n`;
const cards = () => ({ ...defaultFrontPage(def), template: "cards" as const });

describe("the choices come from orz-site and the course's type (FP.1)", () => {
  it("[FP.1] the chapter list's kinds are the type's website unit documents (unitLinks), with their folders and labels; default the first two", () => {
    const kinds = chapterKinds(def);
    expect(kinds.map((k) => [k.id, k.folder, k.label])).toEqual([["study-guide", "study-guide", "Study guide"], ["slides", "slides", "Slides"], ["practice", "practice", "Practice questions"]]);
    expect(defaultFrontPage(def).blocks.find((b) => b.id === "chapters")!.kinds).toEqual(["study-guide", "slides"]);
    // Another type: other kinds, nothing of Alembic's own.
    const own = { ...def, website: { ...def.website, unitLinks: ["practice"] } } as SiteType;
    expect(chapterKinds(own).map((k) => k.id)).toEqual(["practice"]);
    expect(chapterKinds(undefined)).toEqual([]);
  });
  it("[FP.1] the default is no template (the simple list) with the announcement off; a stored choice keeps unknown blocks in place, adds missing known ones switched off, the title first", () => {
    const d = defaultFrontPage(def);
    expect(d.template).toBeNull();
    expect(d.blocks.map((b) => [b.id, b.on])).toEqual([["header", true], ["semester", true], ["chapters", true], ["description", true], ["about", true], ["instructor", true], ["licence", true], ["updated", true], ["announcement", false]]);
    const c = frontPageChoice(def, { template: "sidebar", blocks: [{ id: "chapters", kinds: ["practice", "gone-kind"] }, { id: "later-block", on: true, extra: 1 }, { id: "header" }] });
    expect(c.template).toBe("sidebar");
    expect(c.blocks.map((b) => b.id)).toEqual(["header", "chapters", "later-block", "semester", "description", "about", "instructor", "licence", "updated", "announcement"]);
    expect(c.blocks.find((b) => b.id === "chapters")!.kinds).toEqual(["practice"]);
    expect(c.blocks.find((b) => b.id === "later-block")).toEqual({ id: "later-block", on: true, extra: 1 });
    expect(c.blocks.filter((b) => b.id === "semester" || b.id === "about").every((b) => b.on === false)).toBe(true);
  });
  it("[FP.1] a choice from a client is checked: a template orz-site has, distinct block ids, the title present, kinds well formed", () => {
    expect(parseFrontPage(cards())).toEqual(cards());
    expect(parseFrontPage({ ...cards(), template: "fancy" })).toBeNull();
    expect(parseFrontPage({ ...cards(), template: undefined })).toBeNull();
    expect(parseFrontPage({ template: null, blocks: [{ id: "header" }, { id: "header" }] })).toBeNull();
    expect(parseFrontPage({ template: null, blocks: [{ id: "chapters" }] })).toBeNull();
    expect(parseFrontPage({ template: null, blocks: [{ id: "header" }, { id: "chapters", kinds: [] }] })).toBeNull();
    expect(parseFrontPage({ template: null, blocks: [{ id: "header" }, { id: "Bad Id" }] })).toBeNull();
    expect(parseFrontPage({ template: null, blocks: [{ id: "header", on: "yes" }] })).toBeNull();
    // Other properties are dropped here (a stored block's own are kept when it applies).
    expect(parseFrontPage({ template: null, blocks: [{ id: "header", sneaky: "<b>" }] })).toEqual({ template: null, blocks: [{ id: "header", on: true }] });
  });
});

describe("the save is one course operation (FP.2)", () => {
  const unknown = { options: { editReturnsToDraft: true, laterOption: { a: [1] }, frontPage: { template: "classic", blocks: [{ id: "header" }, { id: "chapters", kinds: ["study-guide"], laterChapterOption: 3 }, { id: "later-block", on: false }], laterKey: "x" } } };
  it("[FP.2] only alembic.json is written; options.frontPage = { template, blocks }; every other option, an unknown block and a known block's unknown option are kept; History's line", () => {
    const op = parseCourseOp({ op: "setFrontPage", ...cards() }, def)!;
    expect(op).toEqual({ op: "setFrontPage", ...cards() });
    const r = applyCourseOp(manifest(unknown), new Set(["alembic.json"]), op, () => "doc-x");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    const m = JSON.parse((r.writes[0] as { content: string }).content);
    expect(m.options.editReturnsToDraft).toBe(true);
    expect(m.options.laterOption).toEqual({ a: [1] });
    expect(m.options.frontPage.template).toBe("cards");
    expect(m.options.frontPage.laterKey).toBe("x");
    expect(m.options.frontPage.blocks.find((b: { id: string }) => b.id === "later-block")).toEqual({ id: "later-block", on: false });
    expect(m.options.frontPage.blocks.find((b: { id: string }) => b.id === "chapters")).toEqual({ id: "chapters", on: true, kinds: ["study-guide", "slides"], laterChapterOption: 3 });
    expect(r.summary).toBe("Front page: Cards template; Chapters list study guides and slides");
  });
  it("[FP.2] History's words follow the choice; the same choice again is refused (no empty commit); a kind the type lacks is refused", () => {
    expect(frontPageLine(def, defaultFrontPage(def))).toBe("Front page: the simple list (no template)");
    const blocks = cards().blocks.map((b) => (b.id === "instructor" ? { ...b, on: false } : b.id === "announcement" ? { ...b, on: true } : b.id === "chapters" ? { ...b, kinds: ["practice"] } : b));
    expect(frontPageLine(def, { template: "compact", blocks })).toBe("Front page: Compact template; Chapters list practice questions; hidden: instructor; latest announcement shown");
    const once = applyCourseOp(manifest(), new Set(["alembic.json"]), { op: "setFrontPage", ...cards() }, () => "x");
    expect(once.ok).toBe(true);
    const again = applyCourseOp((once as { writes: Array<{ content: string }> }).writes[0]!.content, new Set(["alembic.json"]), { op: "setFrontPage", ...cards() }, () => "x");
    expect(again).toEqual({ ok: false, reason: "the front page is already set like that" });
    const bad = { ...cards(), blocks: cards().blocks.map((b) => (b.id === "chapters" ? { ...b, kinds: ["concept-map"] } : b)) };
    expect(applyCourseOp(manifest(), new Set(["alembic.json"]), { op: "setFrontPage", ...bad }, () => "x")).toEqual({ ok: false, reason: "this course type has no such kind of page for the chapter list" });
  });
  it("[FP.2] the assistant can't set it (Course options only)", () => {
    expect(parseHandIn({ changesetId: "front-test-1", courseOps: [{ op: "setFrontPage", ...cards() }] }, "owner"))
      .toEqual({ ok: false, reason: "courseOps[0]: the website's front page is chosen in Course options" });
  });
});

/* In the committer: one commit, History's line, only the owner or deputy. */
class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
  messages: string[] = [];
  headSha = "c0";
  chains: string[][] = [];
  private n = 0;
  constructor(files: Record<string, string>) { this.commits.set("c0", new Map(Object.entries(files))); }
  async head() { return this.headSha; }
  async readFile(ref: string, path: string) { return this.commits.get(ref)!.get(path) ?? null; }
  async listPaths(ref: string) { return [...this.commits.get(ref)!.keys()]; }
  async recentCommits() { return []; }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    const files = new Map(this.commits.get(input.expectedHead)!);
    const paths: string[] = [];
    for (const s of input.steps) {
      this.messages.push(s.message);
      for (const f of s.files) { paths.push(f.path); if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } }
    }
    const sha = `c${++this.n}`;
    await input.beforeMove?.([sha]);
    if (this.headSha !== input.expectedHead) throw new HeadMoved();
    this.commits.set(sha, files);
    this.headSha = sha;
    this.chains.push(paths);
    return { commitShas: [sha], head: sha };
  }
  file(p: string) { return this.commits.get(this.headSha)!.get(p) ?? null; }
}
class Queue implements QueueStore {
  rows: Array<QueueRow & { status: string; result?: unknown }> = [];
  async changesetBlocked() { return null; }
  async acquire() { return "1"; }
  async next(p: string) {
    const r = this.rows.find((x) => x.packageId === p && x.status === "queued");
    if (!r) return undefined;
    r.status = "processing";
    r.attempts++;
    return { ...r };
  }
  async finish(i: { id: string; status: RowStatus; result?: unknown }) { const r = this.rows.find((x) => x.id === i.id)!; r.status = i.status; r.result = i.result; }
  async roleOf(_p: string, u: string): Promise<Role> { return u === "owner" ? "owner" : u === "deputy" ? "deputy" : u === "co" ? "co-author" : "none"; }
  async baseText() { return undefined; }
  add(id: string, actor: string, op: unknown) { this.rows.push({ id, packageId: "pkg-front", kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op }, attempts: 0, status: "queued" }); }
}

describe("in the committer (FP.2)", () => {
  it("[FP.2] the owner's or deputy's save: one commit of alembic.json alone, History reads its line; a co-author's is refused", async () => {
    for (const who of ["owner", "deputy"]) {
      const repo = new Repo({ "alembic.json": manifest({ options: { laterOption: true } }), "study-guide/gases.md": "# Gases\n" });
      const q = new Queue();
      q.add("f1", who, { op: "setFrontPage", ...cards() });
      await drainCourse("pkg-front", "w", q, repo);
      expect(q.rows[0]!.status).toBe("done");
      expect(repo.chains).toEqual([["alembic.json"]]);
      const m = JSON.parse(repo.file("alembic.json")!);
      expect(m.options.laterOption).toBe(true);
      expect(m.options.frontPage.template).toBe("cards");
      const [entry] = historyOf([{ sha: "c1", message: repo.messages[0]!, date: "2026-11-28T00:00:00Z" }], new Set(["c1"]), () => "Yu Wang");
      expect(entry!.summary).toBe("Front page: Cards template; Chapters list study guides and slides");
    }
    const repo = new Repo({ "alembic.json": manifest() });
    const q = new Queue();
    q.add("f1", "co", { op: "setFrontPage", ...cards() });
    await drainCourse("pkg-front", "w", q, repo);
    expect(q.rows[0]!.status).toBe("refused");
    expect((q.rows[0]!.result as { reason: string }).reason).toBe("only the owner or deputy changes the website's front page");
    expect(repo.chains).toEqual([]);
  });
});

/* The facts → orz-site's config. */
const enc = (s: string) => s;
const facts = (o: Partial<FrontPageFacts> = {}, texts: Record<string, string> = {}): FrontPageFacts => ({
  manifest: { title: "General Chemistry", details: { description: "An open course.\n\nFor everyone.", level: "Introductory" }, units: [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }, { slug: "empty", title: "Empty" }], license: "CC-BY-4.0" },
  paths: ["study-guide/gases.md", "slides/gases.slides.md", "practice/gases.md", "study-guide/atoms.md", "README.md", "LICENSE", "CITATION.cff"],
  read: (p) => (p in texts ? enc(texts[p]!) : null),
  owner: { displayName: "Yu Wang", githubName: "wangyu16", title: "Professor", affiliation: "UL Lafayette", bio: "Teaches chemistry.\n\nWrites open books." },
  packageId: "abc123", updated: "2026-11-28", siteUrl: "https://wangyu16.github.io/chem/",
  ...o,
});
const README = "{{nyml\nkind: document\ntitle: About this course\n}}\n\n# About this course{{attrs[#blk-abc12345]}}\n\nThis course covers **atoms** and [gases](study-guide/gases.md).\n\nMore.\n";
const CFF = 'cff-version: 1.2.0\nmessage: "cite"\ntitle: "General Chemistry"\nauthors:\n  - name: "Yu Wang"\n  - given-names: Ada\n    family-names: Lovelace\nlicense: CC-BY-4.0\nurl: "https://wangyu16.github.io/chem/"\n';

describe("the website build's front page config (FP.3)", () => {
  it("[FP.3] the credit on every course, template or not; no template: the credit only", () => {
    expect(frontPageSiteConfig(def, undefined, facts())).toEqual({ credit: ALEMBIC_CREDIT });
    expect(frontPageSiteConfig(def, defaultFrontPage(def), facts())).toEqual({ credit: ALEMBIC_CREDIT });
    expect(frontPageSiteConfig(undefined, cards(), facts()).credit).toEqual({ text: "Made with Alembic", href: "https://alembic.orz.how", logo: "orz" });
    expect(frontPageSiteConfig(def, cards(), facts()).credit).toEqual(ALEMBIC_CREDIT);
  });
  it("[FP.3] a template: blocks in orz-site's shape (kinds as folders, labels from the type); data from the course, its published files and About you", () => {
    const c = frontPageSiteConfig(def, cards(), facts({}, { "README.md": README, "CITATION.cff": CFF }));
    expect(c.index!.template).toBe("cards");
    expect(c.index!.blocks.find((b) => b.id === "chapters")).toEqual({ id: "chapters", on: true, kinds: ["study-guide", "slides"], labels: { "study-guide": "Study guide", slides: "Slides", practice: "Practice questions" } });
    const d = c.index!.data;
    expect(d.title).toBe("General Chemistry");
    expect(d.level).toBe("Introductory");
    expect(d.description).toBe("An open course.\n\nFor everyone.");
    expect(d.about).toEqual({ href: "README.md", opening: "This course covers atoms and gases." });
    expect(d.instructor).toEqual({ name: "Yu Wang", title: "Professor", affiliation: "UL Lafayette", bio: "Teaches chemistry.\n\nWrites open books." });
    expect(d.licence).toEqual({ id: "CC-BY-4.0", label: "Creative Commons Attribution 4.0", href: "LICENSE" });
    expect(d.citation).toBe("Yu Wang and Ada Lovelace (2026). General Chemistry. https://wangyu16.github.io/chem/");
    expect(d.adapt).toEqual({ href: "https://alembic.orz.how/p/abc123" });
    expect(d.updated).toBe("2026-11-28");
    // Units in order with their published pages, in the type's order; a unit with none is left out.
    expect(d.chapters).toEqual([{ title: "Gases", pages: ["study-guide/gases.md", "slides/gases.slides.md", "practice/gases.md"] }, { title: "Atoms", pages: ["study-guide/atoms.md"] }]);
    // No subtitle or term detail in this type: none sent (FD-10).
    expect(d.subtitle).toBeUndefined();
    expect(d.term).toBeUndefined();
  });
  it("[FP.3] fallbacks: no About you → the GitHub name; an About page not published → no about; no citation file → one built from the facts; a closed licence → no adapt link", () => {
    const d = frontPageSiteConfig(def, cards(), facts({ owner: { displayName: null, githubName: "wangyu16" }, paths: ["study-guide/gases.md"], manifest: { title: "Chem", units: [{ slug: "gases", title: "Gases" }], license: "ALL-RIGHTS-RESERVED" } })).index!.data;
    expect(d.instructor).toEqual({ name: "wangyu16" });
    expect(d.about).toBeUndefined();
    expect(d.citation).toBe("wangyu16 (2026). Chem. https://wangyu16.github.io/chem/");
    expect(d.adapt).toBeUndefined();
    expect(d.licence).toEqual({ id: "ALL-RIGHTS-RESERVED", label: "All rights reserved" });
    expect(d.description).toBeUndefined();
    const none = frontPageSiteConfig(def, cards(), facts({ owner: null })).index!.data;
    expect(none.instructor).toBeUndefined();
  });
  it("[FP.3] the description wins over About's opening (orz-site shows one): both are passed; the about block off reads no opening", () => {
    const d = frontPageSiteConfig(def, cards(), facts({}, { "README.md": README })).index!.data;
    expect(d.description).toBeTruthy();
    expect((d.about as { opening?: string }).opening).toBeTruthy();
    const off = { ...cards(), blocks: cards().blocks.map((b) => (b.id === "about" ? { ...b, on: false } : b)) };
    expect(frontPageSiteConfig(def, off, facts({}, { "README.md": README })).index!.data.about).toEqual({ href: "README.md" });
  });
  it("[FP.3] subtitle and term only when the course has them (a type that declares them); else the current term's title; This semester from the add-on's published pages; the announcement only when its block is on", () => {
    const own = { ...def, details: [...(def.details ?? []), { id: "subtitle", label: "Course number", type: "line", max: 120 }, { id: "term", label: "Term", type: "line", max: 120 }] } as SiteType;
    const m = { title: "Chem", details: { subtitle: "CHEM 101", term: "Spring 2027" }, units: [], license: "CC-BY-4.0", terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" };
    const paths = ["home.md", "current/fall-2026/syllabus.md", "current/fall-2026/announcements.md", "current/fall-2026/office-hours.md", "current/old/x.md"];
    const ann = "{{nyml\ntitle: Announcements\n}}\n\nNewest first.\n\n## Exam 1 moved\n\nIt is now on **Friday**.\n\n## Welcome\n\nHi.\n";
    const withAnn = { ...cards(), blocks: cards().blocks.map((b) => (b.id === "announcement" ? { ...b, on: true } : b)) };
    const d = frontPageSiteConfig(own, withAnn, facts({ manifest: m, paths }, { "current/fall-2026/announcements.md": ann })).index!.data;
    expect(d.subtitle).toBe("CHEM 101");
    expect(d.term).toBe("Spring 2027");
    // A retired home page (course-map-v3 §5), even if a public copy still had one, is never linked.
    expect(d.semester).toEqual([{ label: "Announcements", href: "current/fall-2026/announcements.md" }, { label: "Office hours", href: "current/fall-2026/office-hours.md" }, { label: "Syllabus", href: "current/fall-2026/syllabus.md" }]);
    expect(d.announcement).toEqual({ text: "Exam 1 moved: It is now on Friday.", href: "current/fall-2026/announcements.md" });
    const noTerm = frontPageSiteConfig(def, cards(), facts({ manifest: { ...m, details: {} }, paths }, {})).index!.data;
    expect(noTerm.term).toBe("Fall 2026");
    expect(noTerm.announcement).toBeUndefined();
  });
  it("[FP.3] every text fits orz-site's rules (no control or format character, bounded); hrefs percent-encoded", () => {
    const d = frontPageSiteConfig(def, cards(), facts({
      manifest: { title: "Chem\u0007 ‮101", details: { description: "x".repeat(5000) }, units: [{ slug: "gases", title: "G".repeat(300) }], license: "CC-BY-4.0" },
      owner: { displayName: "​", githubName: "gh" },
    })).index!.data;
    expect(d.title).toBe("Chem 101");
    expect((d.description as string).length).toBe(3000);
    expect((d.chapters as Array<{ title: string }>)[0]!.title.length).toBe(200);
    expect((d.instructor as { name: string }).name).toBe("gh");
    expect(plainLine("\u0000​", 10)).toBeUndefined();
    expect(frontPageSiteConfig(def, cards(), facts({ paths: ["study-guide/gases.md", "current/t/my page.md"], manifest: { title: "C", units: [], license: "CC-BY-4.0", currentTerm: "t" } })).index!.data.semester).toEqual([{ label: "My page", href: "current/t/my%20page.md" }]);
  });
  it("[FP.3] the About page's opening is its first paragraph of prose; a citation file's fields; the newest announcement", () => {
    expect(aboutOpening(README)).toBe("This course covers atoms and gases.");
    expect(aboutOpening("# Title\n\n- a list\n\n```\ncode\n\nmore\n```\n\n| a | b |\n\nReal words here.")).toBe("Real words here.");
    expect(aboutOpening("{{nyml\ntitle: x\n}}\n\n# Only a title\n")).toBeUndefined();
    expect(readCitation(CFF)).toEqual({ title: "General Chemistry", authors: ["Yu Wang", "Ada Lovelace"], url: "https://wangyu16.github.io/chem/" });
    expect(readCitation('title: "{{title}}"\nauthors:\n  - name: "{{authors}}"\n')).toEqual({ authors: [] });
    expect(latestAnnouncement("Newest first.\n\n## Lab closed\n")).toBe("Lab closed");
    expect(latestAnnouncement("No entries.")).toBeUndefined();
    // The announcements form's shape: the date line is not the words (term-forms.ts).
    expect(latestAnnouncement("## Exam moved\n\n*2026-12-05*\n\nIt is on Friday.\n\n## Older\n\n*2026-11-01*\n")).toBe("Exam moved: It is on Friday.");
    expect(latestAnnouncement("## Exam moved\n\n*2026-12-05*\n")).toBe("Exam moved");
  });
});

describe("Publish offers an update when only the front page changed (FP.5)", () => {
  it("[FP.5] compared with what the last run recorded; key order doesn't matter; a run before front pages counts as none", () => {
    const fp = { template: "cards", blocks: [{ id: "header", on: true }] };
    expect(frontPageChangedSincePublish(fp, { kept: [], frontPage: { blocks: [{ on: true, id: "header" }], template: "cards" } })).toBe(false);
    expect(frontPageChangedSincePublish(fp, { kept: [], frontPage: { ...fp, template: "classic" } })).toBe(true);
    expect(frontPageChangedSincePublish(fp, { kept: [] })).toBe(true);
    expect(frontPageChangedSincePublish(undefined, { kept: [] })).toBe(false);
    expect(frontPageChangedSincePublish(undefined, { frontPage: fp })).toBe(true);
    expect(frontPageChangedSincePublish(fp, undefined)).toBe(false);
    expect(canonical({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
  });
});

describe("[WT-3] the front page wears the website's theme (contract draft 17, owner 2026-12-05)", () => {
  it("[WT-3a] the course's study guide theme is the front page's, with a template or without; none chosen, none given", () => {
    const withTheme = (themes: Record<string, string> | undefined) => facts({ manifest: { ...facts().manifest, ...(themes ? { options: { themes } } : {}) } });
    expect(frontPageSiteConfig(def, cards(), withTheme({ "study-guide": "light-academic-1", slides: "sky" })).theme).toBe("light-academic-1");
    expect(frontPageSiteConfig(def, undefined, withTheme({ "study-guide": "light-academic-1" }))).toEqual({ credit: ALEMBIC_CREDIT, theme: "light-academic-1" });
    expect(frontPageSiteConfig(def, cards(), withTheme({ slides: "sky" })).theme).toBeUndefined();
    expect(frontPageSiteConfig(def, cards(), withTheme(undefined)).theme).toBeUndefined();
  });
});
