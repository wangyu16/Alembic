/**
 * Hand a course to my computer and back (hand-out-v3; claims H.5, H.7–H.11): the bundle, the return's plan, its
 * changes landing through the real committer, the return step by step with fakes (repeats, refusals), and the
 * queued log entries appended in order exactly once.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Role } from "@alembic/package-contract";
import {
  appendQueued, appendToParts, batchChanges, computerForViewer, courseFolderOf, logPartsIn, NO_COURSE_FOLDER, plainChainProblems, plainLeftOut, previewHandBack, HANDOUT_MARKER, handoutMarker, planBundle, planHandBack, readHandoutMarker, runHandBack,
  versionTag, type AppendDeps, type HandBackDeps, type HandoutRow, type QueuedEntry,
} from "./handout";
import { ReleaseUnavailable, type LogEntry } from "./coursewerk-release";
import { processRow, type ChainEntry, type QueueRow, type QueueStore, type RowFile, type WorkingRepo } from "./course-committer";

const enc = (t: string) => new TextEncoder().encode(t);
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PNG2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 14]);
const UNITS = [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }];
const LOG1 = '{"seq":1}\n', LOG2 = '{"seq":2}\n';

/** The course as it was handed out (a working tree). */
function course(): Map<string, Uint8Array> {
  return new Map<string, Uint8Array>([
    ["alembic.json", enc(JSON.stringify({ schemaVersion: 3, title: "Chem", units: UNITS }))],
    ["study-guide/gases.md", enc("# Gases\n\nPV = nRT\n")],
    ["study-guide/atoms.md", enc("# Atoms\n")],
    ["practice/gases.md", enc("# Practice\n")],
    ["assets/gases/fig.png", PNG],
    ["README.md", enc("# Chem\n")],
    ["private/coursewerk/LOG.jsonl", enc(LOG1)],
    ["private/coursewerk/LOG.2.jsonl", enc(LOG2)],
    ["private/coursewerk/STEERING.json", enc('{"v":1}\n')],
    ["private/coursewerk/units/study-guide/gases.md.json", enc('{"u":1}\n')],
    ["private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json", enc('{"title":"Co-author book"}\n')],
    [".github/workflows/site.yml", enc("on: push\n")],
  ]);
}
const tree = (m: Map<string, Uint8Array>) => [...m].map(([path, bytes]) => ({ path, bytes }));
const handedOut = () => planBundle(tree(course()));
/** The folder as it comes back: the bundle (with its marker), changed by `edit`. */
function returned(edit: (m: Map<string, Uint8Array>) => void = () => {}): Map<string, Uint8Array> {
  const m = new Map(handedOut().files);
  m.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-chem-abc123", handoutId: "h1", title: "Chem", at: "2026-11-07T00:00:00Z" }));
  edit(m);
  return m;
}
const plan = (files: Map<string, Uint8Array>, late = false) => planHandBack({ files, packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: handedOut().tags, late });

describe("the bundle (H.5)", () => {
  it("holds the course at the hand-out version, records whole and source pointers, never GitHub's own files; each file's version is kept", () => {
    const b = handedOut();
    expect([...b.files.keys()]).toContain("private/coursewerk/LOG.2.jsonl");
    expect([...b.files.keys()]).toContain("private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json");
    expect([...b.files.keys()].some((p) => p.startsWith(".github/"))).toBe(false);
    expect(b.tags["study-guide/gases.md"]).toBe(`t:${sha("# Gases\n\nPV = nRT\n")}`);
    expect(b.tags["assets/gases/fig.png"]).toMatch(/^b:[0-9a-f]{40}$/);
    expect(b.logParts.map((p) => p.path)).toEqual(["private/coursewerk/LOG.jsonl", "private/coursewerk/LOG.2.jsonl"]);
    expect(b.log.records).toBe(2);
  });

  it("an uploaded SVG is a picture (by its blob), an editor's SVG is text", () => {
    expect(versionTag("assets/gases/a.svg", enc("<svg/>"))).toMatch(/^b:/);
    expect(versionTag("assets/gases/a.plot.svg", enc("<svg/>"))).toMatch(/^t:/);
  });

  it("the marker names the course and the hand-out; anything else isn't a marker", () => {
    expect(readHandoutMarker(returned())).toEqual({ course: "pkg-chem-abc123", handout: "h1", title: "Chem" });
    expect(readHandoutMarker(new Map([[HANDOUT_MARKER, enc('{"course":"x"}')]]))).toBeNull();
    expect(readHandoutMarker(new Map([[HANDOUT_MARKER, enc("not json")]]))).toBeNull();
  });
});

