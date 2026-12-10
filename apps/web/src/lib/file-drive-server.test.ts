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
type Inserted = { files: Array<Record<string, unknown>>; summary?: string };
const state = { role: "owner", inserted: [] as Inserted[], files: new Map<string, string>() };

const fakeSql = {
  async query<T>(text: string, args?: unknown[]): Promise<{ rows: T[] }> {
    if (text.includes("course_role_of")) return { rows: [{ r: state.role }] as T[] };
    if (text.includes("queue_insert")) { state.inserted.push(JSON.parse(String(args![3])) as Inserted); return { rows: [{ id: "w1" }] as T[] }; }
    if (text.includes("from public.write_queue")) return { rows: [{ status: "done", last_error: null }] as T[] };
    return { rows: [] };
  },
};
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({
    owner: "o", name: "r",
    repo: { readFile: async (_h: string, p: string) => state.files.get(p) ?? null },
    client: {
      listTreeEntries: async () => ({ entries: [...state.files].map(([path, t]) => ({ path, mode: "100644", type: "blob", sha: sha(t), size: t.length })), truncated: false }),
      getBlob: async (_c: unknown, s: string) => { const t = [...state.files.values()].find((x) => sha(x) === s); if (t === undefined) throw new Error("no blob"); return new TextEncoder().encode(t); },
    },
  }),
  freshHead: async () => "head1",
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
    expect(row.summary).toBe("Moved 2 files to Archive/2025; links updated in 1 page");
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
    expect(ok).toMatchObject({ ok: true, message: expect.stringMatching(/Deleted “b\.pdf” from Private → Files\..*History/) });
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
