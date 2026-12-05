/**
 * The course's theme per kind of page (owner 2026-11-26): `applyTheme` rewrites the `theme:` of every page of one kind
 * by the orz text format's header rules, as one commit, and new pages of that kind start with it. Claims TH.1–TH.6.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readHeader, withoutHeader } from "orz-markdown/carrier";
import { DEFAULT_SITE_TYPE, SITE_TYPES, profileFor, type Role } from "@alembic/package-contract";
import { applyCourseOp, MAX_THEME_PAGES, parseCourseOp, type CourseOp } from "./course-ops";
import { WorkingManifestV3Schema } from "@alembic/package-contract";
import { chapterPartText, isStartingText, withTheme } from "./chapter-parts";
import { parseHandIn } from "./agent-api";
import { decideFile } from "./version-rule";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const type = SITE_TYPES.get(DEFAULT_SITE_TYPE)!;
const starter = (file: string, title: string, uid: string) => type.files[file]!.split("{{title}}").join(title).split("{{uid}}").join(uid);
const sgStarter = (slug: string) => starter("starters/study-guide.md", slug, `doc-${slug}0000000`);
const slidesStarter = (slug: string) => starter("starters/slides.slides.md", slug, `doc-${slug}0000000`);
const manifest = (units: string[], extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-theme", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-11-26T00:00:00Z", units: units.map((slug) => ({ slug, title: slug })), ...extra }, null, 2)}\n`;
const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const body = (t: string) => withoutHeader(t).body;
const headerOf = (t: string) => t.slice(0, t.length - body(t).length);

describe("the header writer on the real starters (TH.1)", () => {
  it("[TH.1] a study guide starter (no theme) gets one theme line in its header; its body and every other header line are unchanged, and a second change round-trips", () => {
    const t = sgStarter("gases");
    const a = withTheme(t, "light-neat-3");
    expect(readHeader(a)!.fields).toEqual({ ...readHeader(t)!.fields, theme: "light-neat-3" });
    expect(body(a)).toBe(body(t));
    expect(a.split("\n").filter((l) => !t.split("\n").includes(l))).toEqual(["theme: light-neat-3"]);
    const b = withTheme(a, "dark-elegant-1");
    expect(body(b)).toBe(body(t));
    expect(withTheme(b, "light-neat-3")).toBe(a);
  });
  it("[TH.1] a slides starter's own theme is replaced in place; the slides, the ratio and the order of the header lines stay", () => {
    const t = slidesStarter("gases");
    expect(readHeader(t)!.fields["theme"]).toBe("paper");
    const a = withTheme(t, "sky");
    expect(a).toBe(t.replace("\ntheme: paper\n", "\ntheme: sky\n"));
    expect(body(a)).toBe(body(t));
  });
  it("[TH.1] a body that looks like a header (a theme line, a {{nyml}} block in the text) is never touched: only the real header is", () => {
    const t = `${sgStarter("gases")}\n{{nyml\nkind: document\ntheme: paper\n}}\n\n\`\`\`\ntheme: paper\n\`\`\`\n`;
    const a = withTheme(t, "light-neat-1");
    expect(body(a)).toBe(body(t));
    expect(a.endsWith("{{nyml\nkind: document\ntheme: paper\n}}\n\n```\ntheme: paper\n```\n")).toBe(true);
    expect(readHeader(a)!.fields["theme"]).toBe("light-neat-1");
  });
});

describe("applyTheme applied at the head (TH.2, TH.3)", () => {
  const units = ["gases", "atoms", "bonds"];
  const pages = () => [
    { path: "study-guide/gases.md", content: sgStarter("gases") },
    { path: "study-guide/atoms.md", content: withTheme(sgStarter("atoms"), "dark-elegant-1") }, // its own theme
    { path: "study-guide/bonds.md", content: withTheme(sgStarter("bonds"), "light-neat-3") }, // already on it
  ];
  const paths = new Set(["alembic.json", ...pages().map((p) => p.path), "slides/gases.slides.md", "practice/gases.md", "private/instructor/notes.md", "current/fall-2026/syllabus.md", "study-guide/gases.slides.md"]);

  it("[TH.2] every page of the kind gets the theme, the one with its own theme too; one already on it is untouched; no other file is written; the default is stored", () => {
    const r = applyCourseOp(manifest(units), paths, { op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" }, () => "doc-x", { pages: pages() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path).sort()).toEqual(["alembic.json", "study-guide/atoms.md", "study-guide/gases.md"]);
    for (const w of r.writes.filter((x) => x.path !== "alembic.json")) {
      const before = pages().find((p) => p.path === w.path)!.content;
      const after = (w as { content: string }).content;
      expect(readHeader(after)!.fields["theme"]).toBe("light-neat-3");
      expect(body(after)).toBe(body(before));
    }
    expect(r.manifest.options).toEqual({ themes: { "study-guide": "light-neat-3" } });
    expect(r.summary).toBe("Theme “Orchard” for every study guide page: 2 pages now use it; 1 was already on it");
  });
  it("[TH.2] a page of the kind missing from what was read (the course changed meanwhile) refuses the whole change", () => {
    const r = applyCourseOp(manifest(units), paths, { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }, () => "doc-x", { pages: pages().slice(1) });
    expect(r).toEqual({ ok: false, reason: "the course changed while the theme was being applied; try again" });
  });
  it("[TH.2] an unknown kind is refused; nothing to change is refused with a plain reason", () => {
    expect(applyCourseOp(manifest(units), paths, { op: "applyTheme", doc: "lab-notes", theme: "light-neat-3" }, () => "doc-x", { pages: [] })).toEqual({ ok: false, reason: "this course type has no such kind of page" });
    const on = manifest(units, { options: { themes: { "study-guide": "light-neat-3" } } });
    const all = pages().map((p) => ({ ...p, content: withTheme(p.content, "light-neat-3") }));
    const r = applyCourseOp(on, paths, { op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" }, () => "doc-x", { pages: all });
    expect(r).toEqual({ ok: false, reason: "every page of that kind already uses “Orchard”" });
  });
  it("[TH.3] with 'an edit returns a completed page to draft' on, a completed page it changes is a draft again; a completed page already on the theme stays completed", () => {
    const m = manifest(units, { options: { editReturnsToDraft: true }, status: { "study-guide/gases.md": "completed", "study-guide/bonds.md": "completed", "slides/gases.slides.md": "completed" } });
    const r = applyCourseOp(m, paths, { op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" }, () => "doc-x", { pages: pages() });
    expect(r.ok && r.manifest.status).toEqual({ "study-guide/bonds.md": "completed", "slides/gases.slides.md": "completed" });
    expect(r.ok && r.summary).toMatch(/; 1 completed page is a draft again$/);
    const off = applyCourseOp(manifest(units, { status: { "study-guide/gases.md": "completed" } }), paths, { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }, () => "doc-x", { pages: pages() });
    expect(off.ok && off.manifest.status).toEqual({ "study-guide/gases.md": "completed" });
  });
  it("[TH.3] the default stays private: Publish's public settings never carry options", async () => {
    const { PublicManifestV3Schema } = await import("@alembic/package-contract");
    expect(PublicManifestV3Schema.safeParse({ ...JSON.parse(manifest(units)), options: { themes: { "study-guide": "x" } } }).success).toBe(false);
  });
});

describe("new pages start with the kind's theme (TH.4)", () => {
  it("[TH.4] added chapters' parts start with their kind's theme, kinds without one as the starter is; a started part from the overview too", () => {
    const m = manifest([], { options: { themes: { "study-guide": "light-academic-1", slides: "sky" } } });
    const r = applyCourseOp(m, new Set(["alembic.json"]), { op: "addChapters", titles: ["Gases"], startParts: true }, () => "doc-new00000001");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = (p: string) => (r.writes.find((w) => w.path === p) as { content: string }).content;
    expect(readHeader(text("study-guide/gases.md"))!.fields["theme"]).toBe("light-academic-1");
    expect(readHeader(text("slides/gases.slides.md"))!.fields["theme"]).toBe("sky");
    expect(readHeader(text("practice/gases.md"))!.fields["theme"]).toBeUndefined();
    const profile = profileFor(JSON.parse(m));
    expect(chapterPartText("study-guide", "Gases", "doc-new00000002", profile, { "study-guide": "light-academic-1" })).toBe(withTheme(chapterPartText("study-guide", "Gases", "doc-new00000002", profile), "light-academic-1"));
    // A themes record never lends a key from its prototype.
    expect(chapterPartText("study-guide", "Gases", "doc-new00000002", profile, Object.create({ "study-guide": "x" }))).toBe(chapterPartText("study-guide", "Gases", "doc-new00000002", profile));
  });
});

describe("a page still as it was started (TH.4)", () => {
  it("[TH.4] a started page with its course theme in the header still counts as the empty page; any other change doesn't", () => {
    const profile = profileFor(JSON.parse(manifest([])));
    const plain = chapterPartText("study-guide", "Gases", "doc-new00000003", profile);
    expect(isStartingText(plain, "study-guide", "Gases", "doc-new00000003", profile)).toBe(true);
    expect(isStartingText(withTheme(plain, "light-neat-1"), "study-guide", "Gases", "doc-new00000003", profile)).toBe(true);
    expect(isStartingText(withTheme(plain, "light-neat-1").replace("Start writing here.", "Gases."), "study-guide", "Gases", "doc-new00000003", profile)).toBe(false);
    expect(isStartingText(plain.replace("uid: doc-new00000003", "uid: doc-new00000003\nauthor: X"), "study-guide", "Gases", "doc-new00000003", profile)).toBe(false);
  });
});

describe("the operation's shape (TH.5)", () => {
  it("[TH.5] only a kind id and a theme id in the carriers' form pass; the assistant's hand-in can't apply a theme", () => {
    expect(parseCourseOp({ op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" })).toEqual({ op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" });
    for (const bad of [{ doc: "../x", theme: "a" }, { doc: "study-guide", theme: "Light Neat" }, { doc: "study-guide", theme: "a}}b" }, { doc: "study-guide", theme: "a", name: "x}}" }, { doc: "study-guide" }]) {
      expect(parseCourseOp({ op: "applyTheme", ...bad })).toBeNull();
    }
    const handIn = (o: unknown) => parseHandIn({ changesetId: "theme-test-1", courseOps: [o] }, "owner");
    expect(handIn({ op: "applyTheme", doc: "study-guide", theme: "light-neat-3" })).toEqual({ ok: false, reason: "courseOps[0]: the course's themes are chosen in Course options" });
    expect(handIn({ op: "renameChapter", slug: "gases", title: "Gas laws" }).ok).toBe(true);
  });
});

/* -------------------------------------------------------------------------- *
 * In the committer: one commit at any size, and an editor open at the same time
 * -------------------------------------------------------------------------- */