describe("planning a return (H.7, H.8, H.9)", () => {
  it("unchanged files write nothing; changed content goes against its hand-out version; records come from the computer", () => {
    const r = plan(returned((m) => {
      m.set("study-guide/gases.md", enc("# Gases\n\nPV = nRT (ideal)\n"));
      m.set("study-guide/atoms.md", enc("# Atoms\n\nNew.\n"));
      m.set("private/coursewerk/LOG.2.jsonl", enc(LOG2 + '{"seq":3}\n'));
      m.set("private/coursewerk/LOG.3.jsonl", enc('{"seq":4}\n'));
      m.set("assets/gases/fig.png", PNG2);
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.plan.changes.map((c) => [c.path, c]));
    expect(by["study-guide/gases.md"]).toMatchObject({ kind: "change", baseVersion: sha("# Gases\n\nPV = nRT\n") });
    expect(by["private/coursewerk/LOG.2.jsonl"]).toMatchObject({ kind: "change", baseVersion: sha(LOG2) });
    expect(by["private/coursewerk/LOG.3.jsonl"]).toMatchObject({ kind: "add", baseVersion: null });
    expect(by["assets/gases/fig.png"]!.bytes).toEqual(PNG2);
    expect(by["assets/gases/fig.png"]!.baseBlob).toBe(handedOut().tags["assets/gases/fig.png"]!.slice(2));
    expect(by["practice/gases.md"]).toBeUndefined();
    expect(by["alembic.json"]).toBeUndefined(); // the course's settings are never taken from a folder
    expect([...r.plan.returnedRecords.keys()].filter((p) => p.includes("LOG")).sort()).toEqual(["private/coursewerk/LOG.2.jsonl", "private/coursewerk/LOG.3.jsonl", "private/coursewerk/LOG.jsonl"]);
    expect([...r.plan.returnedRecords.keys()]).toContain("private/coursewerk/STEERING.json"); // the whole private records folder
    expect(r.plan.leftOut).toEqual([]); // the marker and the folder's own settings aren't listed as left out
  });

  it("a course file removed on the computer is removed (against its hand-out version); a chapter's part and a picture removed there are kept and named", () => {
    const r = plan(returned((m) => { m.delete("README.md"); m.delete("practice/gases.md"); m.delete("assets/gases/fig.png"); }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes).toContainEqual({ path: "README.md", kind: "delete", text: null, baseVersion: sha("# Chem\n") });
    expect(r.plan.keptParts).toEqual(["practice/gases.md"]);
    expect(r.plan.changes.some((c) => c.path === "assets/gases/fig.png")).toBe(false);
    expect(r.plan.keptPictures).toEqual(["assets/gases/fig.png"]);
  });

  it("record files missing on the computer are kept and named, never deleted (H.8); a missing log part refuses the return", () => {
    const r = plan(returned((m) => { m.delete("private/coursewerk/units/study-guide/gases.md.json"); m.delete("private/coursewerk/STEERING.json"); }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.keptRecords).toEqual(["private/coursewerk/STEERING.json", "private/coursewerk/units/study-guide/gases.md.json"]);
    expect(r.plan.changes.filter((c) => c.kind === "delete")).toEqual([]);
    const noPart = plan(returned((m) => m.delete("private/coursewerk/LOG.2.jsonl")));
    expect(noPart).toMatchObject({ ok: false, message: "The course's review history is incomplete in this folder:" });
  });

  it("a late return brings content only: records and the log are not taken, missing records don't matter (H.9)", () => {
    const r = plan(returned((m) => {
      m.set("study-guide/gases.md", enc("# Gases\n\nLater.\n"));
      m.set("private/coursewerk/LOG.2.jsonl", enc(LOG2 + '{"seq":3}\n'));
      m.delete("private/coursewerk/LOG.jsonl");
      m.set("private/coursewerk/STEERING.json", enc('{"v":2}\n'));
    }), true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes.map((c) => c.path)).toEqual(["study-guide/gases.md"]);
    expect(r.plan.recordsIgnored).toBeGreaterThan(0);
    expect(r.plan.returnedRecords.size).toBe(0);
  });

  it("files of a chapter the course doesn't list are left out and named; Alembic's own files are never taken", () => {
    const r = plan(returned((m) => {
      m.set("study-guide/bonds.md", enc("# Bonds\n"));
      m.set("alembic.json", enc(JSON.stringify({ title: "Hacked", units: [...UNITS, { slug: "bonds", title: "Bonds" }] })));
      m.set("private/sources/src_bbbbbbbbbbbbbbbbbbbbbbbbbb.json", enc("{}"));
      m.set(".github/workflows/evil.yml", enc("on: push\n"));
    }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes).toEqual([]);
    expect(r.plan.leftOut.map((x) => x.path)).toContain("study-guide/bonds.md");
    expect(r.plan.leftOut.map((x) => x.path)).toContain("private/sources/src_bbbbbbbbbbbbbbbbbbbbbbbbbb.json");
  });

  it("refuses a folder still in Coursewerk's working form (not handed back by Coursewerk), and the wrong folder", () => {
    expect(plan(returned((m) => m.set(".coursewerk-host.json", enc('{"host":"alembic","state":"imported"}'))))).toMatchObject({ ok: false });
    expect(plan(returned((m) => m.set(".coursewerk-host.json", enc('{"host":"alembic","state":"handed-back"}'))))).toMatchObject({ ok: true });
    // Many pages handed out, most of them missing: the wrong folder, nothing is removed.
    const big = new Map(course());
    for (let k = 0; k < 12; k++) big.set(`study-guide/atoms-extra-${k}.md`, enc(`# ${k}\n`));
    const tags = planBundle(tree(big)).tags;
    const r = planHandBack({ files: new Map([["alembic.json", enc(JSON.stringify({ title: "Chem", units: UNITS }))], ["study-guide/gases.md", enc("# Gases\n\nPV = nRT\n")], ["private/coursewerk/LOG.jsonl", enc(LOG1)], ["private/coursewerk/LOG.2.jsonl", enc(LOG2)]]), packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags, late: false });
    expect(r).toMatchObject({ ok: false, message: "This zip is missing most of the course:" });
  });
});

describe("the changes as queued changes", () => {
  it("content first, records after it and never with content, the log's parts last and together; large ones split", () => {
    const files: RowFile[] = [
      { path: "private/coursewerk/LOG.jsonl", baseVersion: null, text: "a" },
      { path: "study-guide/gases.md", baseVersion: null, text: "x".repeat(4000) },
      { path: "private/coursewerk/LOG.2.jsonl", baseVersion: null, text: "b" },
      { path: "practice/gases.md", baseVersion: null, text: "y".repeat(4000) },
      { path: "private/coursewerk/STEERING.json", baseVersion: null, text: "s" },
    ];
    const b = batchChanges(files, 5000);
    expect(b.map((x) => x.map((f) => f.path))).toEqual([
      ["practice/gases.md"], ["study-guide/gases.md"],
      ["private/coursewerk/STEERING.json", "private/coursewerk/LOG.jsonl", "private/coursewerk/LOG.2.jsonl"],
    ]);
  });

  it("appended log lines go onto the last part, then into new parts", () => {
    const out = appendToParts([{ path: "private/coursewerk/LOG.jsonl", text: "aa\n" }, { path: "private/coursewerk/LOG.2.jsonl", text: "bb\n" }], ["cc\n", "dd\n"], 7);
    expect(out).toEqual([
      { path: "private/coursewerk/LOG.2.jsonl", text: "bb\ncc\n", base: sha("bb\n") },
      { path: "private/coursewerk/LOG.3.jsonl", text: "dd\n", base: null },
    ]);
    expect(appendToParts([], ["x\n"])).toEqual([{ path: "private/coursewerk/LOG.jsonl", text: "x\n", base: null }]);
  });
});

/* ------------------------------------------------------------------ *
 * The changes landing through the real committer (H.7)
 * ------------------------------------------------------------------ */

class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
  headSha = "a".repeat(40);
  n = 0;
  constructor(files: Record<string, string>) { this.commits.set(this.headSha, new Map(Object.entries(files))); }
  async head() { return this.headSha; }
  async readFile(ref: string, path: string) { return this.commits.get(ref)?.get(path) ?? null; }
  async listPaths(ref: string) { return [...(this.commits.get(ref)?.keys() ?? [])]; }
  async treeAt(ref: string) { return new Map([...(this.commits.get(ref) ?? new Map<string, string>())].map(([p, t]) => [p, { sha: createHash("sha1").update(t).digest("hex"), mode: "100644" }])); }
  async recentCommits() { return []; }
  async commitChain(i: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }> }) {
    let files = new Map(this.commits.get(i.expectedHead)!);
    const shas: string[] = [];
    for (const s of i.steps) {
      files = new Map(files);
      for (const f of s.files) { if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } }
      const id = String(++this.n).padStart(40, "0");
      this.commits.set(id, files);
      shas.push(id);
    }
    this.headSha = shas.at(-1)!;
    return { commitShas: shas, head: this.headSha };
  }
  push(files: Record<string, string>) { void this.commitChain({ expectedHead: this.headSha, steps: [{ message: "x", files: Object.entries(files).map(([path, content]) => ({ path, content })) }] }); }
  at(path: string) { return this.commits.get(this.headSha)!.get(path) ?? null; }
}

function store(versions: Map<string, string>): QueueStore {
  return {
    acquire: async () => "1", next: async () => undefined, finish: async () => {}, roleOf: async () => "owner" as Role,
    baseText: async (_p, _path, v) => versions.get(v), changesetBlocked: async () => null,
  };
}
const row = (files: RowFile[]): QueueRow => ({ id: "r1", packageId: "pkg-chem-abc123", kind: "system", actorId: null, invokerId: null, attempts: 1, payload: { files, summary: "Brought back from Ana’s computer" } });

describe("a return's changes through the committer (H.7)", () => {
  const GUIDE = "# Gases\n\n## A\n\nOne.\n\n## B\n\nTwo.\n";
  const start = () => new Repo({ "study-guide/gases.md": GUIDE, "practice/gases.md": "# P\n", "private/coursewerk/LOG.jsonl": LOG1 });
  const versions = new Map([[sha(GUIDE), GUIDE], [sha("# P\n"), "# P\n"], [sha(LOG1), LOG1]]);

  it("changed only on the computer: lands; records from the computer land on the hand-out version", async () => {
    const repo = start();
    const r = await processRow(row([
      { path: "practice/gases.md", baseVersion: sha("# P\n"), text: "# P\n\nMore.\n" },
      { path: "private/coursewerk/LOG.jsonl", baseVersion: sha(LOG1), text: LOG1 + LOG2 },
    ]), store(versions), repo);
    expect(r.status).toBe("done");
    expect(repo.at("practice/gases.md")).toBe("# P\n\nMore.\n");
    expect(repo.at("private/coursewerk/LOG.jsonl")).toBe(LOG1 + LOG2);
  });

  it("changed in both places: the version rule (different sections combine; the same one keeps both)", async () => {
    const repo = start();
    repo.push({ "study-guide/gases.md": GUIDE.replace("One.", "One, edited in Alembic.") });
    const r = await processRow(row([{ path: "study-guide/gases.md", baseVersion: sha(GUIDE), text: GUIDE.replace("Two.", "Two, edited on the computer.") }]), store(versions), repo);
    expect(r.status).toBe("done");
    expect(repo.at("study-guide/gases.md")).toContain("One, edited in Alembic.");
    expect(repo.at("study-guide/gases.md")).toContain("Two, edited on the computer.");
    const same = start();
    same.push({ "study-guide/gases.md": GUIDE.replace("One.", "One (Alembic).") });
    const r2 = await processRow(row([{ path: "study-guide/gases.md", baseVersion: sha(GUIDE), text: GUIDE.replace("One.", "One (computer).") }]), store(versions), same);
    expect(r2.status).toBe("done");
    expect((r2 as { result: { files: Array<{ outcome: string }> } }).result.files[0]!.outcome).toBe("both-changed");
  });

  it("a record that changed in Alembic meanwhile refuses the records (never combined)", async () => {
    const repo = start();
    repo.push({ "private/coursewerk/LOG.jsonl": LOG1 + '{"tampered":1}\n' });
    const r = await processRow(row([{ path: "private/coursewerk/LOG.jsonl", baseVersion: sha(LOG1), text: LOG1 + LOG2 }]), store(versions), repo);
    expect(r.status).toBe("refused");
  });

  it("the same change again is a no-op (a second return of the same folder)", async () => {
    const repo = start();
    const files: RowFile[] = [{ path: "practice/gases.md", baseVersion: sha("# P\n"), text: "# P\n\nMore.\n" }];
    await processRow(row(files), store(versions), repo);
    const head = repo.headSha;
    const again = await processRow({ ...row(files), id: "r2" }, store(versions), repo);
    expect(again.status).toBe("done");
    expect(repo.headSha).toBe(head);
  });
});

/* ------------------------------------------------------------------ *
 * The return, step by step (H.10)
 * ------------------------------------------------------------------ */

function fakeDeps(over: Partial<HandBackDeps> = {}) {
  const b = handedOut();
  const h: HandoutRow = { id: "h1", packageId: "pkg-chem-abc123", state: "out", head: "a".repeat(40), at: "2026-11-01T00:00:00Z", tags: b.tags, logParts: b.logParts };
  const claims = new Map<string, { id: string; status: string; late: boolean; result?: unknown }>();
  const queue = new Map<string, { files: RowFile[]; summary: string; dependsOn: string | null }>();
  const calls = { refuse: [] as Array<{ status: string; message: string }>, staged: 0, figures: 0, bases: 0, checks: 0 };
  const deps: HandBackDeps = {
    handouts: async () => [h],
    course: async () => ({ units: UNITS, title: "Chem" }),
    begin: async (id, s) => {
      const k = `${id}:${s}`;
      const c = claims.get(k);
      if (c && (c.status === "landing" || c.status === "done")) return { ...c, repeat: true };
      const n = c ?? { id: `hb-${claims.size + 1}`, status: "checking", late: h.state !== "out" && h.state !== "returning" };
      n.status = "checking";
      claims.set(k, n);
      return { ...n, repeat: false };
    },
    earlierLog: async () => LOG1 + LOG2,
    chainCheck: async (returned, earlier) => {
      calls.checks++;
      const joined = logPartsIn(returned.keys()).map((p) => returned.get(p)!).join("");
      return joined.startsWith(earlier.slice(0, 5)) ? { ok: true, problems: [], records: 2, head: null } : { ok: false, problems: ["record 1 differs from the committed log (history rewritten)"], records: null, head: null };
    },
    storeFigure: async (_p, bytes) => { calls.figures++; return { sha: createHash("sha1").update(bytes).digest("hex"), size: bytes.length }; },
    rememberBase: async () => { calls.bases++; },
    enqueue: async (i) => { if (!queue.has(i.idem)) queue.set(i.idem, i); return `row:${i.idem}`; },
    staged: async (id, _rows, result) => { calls.staged++; for (const c of claims.values()) if (c.id === id) { c.status = "landing"; c.result = result; } },
    refuse: async (id, status, message) => { calls.refuse.push({ status, message }); for (const c of claims.values()) if (c.id === id) c.status = status; },
    ...over,
  };
  return { deps, h, queue, calls, claims };
}
const input = (files: Map<string, Uint8Array>, bundleSha = "f".repeat(64)) => ({ packageId: "pkg-chem-abc123", files, bundleSha, personName: "Ana" });

describe("runHandBack (H.10)", () => {
  it("checks the chain, queues the changes in order (each after the one before), and a second return of the same folder does nothing twice", async () => {
    const f = fakeDeps();
    const folder = returned((m) => { m.set("practice/gases.md", enc("# Practice\n\nMore.\n")); m.set("private/coursewerk/LOG.2.jsonl", enc(LOG2 + '{"seq":3}\n')); });
    const first = await runHandBack(input(folder), f.deps);
    expect(first).toMatchObject({ ok: true, repeat: false, status: "landing", late: false });
    expect(f.calls.checks).toBe(1);
    const rows = [...f.queue.values()];
    expect(rows.map((r) => r.files.map((x) => x.path))).toEqual([["practice/gases.md"], ["private/coursewerk/LOG.2.jsonl"]]);
    expect(rows[1]!.dependsOn).toBe(`row:${[...f.queue.keys()][0]}`);
    expect(rows[0]!.summary).toMatch(/^Brought back from Ana’s computer/);
    const again = await runHandBack(input(folder), f.deps);
    expect(again).toMatchObject({ ok: true, repeat: true });
    expect(f.queue.size).toBe(2);
    expect(f.calls.checks).toBe(1);
  });

  it("re-running a return that stopped half-way is a new attempt: new keys (the old attempt's changes are stopped by the database)", async () => {
    const f = fakeDeps();
    let fail = true;
    const enqueue = f.deps.enqueue;
    f.deps.enqueue = async (i) => { const id = await enqueue(i); if (fail && i.idem.endsWith(":0")) { fail = false; throw new Error("server stopped"); } return id; };
    const folder = returned((m) => { m.set("practice/gases.md", enc("# Practice\n\nMore.\n")); m.set("private/coursewerk/LOG.2.jsonl", enc(LOG2 + '{"seq":3}\n')); });
    await expect(runHandBack(input(folder), f.deps)).rejects.toThrow("server stopped");
    expect(f.calls.refuse.at(-1)?.status).toBe("failed");
    const first = [...f.queue.keys()];
    const r = await runHandBack(input(folder), f.deps);
    expect(r).toMatchObject({ ok: true });
    const second = [...f.queue.keys()].filter((k) => !first.includes(k));
    expect(second).toHaveLength(2);
    expect(second.every((k) => k.startsWith("handback:hb-1:"))).toBe(true);
  });

  it("a broken chain is refused with Coursewerk's problems, and nothing is queued", async () => {
    const f = fakeDeps();
    const r = await runHandBack(input(returned((m) => m.set("private/coursewerk/LOG.jsonl", enc('{"forged":1}\n')))), f.deps);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("review history was changed on the computer") });
    expect((r as { problems: string[] }).problems).toEqual(["The course's review history was changed on the computer, not only added to."]);
    expect(f.queue.size).toBe(0);
    expect(f.calls.refuse[0]!.status).toBe("refused");
  });

  it("without Coursewerk's check (no release) nothing comes in: it fails closed and can be tried again", async () => {
    const f = fakeDeps({ chainCheck: async () => { throw new ReleaseUnavailable("no release"); } });
    const r = await runHandBack(input(returned((m) => m.set("practice/gases.md", enc("# x\n")))), f.deps);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("can't be checked right now") });
    expect(f.queue.size).toBe(0);
    expect(f.calls.refuse[0]!.status).toBe("failed");
  });

  it("another course's folder is refused before anything is claimed; a late return skips the chain and raises the review", async () => {
    const f = fakeDeps();
    const other = returned((m) => m.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-other-xyz", handoutId: "h9", title: "Other", at: "x" })));
    expect(await runHandBack(input(other), f.deps)).toMatchObject({ ok: false, message: "This is the folder of another course, “Other”." });
    expect(f.claims.size).toBe(0);

    const late = fakeDeps();
    late.h.state = "taken-back";
    const reviewed: string[][] = [];
    late.deps.lateReview = async (p) => { reviewed.push(p); };
    const r = await runHandBack(input(returned((m) => { m.set("practice/gases.md", enc("# Later\n")); m.set("private/coursewerk/LOG.jsonl", enc("{}\n")); })), late.deps);
    expect(r).toMatchObject({ ok: true, late: true });
    expect(late.calls.checks).toBe(0);
    expect([...late.queue.values()].flatMap((q) => q.files.map((x) => x.path))).toEqual(["practice/gases.md"]);
    expect([...late.queue.values()][0]!.summary).toMatch(/^Edited elsewhere: brought back from Ana’s computer after it was taken back/);
    expect(reviewed).toEqual([["practice/gases.md"]]);
  });
});

