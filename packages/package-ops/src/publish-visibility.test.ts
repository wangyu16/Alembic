/**
 * The visibility rule (course-map-v3 §1 V1–V6, §6.1; SITE-TYPE-CONTRACT draft 19): `website: false` = public, not
 * listed; one rule set for the job and the Publish page (`fileFate`, `publishPlan`); first-time files and holding back;
 * the migration's default ticks; pages that link to private/; the removal-only Publish. Adversarial where the
 * public/private boundary is involved: nothing under private/ is ever published by any flag, list or option.
 */
import { describe, expect, it } from "vitest";
import { WorkingManifestV3Schema } from "@alembic/package-contract";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";
import { assembleByFile, fileFate, firstTimeTicks, privateLinkTargets, publishPlan, type TreeFile } from "./publisher";

type Status = Record<string, "completed" | "withdrawn">;
const manifestText = (status: Status, slugs = ["gases"]) => JSON.stringify({ ...JSON.parse(manifestJson(slugs.map((slug) => ({ slug })))), status });
const manifest = (status: Status, slugs = ["gases"]) => WorkingManifestV3Schema.parse(JSON.parse(manifestText(status, slugs)));
const id = (n: number) => `0000000${n}-0000-4000-8000-${String(n).repeat(12)}`;
const input = (over: Partial<Parameters<typeof runPublish>[0]> = {}) => ({ runId: id(1), packageId: "pkg-1", by: "owner", role: "owner" as const, ...over });

const PLAN = "concepts/gases.md"; // website: false (planning)
const MAP = "concepts/course.md"; // website: false, course-wide
const GUIDE = "study-guide/gases.md";
const KEY = "private/instructor/key.md";
const PFILE = "private/files/exam.pdf";

describe("fileFate: one rule for every file", () => {
  it("completed → up (first time when not public now); draft → kept or never; withdrawn → leaves or never", () => {
    expect(fileFate({ path: GUIDE, status: "completed", before: false, changed: true })).toEqual({ fate: "up", first: true });
    expect(fileFate({ path: GUIDE, status: "completed", before: true, changed: true })).toEqual({ fate: "up", first: false });
    expect(fileFate({ path: GUIDE, status: "completed", before: true, changed: false })).toEqual({ fate: "stays", first: false });
    expect(fileFate({ path: GUIDE, status: "draft", before: true, changed: true })).toMatchObject({ fate: "kept", reason: "draft" });
    expect(fileFate({ path: GUIDE, status: "draft", before: false, changed: false })).toMatchObject({ fate: "never", reason: "draft" });
    expect(fileFate({ path: GUIDE, status: "withdrawn", before: true, changed: false })).toMatchObject({ fate: "leaves" });
    expect(fileFate({ path: GUIDE, status: "withdrawn", before: false, changed: false })).toMatchObject({ fate: "never" });
  });
  it("a hold only ever affects a first-time file; a file public now is never held", () => {
    expect(fileFate({ path: GUIDE, status: "completed", before: false, changed: true, held: true })).toMatchObject({ fate: "never", reason: "held", first: false });
    expect(fileFate({ path: GUIDE, status: "completed", before: true, changed: true, held: true })).toEqual({ fate: "up", first: false });
    expect(fileFate({ path: "assets/a.png", status: "public", before: false, changed: true, held: true })).toMatchObject({ fate: "never", reason: "held" });
  });
  it("a completed page linking to private: never as it is now (kept at its published version when it has one)", () => {
    expect(fileFate({ path: GUIDE, status: "completed", before: false, changed: true, linksPrivate: true })).toMatchObject({ fate: "never", reason: "links-private" });
    expect(fileFate({ path: GUIDE, status: "completed", before: true, changed: true, linksPrivate: true })).toMatchObject({ fate: "kept", reason: "links-private" });
  });
});

