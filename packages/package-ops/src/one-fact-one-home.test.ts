/**
 * Course map step 3, "one fact, one home" (course-map-v3 §3, §4.1, §4.2; family SITE-TYPE-CONTRACT draft 21), with a
 * FIXTURE definition: the vendored oer-course@1 plus the two new fields, as Coursewerk's site type 1.0.0-dev.11
 * declares them (the vendored one, without them, keeps today's behaviour: tested too).
 *
 * Adversarial: a chapter operation never touches text outside the markers (byte for byte); broken markers leave the
 * page as it is and the operation still goes through; a page without markers is never changed as a side effect; the
 * description comes only from the PUBLISHED version of the course map (a draft never, a held one never); a missing
 * Summary keeps the last published value; nothing under private/ ever feeds a detail.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeProfile, DEFAULT_SITE_TYPE, GENERATED_CLOSE, GENERATED_OPEN, siteType, WorkingManifestV3Schema, type Role } from "@alembic/package-contract";
import { applyCourseOp, parseCourseOp } from "./course-ops";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";
import { FakePublic, FakeStore, working } from "./publish-fakes";
import { runPublish } from "./publish-job";
import { publicDetailsOf } from "./publisher";
import { parseHandIn } from "./agent-api";

/* -------------------------------------------------------------------------- *
 * The fixture definition (dev.11's fields on the vendored definition, restored after)
 * -------------------------------------------------------------------------- */

const def = siteType(DEFAULT_SITE_TYPE).definition as unknown as { documents: Array<Record<string, unknown>>; details: Array<Record<string, unknown>> };
const courseMap = () => def.documents.find((d) => d.id === "course-map")!;
const description = () => def.details.find((d) => d.id === "description")!;
const MAP = "concepts/course.md";
function withDev11() {
  beforeAll(() => {
    courseMap().generated = { heading: "Chapter sequence", line: "{n}. **{slug}** — {title}" };
    description().from = { doc: "course-map", heading: "Summary" };
  });
  afterAll(() => {
    delete courseMap().generated;
    delete description().from;
  });
}

const required = (slug: string) => activeProfile.unitParts.filter((p) => activeProfile.requiredParts.includes(p.id)).map((p) => p.path(slug));
const manifest = (extra: Record<string, unknown> = {}) => JSON.stringify({
  schemaVersion: 3, packageId: "pkg-1", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00Z",
  units: [{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }], ...extra,
});
const mapText = (inner: string, summary = "Matter, from atoms to gases.") =>
  `{{nyml\nkind: document\nformat: 1\ntitle: Chem\nuid: d1\n}}\n\n# Course Concept Map — Chem\n\n## Summary\n\n${summary}\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n${inner}${GENERATED_CLOSE}\n\n*Kept in step with your chapters.*\n\n## Key terms\n\n- **atom** — the smallest unit\n`;
const listed = "1. **atoms** — Atoms\n2. **gases** — Gases\n";
const paths = (extra: string[] = []) => new Set(["alembic.json", MAP, ...required("atoms"), ...required("gases"), ...extra]);
const uid = () => "doc-x";
const outside = (t: string) => { const l = t.split("\n"); return [...l.slice(0, l.indexOf(GENERATED_OPEN) + 1), ...l.slice(l.indexOf(GENERATED_CLOSE))].join("\n"); };

/* -------------------------------------------------------------------------- *
 * §4.2 the generated block in the chapter operations
 * -------------------------------------------------------------------------- */

/** A definition without the draft-21 fields (dev.10 and earlier): today's behaviour. */
function withoutFields() {
  let g: unknown, f: unknown;
  beforeAll(() => {
    g = courseMap().generated; f = description().from;
    delete courseMap().generated;
    delete description().from;
  });
  afterAll(() => {
    if (g) courseMap().generated = g as never;
    if (f) description().from = f as never;
  });
}

describe("[OF.1] fields absent (a dev.10 definition): today's behaviour", () => {
  withoutFields();
  it("a chapter operation never reads or writes the course map; the new operations don't parse", () => {
    const r = applyCourseOp(manifest(), paths(), { op: "renameChapter", slug: "atoms", title: "Atoms and ions" }, uid, { generatedDoc: { path: MAP, content: mapText(listed) } });
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    expect(r.ok && r.generated).toBeUndefined();
    expect(parseCourseOp({ op: "refreshGeneratedBlock" })).toBeNull();
    expect(parseCourseOp({ op: "setDetailSource", id: "description", source: "from" })).toBeNull();
  });
});

