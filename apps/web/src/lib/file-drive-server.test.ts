/**
 * The file drive's server operation (docs/specs/v3/file-drive-v3.md) over a fake course: one queued change per
 * operation with its History line (D1); links that follow (D5); between Private and a public place, asked first and
 * never silently private (D6); who may (V5); traversal refused. GitHub and the database are fakes; the plan, the link
 * reading and the sync entry are the real ones.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const sha = (s: string) => createHash("sha1").update(s).digest("hex");
type Inserted = { files: Array<Record<string, unknown>>; summary?: string; kind?: string };
const state = {
  role: "owner", inserted: [] as Inserted[], files: new Map<string, string>(),
  /** The queued change's end, as the committer leaves its row. */
  landing: { status: "done", reason: null as string | null },
  /** Earlier changes still on their way: how many looks until they have landed. */
  earlierLooks: 0,
  /** The course's finished rows (for Bring them back): commit → payload/result. */
  doneRows: [] as Array<{ sha: string; payload: unknown; result: unknown }>,
  /** Trees by commit (Bring them back reads the one before the delete). */
  trees: new Map<string, Map<string, string>>(),
  calls: { github: 0, getBlob: 0, sql: 0, plannedAfterEarlier: false },
};

const fakeSql = {
  async query<T>(text: string, args?: unknown[]): Promise<{ rows: T[] }> {
    state.calls.sql++;
    if (text.includes("course_role_of")) return { rows: [{ r: state.role }] as T[] };
    if (text.includes("queue_insert")) { state.inserted.push({ ...(JSON.parse(String(args![3])) as Inserted), kind: String(args![1]) }); return { rows: [{ id: "w1" }] as T[] }; }
    if (text.includes("count(*)::int as n from public.write_queue")) { const n = state.earlierLooks > 0 ? 1 : 0; state.earlierLooks = Math.max(0, state.earlierLooks - 1); return { rows: [{ n }] as T[] }; }
    if (text.includes("jsonb_array_elements_text(case when jsonb_typeof(w.result->'commits')")) return { rows: state.doneRows.filter((r) => (args![1] as string[]).includes(r.sha)) as T[] };
    if (text.includes("from public.write_queue")) return { rows: [state.landing] as T[] };
    return { rows: [] };
  },
};
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));
const entriesOf = (m: Map<string, string>) => [...m].map(([path, t]) => ({ path, mode: "100644", type: "blob", sha: sha(t), size: t.length }));
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({
    owner: "o", name: "r",
    repo: { readFile: async (_h: string, p: string) => { state.calls.github++; return state.files.get(p) ?? null; } },
    client: {
      listTreeEntries: async (_c: unknown, ref: string) => {
        state.calls.github++;
        if (state.earlierLooks === 0) state.calls.plannedAfterEarlier = true;
        return { entries: entriesOf(state.trees.get(ref) ?? state.files), truncated: false };
      },
      getBlob: async (_c: unknown, s: string) => {
        state.calls.github++;
        state.calls.getBlob++;
        const t = [...state.files.values(), ...[...state.trees.values()].flatMap((m) => [...m.values()])].find((x) => sha(x) === s);
        if (t === undefined) throw new Error("no blob");
        return new TextEncoder().encode(t);
      },
      listCommits: async (_c: unknown, o: { sha: string }) => { state.calls.github++; return [{ sha: o.sha }, { sha: "parent1" }]; },
    },
  }),
  freshHead: async () => { state.calls.github++; return "head1"; },
  recordDocVersion: async (_p: string, _path: string, text: string) => createHash("sha256").update(text, "utf8").digest("hex"),
  textVersion: (text: string) => createHash("sha256").update(text, "utf8").digest("hex"),
}));

const { runDriveOp } = await import("./file-drive-server");

const MANIFEST = JSON.stringify({ schemaVersion: 3, packageId: "p", title: "Chem", addons: ["course-website"], terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "hw1", kind: "assignments", on: true }] }], currentTerm: "fall-2026" });
const PNG = "\u0089PNG\r\n\u001a\nxx";
const f = (path: string) => ({ kind: "file" as const, path, sha: sha(state.files.get(path)!) });