describe("publishPlan: what the Publish page lists", () => {
  const files = new Map([[PLAN, "b-plan"], [MAP, "b-map"], [GUIDE, "b-guide"], ["assessment-support/gases.md", "b-as"], [KEY, "b-key"], [PFILE, "b-pdf"], ["assets/gases/a.png", "b-png"], ["alembic.json", "b-m"]]);
  it("a completed planning page goes up, public, not listed; a draft one never; private never appears", () => {
    // Adversarial: the status map, the hold list and the link list all name private paths; none ever goes up.
    const m = manifest({ [PLAN]: "completed", [MAP]: "completed", [GUIDE]: "completed", [KEY]: "completed", [PFILE]: "completed" } as Status);
    const plan = publishPlan({ manifest: m, working: files, published: new Map(), held: new Set([KEY]), linksPrivate: new Set([PFILE]) });
    const by = new Map(plan.map((x) => [x.path, x]));
    expect(by.get(PLAN)).toMatchObject({ fate: "up", first: true, listed: false });
    expect(by.get(MAP)).toMatchObject({ fate: "up", first: true, listed: false });
    expect(by.get(GUIDE)).toMatchObject({ fate: "up", first: true, listed: true });
    expect(by.get("assessment-support/gases.md")).toMatchObject({ fate: "never", reason: "draft", listed: false });
    expect(by.get("assets/gases/a.png")).toMatchObject({ fate: "up", first: true });
    for (const p of plan) expect(p.path.startsWith("private/")).toBe(false);
    expect(by.has("alembic.json")).toBe(false);
  });
  it("first time = would go out and is not public now; a published file that lost its place leaves", () => {
    const m = manifest({ [GUIDE]: "completed", [PLAN]: "completed" });
    const plan = publishPlan({
      manifest: m, working: files,
      published: new Map([[GUIDE, { unit: "chapter:gases", blobSha: "x", sourceBlob: "b-guide" }], ["study-guide/old.md", { unit: "course", blobSha: "o" }], ["alembic.json", { unit: "course", blobSha: "j" }]]),
    });
    const by = new Map(plan.map((x) => [x.path, x]));
    expect(by.get(GUIDE)).toMatchObject({ fate: "stays", first: false });
    expect(by.get(PLAN)).toMatchObject({ fate: "up", first: true });
    expect(by.get("study-guide/old.md")).toMatchObject({ fate: "leaves" });
    expect(by.has("alembic.json")).toBe(false);
  });
});