/* ------------------------------------------------------------------ *
 * Queued log entries (H.11)
 * ------------------------------------------------------------------ */

function appendWorld(n: number) {
  const entries: Array<QueuedEntry & { appended: boolean }> = Array.from({ length: n }, (_, k) => ({ seq: k + 1, entry: { type: "revision", party: { role: "instructor", name: `P${k + 1}` }, payload: { k: k + 1 } }, appendRow: null, appended: false }));
  let log = LOG1;
  const rows = new Map<string, { status: "queued" | "done" | "refused"; files: RowFile[] }>();
  let attempts = 0;
  const built: LogEntry[][] = [];
  const deps: AppendDeps = {
    settle: async () => {
      for (const e of entries) {
        if (e.appended || !e.appendRow) continue;
        const r = rows.get(e.appendRow)!;
        if (r.status === "done") e.appended = true;
        else if (r.status === "refused") { e.appendRow = null; attempts++; }
      }
    },
    open: async () => ({ entries: entries.filter((e) => !e.appended).map(({ seq, entry, appendRow }) => ({ seq, entry, appendRow })), attempts }),
    logParts: async () => [{ path: "private/coursewerk/LOG.jsonl", text: log }],
    build: async (_log, es) => { built.push(es); return es.map((e) => `${JSON.stringify(e.payload)}\n`); },
    enqueue: async (i) => { if (!rows.has(i.idem)) rows.set(i.idem, { status: "queued", files: i.files }); return i.idem; },
    tie: async (from, to, row) => { let k = 0; for (const e of entries) if (e.seq >= from && e.seq <= to && !e.appended && !e.appendRow) { e.appendRow = row; k++; } return k; },
  };
  /** The committer: the row lands only on the log it was built from. */
  const land = () => {
    for (const r of rows.values()) {
      if (r.status !== "queued") continue;
      const f = r.files[0]!;
      if ((f.baseVersion ?? null) === sha(log)) { log = f.text!; r.status = "done"; } else r.status = "refused";
    }
  };
  return { deps, entries, rows, land, built, get log() { return log; }, setLog: (t: string) => { log = t; } };
}