describe("[OF.2] a chapter operation rewrites the course map's list in the same saved change", () => {
  withDev11();
  it.each([
    [{ op: "addChapters", titles: ["Liquids & <solids>"], startParts: false }, "1. **atoms** — Atoms\n2. **gases** — Gases\n3. **liquids-solids** — Liquids \\& \\<solids\\>\n"],
    [{ op: "renameChapter", slug: "atoms", title: "Atoms *and* ions" }, "1. **atoms** — Atoms \\*and\\* ions\n2. **gases** — Gases\n"],
    [{ op: "moveChapter", slug: "gases", toIndex: 0, before: "atoms" }, "1. **gases** — Gases\n2. **atoms** — Atoms\n"],
    [{ op: "removeChapter", slug: "gases" }, "1. **atoms** — Atoms\n"],
  ])("%j", (op, list) => {
    const text = mapText(listed);
    const r = applyCourseOp(manifest(), paths(), op as never, uid, { generatedDoc: { path: MAP, content: text } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const w = r.writes.find((x) => x.path === MAP) as { content: string };
    expect(w.content).toContain(`${GENERATED_OPEN}\n${list}${GENERATED_CLOSE}`);
    expect(outside(w.content)).toBe(outside(text));
    expect(r.writes[0]!.path).toBe("alembic.json");
    expect(r.generated).toMatchObject({ doc: "course-map", path: MAP, label: "Course map", outcome: "written" });
    expect(r.generated?.replaced).toBeUndefined();
  });
  it("restoring a chapter puts it back in the list", () => {
    const snapshot = { chapter: { slug: "liquids", title: "Liquids" }, files: required("liquids").map((p) => ({ path: p, content: "x" })), place: { after: "atoms", index: 1 } };
    const r = applyCourseOp(manifest(), paths(), { op: "restoreChapter", slug: "liquids", fromCommit: "a".repeat(40) }, uid, { snapshot, generatedDoc: { path: MAP, content: mapText(listed) } });
    expect(r.ok && (r.writes.find((x) => x.path === MAP) as { content: string }).content).toContain("1. **atoms** — Atoms\n2. **liquids** — Liquids\n3. **gases** — Gases\n");
  });
  it("block ids stay with their chapter", () => {
    const r = applyCourseOp(manifest(), paths(), { op: "moveChapter", slug: "gases", toIndex: 0, before: "atoms" }, uid,
      { generatedDoc: { path: MAP, content: mapText("1. **atoms** — Atoms {{attrs[#blk-aaaa1111]}}\n2. **gases** — Gases {{attrs[#blk-bbbb2222]}}\n") } });
    expect(r.ok && (r.writes.find((x) => x.path === MAP) as { content: string }).content).toContain("1. **gases** — Gases {{attrs[#blk-bbbb2222]}}\n2. **atoms** — Atoms {{attrs[#blk-aaaa1111]}}\n");
  });
  it("edits inside the list are replaced and said so", () => {
    const r = applyCourseOp(manifest(), paths(), { op: "renameChapter", slug: "atoms", title: "Atoms!" }, uid, { generatedDoc: { path: MAP, content: mapText("1. **atoms** — Atoms (start with Dalton)\n2. **gases** — Gases\n") } });
    expect(r.ok && r.generated).toMatchObject({ outcome: "written", replaced: true });
  });
  it.each([
    ["no end marker", `{{nyml\nkind: document\nformat: 1\ntitle: Chem\nuid: d1\n}}\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n1. **atoms** — Atoms\n`],
    ["two pairs", mapText(`${GENERATED_CLOSE}\n${GENERATED_OPEN}\n`)],
    ["the heading twice", `${mapText(listed)}\n## Chapter sequence\n\nagain\n`],
  ])("broken (%s): the page is left as it is, the chapter change goes through, Needs you is told", (_n, text) => {
    const r = applyCourseOp(manifest(), paths(), { op: "renameChapter", slug: "atoms", title: "Atoms and ions" }, uid, { generatedDoc: { path: MAP, content: text } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    expect(r.generated).toMatchObject({ outcome: "repair", why: expect.any(String) });
    expect(JSON.parse((r.writes[0] as { content: string }).content).units[0].title).toBe("Atoms and ions");
  });
  it("a course map without markers (an existing course) is never changed as a side effect; nor one not started", () => {
    const old = "# Course map\n\n## Chapter sequence\n\n1. **atoms** — Atoms: start with Dalton\n";
    for (const content of [old, null]) {
      const r = applyCourseOp(manifest(), paths(), { op: "renameChapter", slug: "atoms", title: "Atoms and ions" }, uid, { generatedDoc: { path: MAP, content } });
      expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
      expect(r.ok && r.generated).toBeUndefined();
    }
  });
  it("other operations never touch it", () => {
    const r = applyCourseOp(manifest(), paths(), { op: "setOption", option: "editReturnsToDraft", value: true }, uid, { generatedDoc: { path: MAP, content: mapText("stale\n") } });
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
  });
  it("its status is unchanged (a completed course map stays completed)", () => {
    const r = applyCourseOp(manifest({ status: { [MAP]: "completed" }, options: { editReturnsToDraft: true } }), paths(), { op: "renameChapter", slug: "gases", title: "Gas laws" }, uid, { generatedDoc: { path: MAP, content: mapText(listed) } });
    expect(r.ok && r.manifest.status).toEqual({ [MAP]: "completed" });
  });
});

describe("[OF.3] bringing the list up to date: only on the teacher's confirmation", () => {
  withDev11();
  it("an existing course map gets its markers around the old list; the settings aren't rewritten", () => {
    const old = "# Course map\n\n## Summary\n\nX.\n\n## Chapter sequence\n\n1. **atoms** — Atoms: start with Dalton\n2. **gases** — Gases\n\n## Key terms\n";
    const r = applyCourseOp(manifest(), paths(), { op: "refreshGeneratedBlock" }, uid, { generatedDoc: { path: MAP, content: old } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path)).toEqual([MAP]);
    expect((r.writes[0] as { content: string }).content).toBe(`# Course map\n\n## Summary\n\nX.\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n${listed}${GENERATED_CLOSE}\n\n## Key terms\n`);
    expect(r.summary).toMatch(/up to date/);
  });
  it("refused: up to date already, broken markers, not started, the heading twice", () => {
    const cases: Array<[string | null, RegExp]> = [
      [mapText(listed), /already up to date/],
      [`## Chapter sequence\n\n${GENERATED_OPEN}\n`, /no end marker/],
      [null, /start it first/],
      ["## Chapter sequence\n\n1. x\n\n## Chapter sequence\n", /twice/],
    ];
    for (const [content, why] of cases) {
      const r = applyCourseOp(manifest(), paths(), { op: "refreshGeneratedBlock" }, uid, { generatedDoc: { path: MAP, content } });
      expect(r).toEqual({ ok: false, reason: expect.stringMatching(why) });
    }
  });
});

describe("[OF.4] setDetailSource", () => {
  withDev11();
  it("from ⇄ typed, stored in the working settings; the typed text is kept", () => {
    const r = applyCourseOp(manifest({ details: { description: "Typed." } }), paths(), { op: "setDetailSource", id: "description", source: "from" }, uid);
    expect(r.ok && r.manifest.detailSources).toEqual({ description: "from" });
    expect(r.ok && r.manifest.details).toEqual({ description: "Typed." });
    expect(r.ok && r.summary).toMatch(/Course map/i);
    const again = applyCourseOp(JSON.stringify(r.ok ? r.manifest : {}), paths(), { op: "setDetailSource", id: "description", source: "from" }, uid);
    expect(again).toEqual({ ok: false, reason: expect.stringMatching(/already/) });
  });
  it("the assistant can't propose either choice in a hand-in (they are the teacher's)", () => {
    expect(parseHandIn({ changesetId: "oneh-test-1", courseOps: [{ op: "setDetailSource", id: "description", source: "from" }] }, "owner")).toEqual({ ok: false, reason: "courseOps[0]: where a course detail comes from is chosen in Settings" });
    expect(parseHandIn({ changesetId: "oneh-test-2", courseOps: [{ op: "refreshGeneratedBlock" }] }, "owner")).toEqual({ ok: false, reason: "courseOps[0]: the chapter list is brought up to date on Chapters" });
  });
  it("only a detail the type takes from a page", () => {
    expect(parseCourseOp({ op: "setDetailSource", id: "audience", source: "from" })).toBeNull();
    expect(parseCourseOp({ op: "setDetailSource", id: "description", source: "page" })).toBeNull();
  });
});

/* -------------------------------------------------------------------------- *
 * The committer: one commit with both; the outcome in the row's result
 * -------------------------------------------------------------------------- */

class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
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
    const touched: string[] = [];
    for (const s of input.steps) for (const f of s.files) { touched.push(f.path); if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } }
    const sha = `c${++this.n}`;
    await input.beforeMove?.([sha]);
    if (this.headSha !== input.expectedHead) throw new HeadMoved();
    this.commits.set(sha, files);
    this.headSha = sha;
    this.chains.push(touched);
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
    r.status = "processing"; r.attempts++;
    return { ...r };
  }
  async finish(i: { id: string; status: RowStatus; result?: unknown }) { const r = this.rows.find((x) => x.id === i.id)!; r.status = i.status; r.result = i.result; }
  async roleOf(_p: string, u: string): Promise<Role> { return u === "owner" ? "owner" : u === "co" ? "co-author" : "none"; }
  async baseText() { return undefined; }
  add(row: Omit<QueueRow, "attempts">) { this.rows.push({ ...row, attempts: 0, status: "queued" }); }
}
const qop = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: "pkg-1", kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });
const course = (map: string) => Object.fromEntries([["alembic.json", manifest()], [MAP, map], ...[...required("atoms"), ...required("gases")].map((p) => [p, "x\n"])]);