describe("step 2: the retired home page and moves into Private (course-map-v3 §5, V6)", () => {
  const on = (status: Status) => WorkingManifestV3Schema.parse({ ...JSON.parse(manifestText(status)), addons: [{ id: "course-website", major: 1 }], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" });
  it("a completed home page is never published; one public now leaves at the next Publish; the term's pages still go out", () => {
    const working = new Map([["home.md", "b-home"], ["current/fall-2026/syllabus.md", "b-syl"], ["alembic.json", "b-m"]]);
    const m = on({ "home.md": "completed", "current/fall-2026/syllabus.md": "completed" });
    const first = new Map(publishPlan({ manifest: m, working, published: new Map() }).map((x) => [x.path, x]));
    expect(first.has("home.md")).toBe(false);
    expect(first.get("current/fall-2026/syllabus.md")).toMatchObject({ fate: "up", first: true });
    const later = new Map(publishPlan({ manifest: m, working, published: new Map([["home.md", { unit: "course", blobSha: "h", sourceBlob: "b-home" }]]) }).map((x) => [x.path, x]));
    expect(later.get("home.md")).toMatchObject({ fate: "leaves", reason: "not-placed" });
  });
  it("after a move into Private (the page and its picture, statuses carried), the old public places leave and nothing private is planned, even completed and named in every list", () => {
    const moved = "private/instructor/notes.md";
    const pic = "private/instructor/figures/notes/a.png";
    const working = new Map([[moved, "b-notes"], [pic, "b-png"], [GUIDE, "b-guide"], ["alembic.json", "b-m"]]);
    const m = on({ [moved]: "completed", [pic]: "completed", [GUIDE]: "completed" } as Status);
    const published = new Map([["current/fall-2026/notes.md", { unit: "course", blobSha: "n", sourceBlob: "b-notes" }], ["assets/notes/a.png", { unit: "asset:assets/notes/a.png", blobSha: "p", sourceBlob: "b-png" }]]);
    const plan = publishPlan({ manifest: m, working, published, held: new Set(), linksPrivate: new Set() });
    const by = new Map(plan.map((x) => [x.path, x]));
    expect(by.get("current/fall-2026/notes.md")).toMatchObject({ fate: "leaves" });
    expect(by.get("assets/notes/a.png")).toMatchObject({ fate: "leaves" });
    for (const x of plan) expect(x.path.startsWith("private/"), x.path).toBe(false);
    // And the job's assembly fails closed if a private file were ever handed to it as placed (the two-repo guard).
    expect(() => assembleByFile({ working: new Map([[moved, { blobSha: "b-notes", unit: "course" }], [GUIDE, { blobSha: "b-guide", unit: "chapter:gases" }]]), published: new Map(), status: m.status, manifest: m })).toThrow(/private/);
  });
});

describe("the migration's default ticks (§6.1)", () => {
  const items = [{ path: PLAN, first: true, listed: false }, { path: GUIDE, first: true, listed: true }, { path: "study-guide/x.md", first: false, listed: true }];
  it("under the rule: every first-time file ticked", () => {
    expect([...firstTimeTicks(items, true)].sort()).toEqual([PLAN, GUIDE].sort());
  });
  it("before it: only planning pages ticked, everything else unticked", () => {
    expect([...firstTimeTicks(items, false)]).toEqual([PLAN]);
  });
});

describe("links to private (V6): path detection only", () => {
  it("finds Markdown links, images, src/href and reference definitions resolving under private/", () => {
    expect(privateLinkTargets(GUIDE, "see [key](../private/instructor/key.md)")).toEqual([KEY]);
    expect(privateLinkTargets(GUIDE, "![exam](/private/files/exam.pdf)")).toEqual([PFILE]);
    expect(privateLinkTargets(GUIDE, '<img src="../private/files/a.png">')).toEqual(["private/files/a.png"]);
    expect(privateLinkTargets(GUIDE, "[k]: ../private/instructor/key.md")).toEqual([KEY]);
    // Climbing above the course root still lands in private/ (fail closed).
    expect(privateLinkTargets(GUIDE, "[k](../../../private/instructor/key.md)")).toEqual([KEY]);
    expect(privateLinkTargets(GUIDE, "[k](%2E%2E/private/instructor/key.md)")).toEqual([KEY]);
  });
  it("doesn't flag a public path that only looks like one, or another site's address", () => {
    expect(privateLinkTargets(GUIDE, "[a](../study-guide/private-notes.md) [b](https://example.org/private/x) [c](../assets/private/x.png)")).toEqual([]);
    expect(privateLinkTargets(GUIDE, "the private part of the course")).toEqual([]);
  });
});

describe("assembleByFile: holds and private links", () => {
  const at = (unit: string, text: string): TreeFile & { unit: string } => ({ text, unit });
  it("a held first-time file stays out (recorded); a held published file is unaffected", () => {
    const out = assembleByFile({
      manifest: manifest({ [GUIDE]: "completed", [PLAN]: "completed" }), status: { [GUIDE]: "completed", [PLAN]: "completed" },
      working: new Map([[GUIDE, at("chapter:gases", "# G")], [PLAN, at("chapter:gases", "# P")]]),
      published: new Map([[GUIDE, at("chapter:gases", "# G0")]]), held: new Set([GUIDE, PLAN]),
    });
    expect(out.files.get(GUIDE)!.text).toBe("# G");
    expect(out.files.has(PLAN)).toBe(false);
    expect(out.held).toEqual([PLAN]);
  });
  it("a completed page linking to private never goes out as it is now; its published version stays", () => {
    const out = assembleByFile({
      manifest: manifest({ [GUIDE]: "completed", [PLAN]: "completed" }), status: { [GUIDE]: "completed", [PLAN]: "completed" },
      working: new Map([[GUIDE, at("chapter:gases", "[k](../private/instructor/key.md)")], [PLAN, at("chapter:gases", "[k](../private/x.md)")]]),
      published: new Map([[GUIDE, at("chapter:gases", "# G0")]]), linksPrivate: new Set([GUIDE, PLAN]),
    });
    expect(out.files.get(GUIDE)!.text).toBe("# G0");
    expect(out.files.has(PLAN)).toBe(false);
    expect(out.linksPrivate.sort()).toEqual([GUIDE, PLAN].sort());
  });
  it("the public manifest is unchanged: no statuses, and a chapter with only a planning page public isn't listed as on the website", () => {
    const out = assembleByFile({
      manifest: manifest({ [PLAN]: "completed" }), status: { [PLAN]: "completed" },
      working: new Map([[PLAN, at("chapter:gases", "# P")]]), published: new Map(),
    });
    expect(out.files.get(PLAN)!.text).toBe("# P");
    const pub = JSON.parse(out.files.get("alembic.json")!.text!);
    expect(pub.status).toBeUndefined();
    expect(pub.privateRepo).toBeUndefined();
    expect(out.publishedChapters.size).toBe(0);
    expect(pub.units).toEqual([]);
  });
});

describe("the Publish job under the visibility rule", () => {
  const status: Status = { [GUIDE]: "completed", [PLAN]: "completed", [MAP]: "completed", "practice/gases.md": "completed" };
  const files = () => ({
    "alembic.json": manifestText(status), [GUIDE]: "# Gases", [PLAN]: "# Concepts", [MAP]: "# Course map", "practice/gases.md": "# Practice",
    [KEY]: "ANSWERS", "private/files/notes.md": "secret notes",
  });

  it("from the dialog: planning pages publish; unticked and not-shown first-time files are held; recorded with visibility: 2", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    const out = await runPublish(input({ visibility: 2, shown: [GUIDE, PLAN, MAP], hold: [MAP] }), working(files()), pub, store);
    expect(out.status).toBe("committed");
    expect(pub.file(PLAN)).toBe("# Concepts"); // public, not listed
    expect(pub.file(GUIDE)).toBe("# Gases");
    expect(pub.file(MAP)).toBeUndefined(); // unticked
    expect(pub.file("practice/gases.md")).toBeUndefined(); // not shown in the dialog
    expect(pub.file(KEY)).toBeUndefined();
    expect(pub.file("private/files/notes.md")).toBeUndefined();
    const run = store.runs.get(id(1))!;
    expect(run.results).toMatchObject({ visibility: 2 });
    expect(((run.results as { held: string[] }).held).sort()).toEqual([MAP, "practice/gases.md"].sort());
    if (out.status === "committed") expect(out.held?.sort()).toEqual([MAP, "practice/gases.md"].sort());
  });

  it("adversarial: a hold list, a shown list or a removal list naming private paths never publishes them", async () => {
    const pub = new FakePublic();
    await runPublish(input({ visibility: 2, shown: [KEY, "private/files/notes.md", GUIDE], hold: [] }), working(files()), pub, new FakeStore());
    for (const p of pub.commits.flatMap((c) => [...c.files.keys()])) expect(p.startsWith("private/")).toBe(false);
  });

  it("without the dialog (an older client or a script): first-time planning pages are held, nothing recorded as visibility: 2", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    await runPublish(input(), working(files()), pub, store);
    expect(pub.file(PLAN)).toBeUndefined();
    expect(pub.file(MAP)).toBeUndefined();
    expect(pub.file(GUIDE)).toBe("# Gases");
    expect(pub.file("practice/gases.md")).toBe("# Practice");
    expect((store.runs.get(id(1))!.results as { visibility?: number }).visibility).toBeUndefined();
  });

  it("a run that stops records nothing (no visibility: 2 without a committed run)", async () => {
    const store = new FakeStore();
    const out = await runPublish(input({ role: "co-author" as never, visibility: 2, shown: [GUIDE] }), working(files()), new FakePublic(), store);
    expect(out.status).toBe("stopped");
    expect(store.runs.size).toBe(0);
  });

  it("a page linking to a private page or file is left out and the reason recorded; the rest publishes", async () => {
    const f = { ...files(), [GUIDE]: "# Gases\n\nSee [the key](../private/instructor/key.md).", [PLAN]: "![x](/private/files/exam.pdf)" };
    const pub = new FakePublic();
    const store = new FakeStore();
    const out = await runPublish(input({ visibility: 2, shown: [GUIDE, PLAN, MAP, "practice/gases.md"] }), working(f), pub, store);
    expect(pub.file(GUIDE)).toBeUndefined();
    expect(pub.file(PLAN)).toBeUndefined();
    expect(pub.file(MAP)).toBe("# Course map");
    expect(((store.runs.get(id(1))!.results as { linksPrivate: string[] }).linksPrivate).sort()).toEqual([GUIDE, PLAN].sort());
    if (out.status === "committed") expect(out.linksPrivate?.sort()).toEqual([GUIDE, PLAN].sort());
    // No private name or path is in anything published.
    for (const c of pub.commits) for (const t of c.files.values()) expect(t).not.toMatch(/private\//);
  });

  it("a published page that now links to private keeps its published version", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    await runPublish(input({ visibility: 2, shown: [GUIDE, PLAN, MAP, "practice/gases.md"] }), working(files()), pub, store);
    const f = { ...files(), [GUIDE]: "# Gases v2 [k](../private/instructor/key.md)" };
    await runPublish(input({ runId: id(2), visibility: 2, shown: [] }), working(f), pub, store);
    expect(pub.file(GUIDE)).toBe("# Gases");
  });
});

