/**
 * The course's details in Course options (owner 2026-11-26): fields from the course's site type definition, checked
 * against it, saved as one course operation (one commit of alembic.json) with a History line naming them; details
 * and options this build doesn't know are kept. Claims CD.1–CD.5.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, SITE_TYPES, type Role, type SiteType } from "@alembic/package-contract";
import { checkCourseDetails, cleanDetail, detailFields, detailsChangedLine } from "./course-details";
import { applyCourseOp, parseCourseOp } from "./course-ops";
import { historyOf } from "./history";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const def = SITE_TYPES.get(DEFAULT_SITE_TYPE)!.definition;
const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-details", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-11-26T00:00:00Z", units: [], ...extra }, null, 2)}\n`;

describe("the fields come from the course's type definition (CD.1)", () => {
  it("[CD.1] one field per detail the type declares, in its order, with its label, kind and limit, pre-filled from the settings", () => {
    const fields = detailFields(def, { description: "An open course.", "later-detail": "kept" });
    expect(fields.map((f) => f.id)).toEqual((def.details ?? []).map((d) => d.id));
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) {
      const d = def.details!.find((x) => x.id === f.id)!;
      expect({ label: f.label, type: f.type, max: f.max }).toEqual({ label: d.label, type: d.type, max: d.max });
    }
    expect(fields.find((f) => f.id === "description")!.value).toBe("An open course.");
    expect(fields.filter((f) => f.id !== "description").every((f) => f.value === "")).toBe(true);
    // A detail the type doesn't declare is never a field.
    expect(fields.some((f) => f.id === "later-detail")).toBe(false);
  });
  it("[CD.1] a type of its own (other ids, labels, a web address) gets exactly its fields; a type with none, none", () => {
    const own = { ...def, details: [{ id: "homepage", label: "Home page", type: "url", max: 300 }, { id: "blurb", label: "Blurb", type: "text", max: 50 }] } as SiteType;
    expect(detailFields(own, {}).map((f) => [f.id, f.label, f.type, f.max])).toEqual([["homepage", "Home page", "url", 300], ["blurb", "Blurb", "text", 50]]);
    expect(detailFields({ ...def, details: undefined } as SiteType, { description: "x" })).toEqual([]);
    expect(detailFields(undefined, { description: "x" })).toEqual([]);
  });
});

describe("what was typed is checked against the definition (CD.2)", () => {
  const max = def.details!.find((d) => d.id === "description")!.max;
  it("[CD.2] each field's limit (after line endings are made plain), its kind, and no control characters; nothing is cut silently", () => {
    const over = checkCourseDetails(def, { description: "x".repeat(max + 1) }, {});
    expect(over.ok).toBe(false);
    expect(!over.ok && over.problems[0]!.message).toBe(`Description is ${(max + 1).toLocaleString("en-US")} characters; it can be at most ${max.toLocaleString("en-US")}.`);
    // Exactly at the limit, with Windows line endings counted as one character each.
    const lines = `${"a".repeat(max / 2 - 1)}\r\n${"b".repeat(max / 2)}`;
    const at = checkCourseDetails(def, { description: lines }, {});
    expect(at).toEqual({ ok: true, changed: { description: lines.replace("\r\n", "\n") } });
    expect(checkCourseDetails(def, { audience: "first-year\u0007 students" }, {}).ok).toBe(false);
    expect(checkCourseDetails(def, { description: "right\u202eleft" }, {}).ok).toBe(false);
    const own = { ...def, details: [{ id: "homepage", label: "Home page", type: "url", max: 300 }] } as SiteType;
    expect(checkCourseDetails(own, { homepage: "http://example.org" }, {}).ok).toBe(false);
    expect(checkCourseDetails(own, { homepage: "javascript:alert(1)" }, {}).ok).toBe(false);
    expect(checkCourseDetails(own, { homepage: "https://example.org/a" }, {})).toEqual({ ok: true, changed: { homepage: "https://example.org/a" } });
  });
  it("[CD.2] a text keeps its line breaks; a line is one line; only what differs from what the form was filled with is sent; unknown ids are ignored", () => {
    expect(cleanDetail("text", "  One.\r\n\r\nTwo.  \n")).toBe("One.\n\nTwo.");
    expect(cleanDetail("line", " first-year \n students ")).toBe("first-year students");
    const r = checkCourseDetails(def, { description: "New.", audience: "Same", subject: "", "no-such": "x" }, { description: "Old.", audience: "Same", subject: "Chemistry" });
    expect(r).toEqual({ ok: true, changed: { description: "New.", subject: "" } });
    expect(checkCourseDetails(def, { description: " Old. " }, { description: "Old." })).toEqual({ ok: true, changed: {} });
    // A value already over the limit that wasn't touched isn't refused (it isn't sent).
    expect(checkCourseDetails(def, { description: "x".repeat(max + 5) }, { description: "x".repeat(max + 5) })).toEqual({ ok: true, changed: {} });
  });
});

describe("the save is one course operation (CD.3, CD.4)", () => {
  const unknown = { options: { editReturnsToDraft: true, laterOption: { a: [1, 2] } }, details: { description: "Old.", "later-detail": "from a newer type" } };
  it("[CD.3] only alembic.json is written; the named details change, an emptied one goes, every other detail and option is kept; History's line names them", () => {
    const op = parseCourseOp({ op: "setCourseDetails", details: { description: "An open general chemistry course.", audience: "First-year students" } }, def)!;
    const r = applyCourseOp(manifest(unknown), new Set(["alembic.json"]), op, () => "doc-x");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    const m = JSON.parse((r.writes[0] as { content: string }).content);
    expect(m.details).toEqual({ description: "An open general chemistry course.", audience: "First-year students", "later-detail": "from a newer type" });
    expect(m.options).toEqual(unknown.options);
    expect(m.title).toBe("Chem");
    expect(r.summary).toBe("Course details updated (description, who it's for)");
    const removed = applyCourseOp(manifest(unknown), new Set(["alembic.json"]), { op: "setCourseDetails", details: { description: "" } }, () => "doc-x");
    expect(removed.ok && JSON.parse((removed.writes[0] as { content: string }).content).details).toEqual({ "later-detail": "from a newer type" });
    expect(removed.ok && removed.summary).toBe("Course details updated (description)");
  });
  it("[CD.3] nothing that would change is refused (no empty commit); a rename still reads as before, now in words", () => {
    expect(applyCourseOp(manifest(unknown), new Set(["alembic.json"]), { op: "setCourseDetails", details: { description: "Old." } }, () => "doc-x"))
      .toEqual({ ok: false, reason: "the course details are already as given" });
    const renamed = applyCourseOp(manifest(), new Set(["alembic.json"]), { op: "setCourseDetails", title: "General Chemistry" }, () => "doc-x");
    expect(renamed.ok && renamed.summary).toBe("Renamed the course to “General Chemistry”");
    expect(detailsChangedLine(def, ["subject", "level"])).toBe("Course details updated (subject, level)");
  });
  it("[CD.3] a detail the course's type doesn't declare is refused, whatever the client sent", () => {
    expect(parseCourseOp({ op: "setCourseDetails", details: { discipline: "chemistry" } }, def)).toBeNull();
    expect(applyCourseOp(manifest(), new Set(["alembic.json"]), { op: "setCourseDetails", details: { discipline: "chemistry" } }, () => "doc-x"))
      .toEqual({ ok: false, reason: "this course type doesn't have that detail" });
  });
});

/* In the committer: one commit, its first line History's, and only the owner or deputy. */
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
  add(id: string, actor: string, op: unknown) { this.rows.push({ id, packageId: "pkg-details", kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op }, attempts: 0, status: "queued" }); }
}