describe("queued log entries appended after the computer's, in order, exactly once (H.11)", () => {
  it("in order; a run while the change waits queues nothing more; once landed they're marked and nothing is appended again", async () => {
    const w = appendWorld(3);
    expect(await appendQueued("h1", w.deps)).toBe("queued");
    expect(await appendQueued("h1", w.deps)).toBe("waiting");
    expect(w.rows.size).toBe(1);
    w.land();
    expect(await appendQueued("h1", w.deps)).toBe("done");
    expect(w.log).toBe(`${LOG1}{"k":1}\n{"k":2}\n{"k":3}\n`);
    expect(await appendQueued("h1", w.deps)).toBe("done");
    expect(w.log).toBe(`${LOG1}{"k":1}\n{"k":2}\n{"k":3}\n`);
  });

  it("a change refused because the log moved is untied and tried again on the new log; still once each", async () => {
    const w = appendWorld(2);
    await appendQueued("h1", w.deps);
    w.setLog(LOG1 + LOG2); // the computer's entries landed after the change was built
    w.land();
    expect([...w.rows.values()][0]!.status).toBe("refused");
    expect(await appendQueued("h1", w.deps)).toBe("queued");
    expect(w.rows.size).toBe(2); // a new key for the new try
    w.land();
    expect(await appendQueued("h1", w.deps)).toBe("done");
    expect(w.log).toBe(`${LOG1}${LOG2}{"k":1}\n{"k":2}\n`);
  });

  it("two runs at once (web and worker) queue the same change", async () => {
    const w = appendWorld(2);
    await Promise.all([appendQueued("h1", w.deps), appendQueued("h1", w.deps)]);
    expect(w.rows.size).toBe(1);
    w.land();
    await appendQueued("h1", w.deps);
    expect(w.log).toBe(`${LOG1}{"k":1}\n{"k":2}\n`);
  });
});