describe("the removal-only Publish (V5 \"take it off now\")", () => {
  const status: Status = { [GUIDE]: "completed", "practice/gases.md": "completed" };
  const base = () => ({ "alembic.json": manifestText(status), [GUIDE]: "# Gases", "practice/gases.md": "# Practice", "assets/gases/a.png": "png" });
  async function published() {
    const pub = new FakePublic();
    const store = new FakeStore();
    const out = await runPublish(input({ visibility: 2, shown: [GUIDE, "practice/gases.md", "assets/gases/a.png"] }), working(base()), pub, store);
    expect(out.status).toBe("committed");
    return { pub, store };
  }

  it("removes only the named public paths; never adds or changes anything; never records visibility: 2", async () => {
    const { pub, store } = await published();
    const manifestBefore = pub.file("alembic.json");
    // Since the last Publish: the guide changed, a new page was completed, the practice page withdrawn.
    const later = { ...base(), "alembic.json": manifestText({ ...status, "practice/gases.md": "withdrawn", "slides/gases.slides.md": "completed" } as Status), [GUIDE]: "# Gases v2", "slides/gases.slides.md": "# Slides" };
    const out = await runPublish(input({ runId: id(2), removeOnly: ["practice/gases.md"] }), working(later), pub, store);
    expect(out).toMatchObject({ status: "committed", removed: ["practice/gases.md"] });
    expect(pub.file("practice/gases.md")).toBeUndefined();
    expect(pub.file(GUIDE)).toBe("# Gases"); // not changed
    expect(pub.file("slides/gases.slides.md")).toBeUndefined(); // not added
    expect(pub.file("assets/gases/a.png")).toBe("png");
    expect(pub.file("alembic.json")).toBe(manifestBefore); // the public manifest as the last Publish left it
    const run = store.runs.get(id(2))!;
    expect((run.results as { visibility?: number }).visibility).toBeUndefined();
    expect(run.publicManifest).toEqual(JSON.parse(manifestBefore!));
    expect(store.files.map((f) => f.path)).not.toContain("practice/gases.md");
    expect(store.files.map((f) => f.path)).toContain(GUIDE);
  });

  it("ignores names that aren't public course files: private paths, Publish's own files, the owner's .github/, unknown paths", async () => {
    const { pub, store } = await published();
    const out = await runPublish(input({ runId: id(2), removeOnly: [KEY, "alembic.json", ".github/workflows/x.yml", ".alembic/build/x.mjs", "study-guide/none.md"] }), working(base()), pub, store);
    expect(out.status).toBe("stopped");
    expect(pub.file("alembic.json")).toBeDefined();
  });

  it("only the owner or deputy", async () => {
    const { pub, store } = await published();
    const out = await runPublish(input({ runId: id(2), role: "co-author" as never, removeOnly: [GUIDE] }), working(base()), pub, store);
    expect(out).toMatchObject({ status: "stopped" });
    expect(pub.file(GUIDE)).toBe("# Gases");
    const deputy = await runPublish(input({ runId: id(3), role: "deputy" as never, removeOnly: [GUIDE] }), working(base()), pub, store);
    expect(deputy).toMatchObject({ status: "committed", removed: [GUIDE] });
  });

  it("nothing published yet, or the public copy changed on GitHub: stops without changing anything", async () => {
    expect(await runPublish(input({ removeOnly: [GUIDE] }), working(base()), new FakePublic(), new FakeStore())).toMatchObject({ status: "stopped" });
    const { pub, store } = await published();
    await pub.push("README.md", "edited on GitHub");
    const n = pub.commits.length;
    expect(await runPublish(input({ runId: id(2), removeOnly: [GUIDE] }), working(base()), pub, store)).toMatchObject({ status: "stopped" });
    expect(pub.commits.length).toBe(n);
  });
});