describe("in the committer (CD.4)", () => {
  it("[CD.4] the owner's or deputy's save: one commit of alembic.json alone; History reads the line it wrote; other details and options untouched", async () => {
    for (const who of ["owner", "deputy"]) {
      const repo = new Repo({ "alembic.json": manifest({ details: { "later-detail": "x" }, options: { laterOption: true } }), "study-guide/gases.md": "# Gases\n" });
      const q = new Queue();
      q.add("d1", who, { op: "setCourseDetails", details: { description: "An open course.\n\nFor everyone." } });
      await drainCourse("pkg-details", "w", q, repo);
      expect(q.rows[0]!.status).toBe("done");
      expect(repo.chains).toEqual([["alembic.json"]]);
      const m = JSON.parse(repo.file("alembic.json")!);
      expect(m.details).toEqual({ "later-detail": "x", description: "An open course.\n\nFor everyone." });
      expect(m.options).toEqual({ laterOption: true });
      expect(repo.file("study-guide/gases.md")).toBe("# Gases\n");
      expect((q.rows[0]!.result as { summary: string }).summary).toBe("Course details updated (description)");
      const [entry] = historyOf([{ sha: "c1", message: repo.messages[0]!, date: "2026-11-26T00:00:00Z" }], new Set(["c1"]), () => "Yu Wang");
      expect(entry!.summary).toBe("Course details updated (description)");
      expect(entry!.who).toEqual({ kind: "member", name: "Yu Wang" });
    }
  });
  it("[CD.4] a co-author can't change the details; nothing is written", async () => {
    const repo = new Repo({ "alembic.json": manifest() });
    const q = new Queue();
    q.add("d1", "co", { op: "setCourseDetails", details: { description: "Mine." } });
    await drainCourse("pkg-details", "w", q, repo);
    expect(q.rows[0]!.status).toBe("refused");
    expect(repo.chains).toEqual([]);
  });
  it("[CD.4] the same details twice: the second is refused with a plain reason, no second commit", async () => {
    const repo = new Repo({ "alembic.json": manifest() });
    const q = new Queue();
    q.add("d1", "owner", { op: "setCourseDetails", details: { subject: "Chemistry" } });
    q.add("d2", "owner", { op: "setCourseDetails", details: { subject: "Chemistry" } });
    await drainCourse("pkg-details", "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "refused"]);
    expect(repo.chains.length).toBe(1);
  });
});

describe("the details go public at Publish, and nothing private with them (CD.5)", () => {
  it("[CD.5] the public settings Publish writes (what Discover, the course page and the website read) carry the details as saved; never the options, statuses or add-on data", async () => {
    const { toPublicManifest, WorkingManifestV3Schema } = await import("@alembic/package-contract");
    const working = WorkingManifestV3Schema.parse(JSON.parse(manifest({
      details: { description: "An open course.\n\nFor everyone.", subject: "Chemistry" },
      options: { editReturnsToDraft: true, laterOption: "x" }, status: { "study-guide/gases.md": "completed" },
      privateRepo: { owner: "o", name: "chem-working" },
    })));
    const pub = toPublicManifest(working, new Set());
    expect(pub.details).toEqual({ description: "An open course.\n\nFor everyone.", subject: "Chemistry" });
    expect(JSON.stringify(pub)).not.toMatch(/options|laterOption|status|chem-working|privateRepo/);
  });
});