describe("audit round 1 fixes", () => {
  it("the summary before anything changes: nothing claimed or queued; a folder brought back before says so", async () => {
    const f = fakeDeps();
    const folder = returned((m) => { m.set("practice/gases.md", enc("# Practice\n\nMore.\n")); m.set("private/coursewerk/LOG.2.jsonl", enc(LOG2 + '{"seq":3}\n')); });
    const p = await previewHandBack(input(folder), f.deps);
    expect(p).toMatchObject({ ok: true, late: false, repeat: false, summary: { changed: 1, records: 1 } });
    expect(f.claims.size).toBe(0);
    expect(f.queue.size).toBe(0);
    expect(f.calls.checks).toBe(1);
    f.deps.known = async () => "done";
    expect(await previewHandBack(input(folder), f.deps)).toMatchObject({ ok: true, repeat: true });
  });

  it("Coursewerk's problems reach the owner as a few plain outcomes, never a file name or a hash", () => {
    const plain = plainChainProblems(["the log lost 2 record(s) since the last commit", "record 3 differs from the committed log (history rewritten)", "private/coursewerk/LOG.jsonl is missing: there is no decision log to check", "weird"]);
    expect(plain).toHaveLength(3);
    expect(plain.join(" ")).not.toMatch(/LOG|record \d|hash/);
  });

  it("the same zip while its first check still runs is told to wait, not answered as a failure", async () => {
    const f = fakeDeps();
    f.deps.begin = async () => ({ id: "hb-1", status: "checking", late: false, repeat: true });
    expect(await runHandBack(input(returned()), f.deps)).toMatchObject({ ok: false, message: expect.stringContaining("still being checked") });
  });

  it("taken back while staging: what was queued is reported stopped", async () => {
    const f = fakeDeps();
    f.deps.staged = async () => false;
    const r = await runHandBack(input(returned((m) => m.set("practice/gases.md", enc("# P2\n")))), f.deps);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("taken back") });
  });
});