beforeEach(() => {
  state.role = "owner";
  state.inserted = [];
  state.landing = { status: "done", reason: null };
  state.earlierLooks = 0;
  state.doneRows = [];
  state.trees = new Map();
  state.calls = { github: 0, getBlob: 0, sql: 0, plannedAfterEarlier: false };
  state.files = new Map([
    ["alembic.json", MANIFEST],
    ["private/files/Exams/a.pdf", "%PDF a"],
    ["private/files/Exams/b.pdf", "%PDF b"],
    ["private/files/scan.png", PNG],
    ["private/instructor/notes.md", "# Notes\n\n[the exam](../files/Exams/a.pdf)\n"],
    ["assets/gases/fig.png", "fig bytes"],
    ["assets/gases/fig.png.about.json", "{\"title\":\"Fig\"}\n"],
    ["pages/gases.md", "# Gases\n\n![Boyle](../assets/gases/fig.png)\n"],
    ["current/fall-2026/files/hw1/hw1.pdf", "%PDF hw"],
  ]);
});

describe("[D1] [D5] one change per operation, links follow", () => {
  it("a folder moved into a new nested folder: ONE queued change, every file by blob, the private page's link rewritten, one History line", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [{ kind: "folder", path: "private/files/Exams" }], to: { place: "private", folder: "private/files/Archive/2025" } });
    expect(r).toMatchObject({ ok: true, pending: false });
    expect(state.inserted).toHaveLength(1);
    const row = state.inserted[0]!;
    expect(row.summary).toBe("Moved the folder “Exams” to Archive / 2025 (2 files); links updated in 1 page");
    expect(row.files.filter((x) => x.movedFrom).map((x) => [x.movedFrom, x.path])).toEqual([
      ["private/files/Exams/a.pdf", "private/files/Archive/2025/Exams/a.pdf"],
      ["private/files/Exams/b.pdf", "private/files/Archive/2025/Exams/b.pdf"],
    ]);
    const page = row.files.find((x) => x.path === "private/instructor/notes.md")!;
    expect(page.text).toBe("# Notes\n\n[the exam](../files/Archive/2025/Exams/a.pdf)\n");
    expect(page.baseVersion).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a picture renamed carries its description and its page's link, in one change", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "media", item: f("assets/gases/fig.png"), name: "boyle.png" });
    expect(r.ok).toBe(true);
    const row = state.inserted[0]!;
    expect(row.summary).toBe("Renamed “fig.png” to “boyle.png”; links updated in 1 page");
    expect(row.files.map((x) => x.path).sort()).toEqual(["assets/gases/boyle.png", "assets/gases/boyle.png.about.json", "pages/gases.md"]);
    expect(row.files.find((x) => x.path === "pages/gases.md")!.text).toBe("# Gases\n\n![Boyle](../assets/gases/boyle.png)\n");
  });

  it("[adversarial] a file a page uses is never deleted: the page is named, nothing is queued", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "private", items: [f("private/files/Exams/a.pdf")] });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/A page uses it: “.*”.*nothing was deleted/) });
    expect(state.inserted).toHaveLength(0);
    const ok = await runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "private", items: [f("private/files/Exams/b.pdf")] });
    expect(ok).toMatchObject({ ok: true, message: expect.stringMatching(/Deleted “b\.pdf” from Exams\..*History/) });
    expect(state.inserted[0]!.files).toEqual([{ path: "private/files/Exams/b.pdf", baseVersion: null, text: null, baseBlob: sha("%PDF b") }]);
  });
});