describe("[OF.5] in the committer", () => {
  withDev11();
  it("the chapter change and the course map's list land in ONE commit; the result says what happened", async () => {
    const repo = new Repo(course(mapText(listed)));
    const q = new Queue();
    q.add(qop("r1", "owner", { op: "renameChapter", slug: "gases", title: "Gas laws" }));
    await drainCourse("pkg-1", "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.chains).toEqual([["alembic.json", MAP]]);
    expect(repo.file(MAP)).toContain("2. **gases** — Gas laws\n");
    expect((q.rows[0]!.result as { generated?: unknown }).generated).toMatchObject({ outcome: "written", doc: "course-map" });
  });
  it("broken markers: only the settings are committed; the result asks for a repair", async () => {
    const broken = mapText(listed).replace(GENERATED_CLOSE, "<!-- /generated");
    const repo = new Repo(course(broken));
    const q = new Queue();
    q.add(qop("r1", "owner", { op: "renameChapter", slug: "gases", title: "Gas laws" }));
    await drainCourse("pkg-1", "w", q, repo);
    expect(repo.chains).toEqual([["alembic.json"]]);
    expect(repo.file(MAP)).toBe(broken);
    expect((q.rows[0]!.result as { generated?: unknown }).generated).toMatchObject({ outcome: "repair" });
  });
  it("the refresh is the owner's or deputy's: a co-author is refused, nothing written", async () => {
    const repo = new Repo(course("# Course map\n\n## Chapter sequence\n\n1. old\n"));
    const q = new Queue();
    q.add(qop("x1", "co", { op: "refreshGeneratedBlock" }));
    q.add(qop("x2", "owner", { op: "refreshGeneratedBlock" }));
    await drainCourse("pkg-1", "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["refused", "done"]);
    expect(repo.chains).toEqual([[MAP]]);
  });
});

/* -------------------------------------------------------------------------- *
 * §4.1 the description at Publish: from the published version only
 * -------------------------------------------------------------------------- */

const pubManifest = (status: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify(WorkingManifestV3Schema.parse({
  schemaVersion: 3, packageId: "pkg-1", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00Z",
  privateRepo: { owner: "yu", name: "chem-private" }, units: [{ slug: "gases", title: "Gases" }], status,
  details: { description: "Typed before." }, ...extra,
}));
const id = (n: number) => `0000000${n}-0000-4000-8000-${String(n).repeat(12)}`;
const publicDescription = (pub: FakePublic) => (JSON.parse(pub.file("alembic.json")!) as { details?: { description?: string } }).details?.description;
const publish = (n: number, files: Record<string, string>, pub: FakePublic, store: FakeStore, extra: Record<string, unknown> = {}) =>
  runPublish({ runId: id(n), packageId: "pkg-1", by: "owner", role: "owner", visibility: 2, shown: Object.keys(files), ...extra }, working(files), pub, store);

describe("[OF.6] the description from the published course map", () => {
  withDev11();
  const from = { detailSources: { description: "from" } };
  it("typed (not switched): the page's Summary is never used", async () => {
    const pub = new FakePublic();
    await publish(1, { "alembic.json": pubManifest({ [MAP]: "completed" }), [MAP]: mapText(listed, "From the map.") }, pub, new FakeStore());
    expect(publicDescription(pub)).toBe("Typed before.");
  });
  it("switched + completed: the published Summary, as plain text; recorded with the run", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    const out = await publish(1, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: mapText(listed, "Matter, **from** atoms {{attrs[#blk-abcd1234]}} to gases.") }, pub, store);
    expect(out.status).toBe("committed");
    expect(publicDescription(pub)).toBe("Matter, from atoms to gases.");
    expect(JSON.stringify(JSON.parse(pub.file("alembic.json")!))).not.toContain("detailSources");
  });
  it("a draft course map never feeds it: before its first Publish, the typed text; after, the last published value stays", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    await publish(1, { "alembic.json": pubManifest({}, from), [MAP]: mapText(listed, "Draft summary, never public.") }, pub, store);
    expect(publicDescription(pub)).toBe("Typed before.");
    expect(pub.file(MAP)).toBeUndefined();
    await publish(2, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: mapText(listed, "Published summary.") }, pub, store);
    expect(publicDescription(pub)).toBe("Published summary.");
    // set back to draft and rewritten: the website keeps the published course map and the published description
    await publish(3, { "alembic.json": pubManifest({}, from), [MAP]: mapText(listed, "A new draft summary.") }, pub, store);
    expect(publicDescription(pub)).toBe("Published summary.");
    expect(JSON.stringify(pub.commits.map((c) => [...c.files.values()]))).not.toContain("A new draft summary");
  });
  it("held back in the dialog: not used", async () => {
    const pub = new FakePublic();
    await publish(1, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: mapText(listed, "Held summary.") }, pub, new FakeStore(), { hold: [MAP] });
    expect(publicDescription(pub)).toBe("Typed before.");
  });
  it("the Summary gone (missing, twice, or empty): the last published value stays", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    await publish(1, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: mapText(listed, "First.") }, pub, store);
    for (const [n, text] of [[2, mapText(listed, "First.").replace("## Summary", "## Overview")], [3, `${mapText(listed, "Two")}\n## Summary\n\nThree\n`], [4, mapText(listed, "")]] as const) {
      await publish(n, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: text }, pub, store);
      expect(publicDescription(pub), String(n)).toBe("First.");
    }
  });
  it("cut at the detail's max at a word boundary", async () => {
    const pub = new FakePublic();
    await publish(1, { "alembic.json": pubManifest({ [MAP]: "completed" }, from), [MAP]: mapText(listed, "word ".repeat(1000)) }, pub, new FakeStore());
    const d = publicDescription(pub)!;
    expect(d.length).toBeLessThanOrEqual(2000);
    expect(d.endsWith("word…")).toBe(true);
  });
  it("nothing under private/ ever feeds a detail, even a page at the course map's place in a private copy", () => {
    const m = WorkingManifestV3Schema.parse(JSON.parse(pubManifest({ [MAP]: "completed", "private/instructor/course.md": "completed" }, from)));
    const files = new Map([["private/instructor/course.md", { text: mapText(listed, "SECRET"), origin: "unit" }]]);
    const r = publicDetailsOf(m, siteType(DEFAULT_SITE_TYPE).definition, files, m.status, new Set(), undefined);
    expect(r.details.description).toBe("Typed before.");
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });
});