describe("audit round 2 fixes", () => {
  it("an entry Coursewerk won't write is set aside with its reason; the others are appended in order, and nothing blocks", async () => {
    const w = appendWorld(3);
    const aside: Array<{ seq: number; reason: string }> = [];
    const build = w.deps.build;
    w.deps.build = async (log, es) => { if (es.some((e) => (e.payload as { k: number }).k === 2)) throw new Error("the log entries can't be written: unknown log record type"); return build(log, es); };
    const open = w.deps.open;
    w.deps.open = async () => { const o = await open(); return { ...o, entries: o.entries.filter((e) => !aside.some((a) => a.seq === e.seq)) }; };
    w.deps.setAside = async (seq, reason) => { aside.push({ seq, reason }); };
    expect(await appendQueued("h1", w.deps)).toBe("queued");
    expect(aside).toEqual([{ seq: 2, reason: expect.stringContaining("can't be written") }]);
    w.land();
    expect(await appendQueued("h1", w.deps)).toBe("done");
    expect(w.log).toBe(`${LOG1}{"k":1}\n{"k":3}\n`);
  });

  it("a staging that takes long keeps its attempt alive (touched after each picture and each queued change); stops pass the attempt", async () => {
    const f = fakeDeps();
    const touched: number[] = [];
    const refused: Array<number | undefined> = [];
    f.deps.begin = async () => ({ id: "hb-1", status: "checking", late: false, repeat: false, attempt: 3 });
    f.deps.touch = async (_id, a) => { touched.push(a); };
    f.deps.staged = async (_id, _r, _res, a) => { refused.push(a); return true; };
    await runHandBack(input(returned((m) => { m.set("assets/gases/fig.png", PNG2); m.set("practice/gases.md", enc("# P2\n")); })), f.deps);
    expect(touched.length).toBeGreaterThanOrEqual(2);
    expect(touched.every((a) => a === 3)).toBe(true);
    expect(refused).toEqual([3]);
    expect([...f.queue.keys()].every((k) => k.startsWith("handback:hb-1:3:"))).toBe(true);
  });
});