describe("[D6] between Private and a public place", () => {
  it("[adversarial] a picture a public page uses can't go into Private: the page is named, nothing asked or queued", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "media", items: [f("assets/gases/fig.png")], to: { place: "private", folder: "private/files" }, confirmed: true });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Public pages use it.*can't go into Private/) });
    expect(state.inserted).toHaveLength(0);
  });

  it("out of Private asks first, naming what becomes public; confirmed, it moves as one change", async () => {
    const op = { op: "move" as const, place: "private", items: [f("private/files/scan.png")], to: { place: "media", folder: "assets/gases" } };
    const ask = await runDriveOp("p", { id: "u", role: "owner" }, op);
    expect(ask.ok).toBe(false);
    expect(ask.ask?.title).toBe("Make “scan.png” public?");
    expect(ask.ask?.lines.join(" ")).toMatch(/public GitHub repository/);
    expect(state.inserted).toHaveLength(0);
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { ...op, confirmed: true });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/Public now/) });
    expect(state.inserted[0]!.summary).toBe("Moved “scan.png” from Private → Files to Pictures & media · gases");
  });

  it("[adversarial] a place takes only what it may hold: a PDF never into Pictures & media", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "media", folder: "assets" }, confirmed: true });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/pictures only/) });
  });

  it("into This semester's item folder only; never its root", async () => {
    expect((await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files" }, confirmed: true })).ok).toBe(false);
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files/hw1" }, confirmed: true });
    expect(r.ok).toBe(true);
    expect(state.inserted[0]!.files[0]).toMatchObject({ path: "current/fall-2026/files/hw1/b.pdf", movedFrom: "private/files/Exams/b.pdf" });
  });
});

describe("who may, and never outside a place", () => {
  it("[V5] a co-author can't move, rename or delete private files", async () => {
    state.role = "co-author";
    for (const op of [
      { op: "move" as const, place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "private", folder: "private/files" } },
      { op: "rename" as const, place: "private", item: f("private/files/Exams/b.pdf"), name: "c.pdf" },
      { op: "delete" as const, place: "private", items: [f("private/files/Exams/b.pdf")] },
    ]) expect((await runDriveOp("p", { id: "u", role: "co-author" }, op)).message).toMatch(/Only the owner or deputy/);
    expect(state.inserted).toHaveLength(0);
  });

  it("[adversarial] traversal, another place's file, an unknown place, a forged folder: refused, nothing queued", async () => {
    const bad = [
      { op: "move" as const, place: "private", items: [{ kind: "file" as const, path: "private/files/../instructor/notes.md", sha: sha(state.files.get("private/instructor/notes.md")!) }], to: { place: "private", folder: "private/files/X" } },
      { op: "move" as const, place: "private", items: [f("private/instructor/notes.md")], to: { place: "private", folder: "private/files/X" } },
      { op: "move" as const, place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "private", folder: "private/files/../../.github" } },
      { op: "move" as const, place: "nowhere", items: [f("private/files/Exams/b.pdf")], to: { place: "private", folder: "private/files" } },
      { op: "delete" as const, place: "media", items: [f("private/files/Exams/b.pdf")] },
      { op: "rename" as const, place: "private", item: f("private/files/Exams/b.pdf"), name: "../b.pdf" },
    ];
    for (const op of bad) expect((await runDriveOp("p", { id: "u", role: "owner" }, op)).ok, JSON.stringify(op)).toBe(false);
    expect(state.inserted).toHaveLength(0);
  });
});