class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
  headSha = "c0";
  reads = 0;
  chains: number[] = [];
  private n = 0;
  constructor(files: Record<string, string>) { this.commits.set("c0", new Map(Object.entries(files))); }
  async head() { return this.headSha; }
  async readFile(ref: string, path: string) { this.reads++; return this.commits.get(ref)!.get(path) ?? null; }
  async listPaths(ref: string) { return [...this.commits.get(ref)!.keys()]; }
  async recentCommits() { return []; }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    const files = new Map(this.commits.get(input.expectedHead)!);
    let count = 0;
    for (const s of input.steps) for (const f of s.files) { count++; if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } }
    const sha = `c${++this.n}`;
    await input.beforeMove?.([sha]);
    if (this.headSha !== input.expectedHead) throw new HeadMoved();
    this.commits.set(sha, files);
    this.headSha = sha;
    this.chains.push(count);
    return { commitShas: [sha], head: sha };
  }
  file(p: string) { return this.commits.get(this.headSha)!.get(p) ?? null; }
}

class Queue implements QueueStore {
  rows: Array<QueueRow & { status: string; result?: unknown }> = [];
  versions = new Map<string, string>();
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
  async roleOf(_p: string, u: string): Promise<Role> { return u === "owner" ? "owner" : u === "co" ? "co-author" : "none"; }
  async baseText(_p: string, _path: string, v: string) { return this.versions.get(v); }
  add(row: Omit<QueueRow, "attempts">) { this.rows.push({ ...row, attempts: 0, status: "queued" }); }
}
const P = "pkg-theme";
const op = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });

describe("the version rule's settings-only case (TH.6)", () => {
  it("[TH.6] only when the page's settings alone changed meanwhile and the incoming change kept them: never when a body changed on both sides or the incoming settings changed", async () => {
    const base = starter("starters/concept-map.md", "gases", "doc-gases0000000");
    const themed = withTheme(base, "sky");
    const mine = base.replace("## Summary", "## Summary\n\nX.");
    const d = (current: string, incoming: string) => decideFile({ path: "concepts/gases.md", kind: "keep-both", baseVersion: h(base), baseText: base, currentText: current, incomingText: incoming, fromOpenEditor: true });
    expect(await d(themed, mine)).toEqual({ outcome: "combined", write: withTheme(mine, "sky") });
    expect((await d(themed.replace("## Prerequisites", "## Prereqs"), mine)).outcome).toBe("both-changed");
    expect((await d(themed, withTheme(mine, "paper"))).outcome).toBe("both-changed");
    expect((await decideFile({ path: "concepts/gases.md", kind: "keep-both", baseVersion: h(base), baseText: undefined, currentText: themed, incomingText: mine, fromOpenEditor: true })).outcome).toBe("both-changed");
  });
});

describe("in the committer (TH.6)", () => {
  it("[TH.6] 200 study guides: one commit of 201 files (the pages and the settings), each page read once, no other page touched", async () => {
    const units = Array.from({ length: 200 }, (_, k) => `unit-${k + 1}`);
    const files: Record<string, string> = { "alembic.json": manifest(units) };
    for (const u of units) { files[`study-guide/${u}.md`] = sgStarter(u); files[`slides/${u}.slides.md`] = slidesStarter(u); }
    const repo = new Repo(files);
    const q = new Queue();
    q.add(op("t1", "owner", { op: "applyTheme", doc: "study-guide", theme: "light-neat-3", name: "Orchard" }));
    const started = performance.now();
    await drainCourse(P, "w", q, repo);
    const ms = performance.now() - started;
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.chains).toEqual([201]);
    expect(repo.reads).toBeLessThanOrEqual(200 + 5); // the pages once, the settings
    for (const u of units) {
      expect(readHeader(repo.file(`study-guide/${u}.md`)!)!.fields["theme"]).toBe("light-neat-3");
      expect(repo.file(`slides/${u}.slides.md`)).toBe(slidesStarter(u));
    }
    expect((q.rows[0]!.result as { summary: string }).summary).toBe("Theme “Orchard” for every study guide page: 200 pages now use it");
    expect(ms).toBeLessThan(5000); // the pure work at 200 pages (GitHub's reads are adaptive-reads': one archive past 50)
  });
  it("[TH.6] more pages than the bound are refused before anything is written", async () => {
    const units = Array.from({ length: MAX_THEME_PAGES + 1 }, (_, k) => `u${k}`);
    const files: Record<string, string> = { "alembic.json": manifest(units) };
    for (const u of units) files[`study-guide/${u}.md`] = "x\n";
    const repo = new Repo(files);
    const q = new Queue();
    q.add(op("t1", "owner", { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("refused");
    expect(repo.chains).toEqual([]);
    expect(repo.reads).toBeLessThan(5);
  });
  it("[TH.6] a co-author can't apply a theme; nothing is written", async () => {
    const repo = new Repo({ "alembic.json": manifest(["gases"]), "study-guide/gases.md": sgStarter("gases") });
    const q = new Queue();
    q.add(op("t1", "co", { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("refused");
    expect(q.rows[0]!.result).toEqual({ reason: "only the owner or deputy changes the course's themes" });
    expect(repo.chains).toEqual([]);
  });
  it("[TH.6] an editor open on a page while the theme lands: its later save keeps both the person's text and the theme", async () => {
    const before = `${sgStarter("gases")}\n## Second\n\nMore.\n`;
    const repo = new Repo({ "alembic.json": manifest(["gases"]), "study-guide/gases.md": before });
    const q = new Queue();
    q.versions.set(h(before), before);
    q.add(op("t1", "owner", { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }));
    const edited = before.replace("Start writing here.", "Gases fill their container.");
    q.add({ id: "s1", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { files: [{ path: "study-guide/gases.md", baseVersion: h(before), text: edited }], fromOpenEditor: true } });
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    const now = repo.file("study-guide/gases.md")!;
    expect(readHeader(now)!.fields["theme"]).toBe("light-neat-3");
    expect(body(now)).toBe(body(edited));
    expect(headerOf(now)).toBe(headerOf(withTheme(before, "light-neat-3")));
  });
  it("[TH.6] a concept map is shown plain since contract draft 16 (owner 2026-12-04): a theme for it is refused and a person's open edit lands as typed", async () => {
    const before = starter("starters/concept-map.md", "gases", "doc-gases0000000");
    const repo = new Repo({ "alembic.json": manifest(["gases"]), "concepts/gases.md": before });
    const q = new Queue();
    q.versions.set(h(before), before);
    q.add(op("t1", "owner", { op: "applyTheme", doc: "concept-map", theme: "light-neat-3" }));
    const edited = before.replace("## Summary", "## Summary\n\nGases expand.");
    q.add({ id: "s1", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { files: [{ path: "concepts/gases.md", baseVersion: h(before), text: edited }], fromOpenEditor: true } });
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["refused", "done"]);
    expect(repo.file("concepts/gases.md")).toBe(edited);
  });
  it("[TH.6] a person who changed the page's own settings meanwhile (their own theme) keeps their version on top; the themed one is kept aside, nothing lost", async () => {
    const before = sgStarter("gases");
    const repo = new Repo({ "alembic.json": manifest(["gases"]), "study-guide/gases.md": before });
    const q = new Queue();
    q.versions.set(h(before), before);
    q.add(op("t1", "owner", { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" }));
    const mine = withTheme(before, "dark-elegant-1");
    q.add({ id: "s1", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { files: [{ path: "study-guide/gases.md", baseVersion: h(before), text: mine }], fromOpenEditor: true } });
    await drainCourse(P, "w", q, repo);
    expect((q.rows[1]!.result as { files: Array<{ outcome: string }> }).files[0]!.outcome).toBe("both-changed");
    expect(repo.file("study-guide/gases.md")).toBe(mine);
  });
});

describe("course options this Alembic doesn't know are kept (TH.8)", () => {
  const unknown = { laterOption: { mode: "x", list: [1, 2, { deep: true }] }, addonSwitch: false };
  it("[TH.8] an unknown option survives every course-settings write (setOption, applyTheme, addChapters) value for value; the known ones are still checked", () => {
    let text = manifest(["gases"], { options: { editReturnsToDraft: false, ...unknown } });
    const paths = new Set(["alembic.json", "study-guide/gases.md"]);
    const ops: CourseOp[] = [
      { op: "setOption", option: "editReturnsToDraft", value: true },
      { op: "applyTheme", doc: "study-guide", theme: "light-neat-3" },
      { op: "addChapters", titles: ["Atoms"], startParts: false },
    ];
    for (const o of ops) {
      const r = applyCourseOp(text, paths, o, () => "doc-new00000009", { pages: [{ path: "study-guide/gases.md", content: sgStarter("gases") }] });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      text = (r.writes.find((w) => w.path === "alembic.json") as { content: string }).content;
      for (const w of r.writes) if ("content" in w && w.content !== null) paths.add(w.path);
      const opts = JSON.parse(text).options;
      expect({ laterOption: opts.laterOption, addonSwitch: opts.addonSwitch }).toEqual(unknown);
    }
    expect(JSON.parse(text).options).toEqual({ editReturnsToDraft: true, themes: { "study-guide": "light-neat-3" }, ...unknown });
    // Known options keep their checks.
    const base = JSON.parse(manifest([]));
    expect(WorkingManifestV3Schema.safeParse({ ...base, options: { editReturnsToDraft: "yes", ...unknown } }).success).toBe(false);
    expect(WorkingManifestV3Schema.safeParse({ ...base, options: { themes: { "study-guide": "Not An Id" } } }).success).toBe(false);
    // The older shape (no themes; no options at all) still works.
    expect(WorkingManifestV3Schema.safeParse({ ...base, options: { editReturnsToDraft: true } }).success).toBe(true);
    expect(applyCourseOp(manifest(["gases"]), new Set(["alembic.json", "study-guide/gases.md"]), { op: "renameChapter", slug: "gases", title: "Gas laws" }, () => "doc-x").ok).toBe(true);
  });
  it("[TH.8] a save that returns a completed page to draft (the committer's own settings write) keeps unknown options too", async () => {
    const before = sgStarter("gases");
    const repo = new Repo({ "alembic.json": manifest(["gases"], { options: { editReturnsToDraft: true, ...unknown }, status: { "study-guide/gases.md": "completed" } }), "study-guide/gases.md": before });
    const q = new Queue();
    q.add({ id: "s1", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { files: [{ path: "study-guide/gases.md", baseVersion: h(before), text: before.replace("Start writing here.", "Gases.") }], fromOpenEditor: true } });
    await drainCourse(P, "w", q, repo);
    const m = JSON.parse(repo.file("alembic.json")!);
    expect(m.status).toBeUndefined();
    expect(m.options).toEqual({ editReturnsToDraft: true, ...unknown });
  });
});

describe("[WT-2] the website's theme reaches the About page (contract draft 17, owner 2026-12-05)", () => {
  const readme = starter("starters/README.md", "Chem", "doc-readme000000");
  const pages = () => [
    { path: "study-guide/gases.md", content: sgStarter("gases") },
    { path: "README.md", content: readme },
  ];
  const paths = new Set(["alembic.json", "study-guide/gases.md", "README.md", "concepts/gases.md"]);
  it("[WT-2a] a study guide theme is put in every study guide and in About this course; a plain or front kind takes no theme of its own", () => {
    expect(type.definition.website?.theme).toBe("study-guide");
    const r = applyCourseOp(manifest(["gases"]), paths, { op: "applyTheme", doc: "study-guide", theme: "light-academic-1", name: "Academic" }, () => "doc-x", { pages: pages() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path).sort()).toEqual(["README.md", "alembic.json", "study-guide/gases.md"]);
    const after = (r.writes.find((w) => w.path === "README.md") as { content: string }).content;
    expect(readHeader(after)!.fields["theme"]).toBe("light-academic-1");
    expect(body(after)).toBe(body(readme));
    expect(applyCourseOp(manifest(["gases"]), paths, { op: "applyTheme", doc: "readme", theme: "light-academic-1" }, () => "doc-x", { pages: [] })).toEqual({ ok: false, reason: "pages of that kind take the website's theme" });
    expect(applyCourseOp(manifest(["gases"]), paths, { op: "applyTheme", doc: "concept-map", theme: "light-academic-1" }, () => "doc-x", { pages: [] })).toEqual({ ok: false, reason: "pages of that kind are shown plain; they take no theme" });
  });
});