describe("blind round H fixes", () => {
  it("the summary names pages by title (never a path), flags pages also changed here, and notes changed settings", async () => {
    const f = fakeDeps();
    f.deps.changedSince = async () => new Set(["study-guide/gases.md"]);
    const folder = returned((m) => {
      m.set("study-guide/gases.md", enc("# Gases\n\nPV = nRT (computer)\n"));
      m.set("practice/gases.md", enc("# Practice 2\n"));
      m.set("alembic.json", enc(JSON.stringify({ schemaVersion: 3, title: "Renamed", units: [{ slug: "gases", title: "Gas laws" }] })));
    });
    const p = await previewHandBack(input(folder), f.deps);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const pages = p.summary["pages"] as Array<{ title: string; both: boolean }>;
    expect(pages.map((x) => x.title).join(" ")).not.toMatch(/\.md|\//);
    expect(pages.find((x) => x.both)).toBeTruthy();
    expect(p.summary["bothCount"]).toBe(1);
    expect(p.summary["settingsChanged"]).toBe(true);
    // A settings file removed (the marker still there) is noted too, never a refusal.
    const gone = await previewHandBack(input(returned((m) => m.delete("alembic.json"))), f.deps);
    expect(gone).toMatchObject({ ok: true, summary: { settingsChanged: true } });
  });

  it("another course's folder is named; the queued changes say where the version came from and what History says if it's kept aside", async () => {
    const f = fakeDeps();
    const other = returned((m) => m.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-other-xyz", handoutId: "h9", title: "Organic Chemistry", at: "x" })));
    expect(await runHandBack(input(other), f.deps)).toMatchObject({ ok: false, message: "This is the folder of another course, “Organic Chemistry”." });
    const seen: Array<{ keptSummary?: string; fromComputer?: string }> = [];
    const enqueue = f.deps.enqueue;
    f.deps.enqueue = async (i) => { seen.push(i); return enqueue(i); };
    await runHandBack(input(returned((m) => m.set("practice/gases.md", enc("# P2\n")))), f.deps);
    expect(seen[0]).toMatchObject({ fromComputer: "Ana’s computer", keptSummary: "The version from Ana’s computer is kept beside this one: choose in Needs you" });
  });
});

describe("blind round H2 fixes", () => {
  it("the zip exactly as downloaded (course folder beside the sources folder) comes back; the sources folder is left alone", async () => {
    const f = fakeDeps();
    const download = new Map<string, Uint8Array>();
    for (const [p, b] of returned((m) => m.set("practice/gases.md", enc("# Practice 2\n")))) download.set(`chem/${p}`, b);
    download.set("chem - my sources/Textbook.pdf", enc("%PDF-1.4\n"));
    const p = await previewHandBack(input(download), f.deps);
    expect(p).toMatchObject({ ok: true, summary: { changed: 1, sourcesFolderIgnored: true } });
    expect(await runHandBack(input(download), f.deps)).toMatchObject({ ok: true });
    expect([...f.queue.values()].flatMap((q) => q.files.map((x) => x.path))).toEqual(["practice/gases.md"]);
  });

  it("no course folder, or two: one plain sentence, no file names", () => {
    const none = planHandBack({ files: new Map([["notes/a.md", enc("x")]]), packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: handedOut().tags, late: false });
    expect(none).toEqual({ ok: false, message: NO_COURSE_FOLDER, problems: [] });
    expect(NO_COURSE_FOLDER).not.toMatch(/alembic\.json|:$/);
    const two = new Map<string, Uint8Array>([["a/alembic.json", enc("{}")], ["b/alembic.json", enc("{}")]]);
    expect(courseFolderOf(two)).toBeNull();
  });

  it("left out, in plain words: a chapter the course doesn't have is told once with what to do; no paths", () => {
    const t = plainLeftOut([
      { path: "study-guide/extra.md", why: 'belongs to a chapter "extra" the course doesn\'t list' },
      { path: "practice/extra.md", why: 'belongs to a chapter "extra" the course doesn\'t list' },
      { path: "assets/gases/huge.png", why: "larger than 4 MB" },
    ], UNITS);
    expect(t[0]).toBe("2 pages for a chapter called “extra” that this course doesn't have were left out: add the chapter in Alembic first, then bring it back.");
    expect(plainLeftOut([{ path: "study-guide/chapter-nine.md", why: 'belongs to a chapter "chapter-nine" the course doesn\'t list' }], UNITS)[0])
      .toBe("A page for a chapter called “chapter nine” that this course doesn't have was left out: add the chapter in Alembic first, then bring it back.");
    expect(t[1]).toBe("“huge.png” was left out: larger than 4 MB.");
    expect(t.join(" ")).not.toMatch(/study-guide\/|practice\//);
  });

  it("the owner reads \"your computer\", everyone else the owner's name (decided at display time)", () => {
    const payload = { computer: "Ana’s computer", computerOwner: "u-owner" };
    const text = "The version from Ana’s computer met a change made here in Alembic.";
    expect(computerForViewer(text, payload, "u-owner")).toBe("The version from your computer met a change made here in Alembic.");
    expect(computerForViewer(text, payload, "u-deputy")).toBe(text);
    expect(computerForViewer(text, null, "u-owner")).toBe(text);
  });
});