describe("[2026-12-10 browser check] rename: the refusal said, the wait short, the plan made after earlier changes", () => {
  it("[item 6] a refusal says why, from the committer's own reason (result.reason), in words, never 'the course didn't take it'", async () => {
    state.landing = { status: "refused", reason: "private/files/Exams/b.pdf: the file to move is no longer there" };
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/b.pdf"), name: "c.pdf" });
    expect(r).toEqual({ ok: false, message: "Nothing was changed: “b.pdf” was moved or deleted meanwhile; look again, then try." });
    state.landing = { status: "refused", reason: null };
    const none = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/b.pdf"), name: "d.pdf" });
    expect(none.message).toMatch(/gave no reason/);
  });

  it("[item 6] an earlier change to the files still on its way lands first: the plan is made on the course as it will be", async () => {
    state.earlierLooks = 3;
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/b.pdf"), name: "c.pdf" });
    expect(r.ok).toBe(true);
    expect(state.calls.plannedAfterEarlier).toBe(true);
  });

  it("[item 6] speed, measured by calls: a rename reads the course once (head, its files, its settings), each page's links once per version; nothing more; it answers as soon as the change lands", async () => {
    for (let k = 0; k < 40; k++) state.files.set(`pages/p${k}.md`, `# Page ${k}\n\n[a link](../private/files/Exams/a.pdf)\n`);
    const t0 = Date.now();
    const first = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/b.pdf"), name: "c.pdf" });
    expect(first.ok).toBe(true);
    // freshHead + the tree + the settings + the pages' versions read once each (41 pages in all, read 8 at a time).
    expect(state.calls.getBlob).toBeLessThanOrEqual(42);
    expect(state.calls.github).toBeLessThanOrEqual(3 + 42);
    state.calls = { github: 0, getBlob: 0, sql: 0, plannedAfterEarlier: false };
    const second = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/a.pdf"), name: "a2.pdf" });
    expect(second.ok).toBe(true);
    // The pages didn't change: their links are remembered by version; only what the rewrite needs is read (the 40 pages
    // that link to a.pdf, to rewrite them).
    expect(state.calls.getBlob).toBeLessThanOrEqual(41);
    expect(state.calls.github - state.calls.getBlob).toBeLessThanOrEqual(3);
    // An unlinked file's rename: no page is read at all.
    state.calls = { github: 0, getBlob: 0, sql: 0, plannedAfterEarlier: false };
    await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/scan.png"), name: "scan2.png" });
    expect(state.calls.getBlob).toBe(0);
    expect(state.calls.github).toBe(3);
    // Answered as soon as the change landed (one look at the queue after it is queued), not after a fixed wait or a page render.
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it("[item 12] the ending left out is kept; the line says the name kept; links updated said once", async () => {
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/a.pdf"), name: "midterm" });
    expect(r.ok).toBe(true);
    expect(state.inserted[0]!.summary).toBe("Renamed “a.pdf” to “midterm.pdf”; links updated in 1 page");
    // The line names the name kept; the ending isn't said again in another sentence.
    expect(r.message).toMatch(/^Renamed “a\.pdf” to “midterm\.pdf”; links updated in 1 page\./);
    expect(r.message).not.toMatch(/Its ending stays/);
    expect(r.message.match(/links? (were )?updated/gi)).toHaveLength(1);
    const other = await runDriveOp("p", { id: "u", role: "owner" }, { op: "rename", place: "private", item: f("private/files/Exams/b.pdf"), name: "b.docx" });
    expect(other).toMatchObject({ ok: false, message: expect.stringMatching(/Keep its ending “\.pdf”/) });
  });

  it("[item 11] a folder moved where one of its name is: “Exams (2)”, said; never merged", async () => {
    state.files.set("private/files/Archive/Exams/old.pdf", "%PDF old");
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [{ kind: "folder", path: "private/files/Exams" }], to: { place: "private", folder: "private/files/Archive" } });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^Moved the folder “Exams” to Archive as “Exams \(2\)” \(2 files\); links updated in 1 page\. A folder or file there already had its name; folders are never merged\./) });
    expect(state.inserted[0]!.summary).toBe("Moved the folder “Exams” to Archive as “Exams (2)” (2 files); links updated in 1 page");
    expect(state.inserted[0]!.files.filter((x) => x.movedFrom).map((x) => x.path)).toEqual(["private/files/Archive/Exams (2)/a.pdf", "private/files/Archive/Exams (2)/b.pdf"]);
  });

  it("[item 12] the ask-first question: 'Will become public:', singular and plural right", async () => {
    const one = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/scan.png")], to: { place: "media", folder: "assets" } });
    expect(one.ask?.lines).toContain("Will become public: “scan.png”.");
    expect(one.ask?.lines.join(" ")).toMatch(/marks it “came out of Private”/);
    expect(one.ask?.lines.join(" ")).not.toMatch(/\bthem\b/);
    const toTerm = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/a.pdf"), f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files/hw1" } });
    // a.pdf is linked from a private page only: that page follows; the question names both, plural.
    expect(toTerm.ask?.lines.join(" ")).toMatch(/Will become public: “a\.pdf”, “b\.pdf”\..*marks them/);
    expect(toTerm.ask?.lines.join(" ")).toMatch(/students see them on the website while their item is on/);
    const back = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "term:fall-2026", items: [f("current/fall-2026/files/hw1/hw1.pdf")], to: { place: "private", folder: "private/files" } });
    expect(back.ask?.lines).toEqual(expect.arrayContaining(["Will become private: “hw1.pdf”.", "If it is on the website now, it leaves at your next Publish."]));
  });

  it("[item 12] a delete is asked first (before the confirm dialog): a page that uses it refuses it then; nothing is ever queued by asking", async () => {
    const used = await runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "private", items: [f("private/files/Exams/a.pdf")], check: true });
    expect(used).toMatchObject({ ok: false, message: expect.stringMatching(/A page uses it/) });
    const free = await runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "private", items: [f("private/files/Exams/b.pdf")], check: true });
    expect(free).toEqual({ ok: true, message: "" });
    expect(state.inserted).toHaveLength(0);
  });

  it("a change still on its way says so and hands the page its key to watch, with the words for when it lands", async () => {
    state.landing = { status: "processing", reason: null };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const p = runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "private", items: [f("private/files/Exams/b.pdf")] });
      await vi.advanceTimersByTimeAsync(16_000);
      const r = await p;
      expect(r).toMatchObject({ ok: true, pending: true, syncId: expect.stringMatching(/^sync:[0-9a-f-]{36}$/), done: expect.stringMatching(/^Deleted “b\.pdf” from Exams\./) });
      expect(r.message).toMatch(/^Deleting “b\.pdf”/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("[items 2, 3] Bring them back: one change, each file back, never twice", () => {
  const before = () => new Map([
    ["alembic.json", MANIFEST],
    ["private/files/Old/x.pdf", "%PDF x"],
    ["private/files/Old/y.pdf", "%PDF y"],
    ["private/files/z.pdf", "%PDF z-old"],
  ]);
  const deleteRow = (paths: string[], extra: Record<string, unknown> = {}) => ({
    sha: "c".repeat(40),
    payload: { files: paths.map((p) => ({ path: p, baseVersion: null, text: null, baseBlob: sha(before().get(p)!) })), summary: "Deleted 3 files from Private → Files", ...extra },
    result: { commits: ["c".repeat(40)], files: paths.map((p) => ({ path: p, outcome: "landed" })) },
  });

  it("a folder deleted with its files, and a file whose name is taken now: ONE restore change, each blob from the version before, “(2)” by restoreFrom; a file in the course now under another name is left as it is", async () => {
    state.trees.set("parent1", before());
    state.doneRows = [deleteRow(["private/files/Old/x.pdf", "private/files/Old/y.pdf", "private/files/z.pdf"])];
    state.files.set("private/files/z.pdf", "%PDF someone else's z");
    state.files.set("private/files/Renamed y.pdf", "%PDF y"); // y's bytes: in the course now under another name
    const { bringBack } = await import("./file-drive-server");
    const r = await bringBack("p", { id: "u", role: "owner" }, "c".repeat(40));
    expect(r).toMatchObject({ ok: true, pending: true, message: expect.stringMatching(/Bringing back 2 files….*“z\.pdf” is back as “z \(2\)\.pdf”.*“y\.pdf” is in the course already as “Renamed y\.pdf”, so it was left as it is\./) });
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]!.kind).toBe("restore");
    expect(state.inserted[0]!.files).toEqual([
      { path: "private/files/Old/x.pdf", baseVersion: null, text: null, blob: { sha: sha("%PDF x"), size: 6 }, baseBlob: null, restoreOf: "parent1" },
      { path: "private/files/z (2).pdf", baseVersion: null, text: null, blob: { sha: sha("%PDF z-old"), size: 10 }, baseBlob: null, restoreOf: "parent1", restoreFrom: "private/files/z.pdf" },
    ]);
  });

  it("[adversarial] a move or rename is never brought back (not a delete); only someone who may add files there; all back already is said", async () => {
    const { bringBack, driveDeletesByCommit } = await import("./file-drive-server");
    state.trees.set("parent1", before());
    // A move: the old place goes by movedFrom: not a delete, no button, nothing to bring back.
    state.doneRows = [{ sha: "c".repeat(40), payload: { files: [{ path: "private/files/New/x.pdf", movedFrom: "private/files/Old/x.pdf", text: null, baseVersion: null }] }, result: { commits: ["c".repeat(40)], files: [{ path: "private/files/New/x.pdf", outcome: "landed", movedFrom: "private/files/Old/x.pdf" }] } }];
    expect((await driveDeletesByCommit("p", ["c".repeat(40)])).size).toBe(0);
    expect((await bringBack("p", { id: "u", role: "owner" }, "c".repeat(40))).ok).toBe(false);
    // A compacted move (path only, the move in its result): still not a delete.
    state.doneRows = [{ sha: "c".repeat(40), payload: { files: [{ path: "private/files/New/x.pdf" }], compacted: { v: 1 } }, result: { commits: ["c".repeat(40)], files: [{ path: "private/files/New/x.pdf", outcome: "landed", movedFrom: "private/files/Old/x.pdf" }] } }];
    expect((await driveDeletesByCommit("p", ["c".repeat(40)])).size).toBe(0);
    state.doneRows = [deleteRow(["private/files/Old/x.pdf"])];
    // Whoever may add files there may bring them back (a co-author adds private files); someone who may not, can't.
    expect(await bringBack("p", { id: "u", role: "none" }, "c".repeat(40))).toMatchObject({ ok: false, message: expect.stringMatching(/can't change files in that place/) });
    expect(await bringBack("p", { id: "u", role: "co-author" }, "c".repeat(40))).toMatchObject({ ok: true });
    state.inserted = [];
    state.files.set("private/files/Old/x.pdf", "%PDF x");
    expect(await bringBack("p", { id: "u", role: "owner" }, "c".repeat(40))).toMatchObject({ ok: false, message: expect.stringMatching(/in the course already/) });
    expect(state.inserted).toHaveLength(0);
    expect((await bringBack("p", { id: "u", role: "owner" }, "not-a-sha")).ok).toBe(false);
  });
});

describe("[polish 2026-12-10] the server's words", () => {
  it("[1] a folder holding one file is named as the folder, never the file", async () => {
    state.files.set("private/files/Week 1/delta.txt", "delta");
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [{ kind: "folder", path: "private/files/Week 1" }], to: { place: "private", folder: "private/files/Exams" } });
    expect(r.ok).toBe(true);
    expect(state.inserted[0]!.summary).toBe("Moved the folder “Week 1” to Exams (1 file)");
    expect(r.message).not.toMatch(/delta/);
  });

  it("[4] ask-first: the way out it/them right; This semester's item by its title, never its id", async () => {
    const one = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files/hw1" } });
    expect(one.ask?.keep).toBe("Keep it where it is");
    expect(one.ask?.lines[0]).toMatch(/^Moving to This semester \(Fall 2026\) · Assignments makes it public/);
    const two = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/a.pdf"), f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files/hw1" } });
    expect(two.ask?.keep).toBe("Keep them where they are");
    const r = await runDriveOp("p", { id: "u", role: "owner" }, { op: "move", place: "private", items: [f("private/files/Exams/b.pdf")], to: { place: "term:fall-2026", folder: "current/fall-2026/files/hw1" }, confirmed: true });
    expect(state.inserted[0]!.summary).toBe("Moved “b.pdf” from Private → Files · Exams to This semester (Fall 2026) · Assignments");
    expect(r.ok).toBe(true);
  });

  it("[4] a delete of several files says them, plural, and the folder they were in", async () => {
    state.files.set("assets/gases/a.png", "a png");
    state.files.set("assets/gases/b.png", "b png");
    const two = await runDriveOp("p", { id: "u", role: "owner" }, { op: "delete", place: "media", items: [f("assets/gases/a.png"), f("assets/gases/b.png")] });
    expect(two.message).toMatch(/^Deleted 2 files from gases\. .*If they are on the website now, they leave it at your next Publish\./);
  });

  it("[9] a file deleted and added again with the same content: in the course again, never “moved or renamed since”", async () => {
    const { bringBack } = await import("./file-drive-server");
    state.trees.set("parent1", new Map([["alembic.json", MANIFEST], ["private/files/data5.csv", "1,2,3"], ["private/files/delta.txt", "delta"]]));
    state.doneRows = [{ sha: "c".repeat(40), payload: { files: ["private/files/data5.csv", "private/files/delta.txt"].map((p) => ({ path: p, baseVersion: null, text: null, baseBlob: sha(p.endsWith("csv") ? "1,2,3" : "delta") })) }, result: { commits: ["c".repeat(40)] } }];
    state.files.set("private/files/data5.csv", "1,2,3"); // added again, same content
    const r = await bringBack("p", { id: "u", role: "owner" }, "c".repeat(40));
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^Bringing back “delta\.txt”… “data5\.csv” is in the course again already, so it was left as it is\.$/) });
    expect(r.message).not.toMatch(/moved or renamed/);
  });
});
