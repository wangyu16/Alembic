/**
 * Bring in a course from my computer (design §7.5a), end to end without GitHub or a database: a small course made
 * from the site type's own starting files is zipped, checked and made through the one creation path, with the
 * history "Brought in from <name>'s computer on <date>"; the pages the computer marked completed are only offered.
 * A course that can't be brought in lists every problem, and nothing is made.
 */
import { GitHubError } from "@alembic/github-bridge";
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { zipSync, type Zippable } from "fflate";
import { createCourseRepoV3, ReleaseUnavailable, type ChainCheck, type CourseRepoDeps, type FirstFile } from "@alembic/package-ops";
import { bringInCourse, bringInDate, bringInMessage, type BringInDeps } from "./bring-in";

const enc = (t: string) => new TextEncoder().encode(t);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

/** A small course as a computer would hold it: the site type's starting files for two chapters, a picture, statuses. */
async function fixtureCourse(): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const capture: CourseRepoDeps = {
    generateFromTemplate: async () => ({ owner: "o", repo: "r" }),
    waitForHead: async () => "b",
    commit: async (_c, i) => { for (const f of i.files) files.set(f.path, "content" in f ? enc(f.content) : f.bytes); return "h"; },
  };
  await createCourseRepoV3({ title: "Bring-in test", owner: "o", templateOwner: "o", privateTemplate: "t", license: "CC-BY-4.0", chapters: ["Atoms", "Gases"], startParts: true }, capture);
  // The computer kept statuses in the course's settings: one page completed (offered, never applied).
  const m = JSON.parse(new TextDecoder().decode(files.get("alembic.json"))) as Record<string, unknown>;
  files.set("alembic.json", enc(JSON.stringify({ ...m, status: { "study-guide/atoms.md": "completed", "study-guide/nope.md": "completed" } })));
  files.set("assets/atoms/fig.png", PNG);
  return files;
}

function zipFolder(files: Map<string, Uint8Array>, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const z: Zippable = {};
  for (const [p, b] of files) z[`Bring-in test/${p}`] = b;
  for (const [p, b] of Object.entries(extra)) z[`Bring-in test/${p}`] = b;
  return zipSync(z);
}

function fakeDeps() {
  const committed: { message?: string; files: FirstFile[] } = { files: [] };
  const repo: CourseRepoDeps = {
    generateFromTemplate: vi.fn(async (i: { owner: string; name: string }) => ({ owner: i.owner, repo: i.name })),
    waitForHead: vi.fn(async () => "base0"),
    commit: vi.fn(async (_c, i) => { committed.message = i.message; committed.files = i.files; return "head1"; }),
  };
  const deps = {
    maker: vi.fn(async () => ({ ok: true as const, place: { owner: "fishdream25", templateOwner: "t", privateTemplate: "p" }, installationId: 7, authorName: "Yu Wang", deps: repo })),
    record: vi.fn(async () => true),
    suggest: vi.fn(async () => {}),
    chainCheck: vi.fn(async (_r: ReadonlyMap<string, string>): Promise<ChainCheck> => ({ ok: true, problems: [], records: 2, head: "h2" })),
  } satisfies BringInDeps;
  return { deps, repo, committed };
}

describe("bringInCourse (design §7.5a)", () => {
  it("a small course from the site type's starters becomes a new course, first version 'Brought in from <name>'s computer on <date>'", async () => {
    const { deps, repo, committed } = fakeDeps();
    const stages: string[] = [];
    const out = await bringInCourse({ zip: zipFolder(await fixtureCourse()), now: new Date("2026-11-04T15:00:00Z"), timeZone: "America/Chicago" }, deps, (s) => stages.push(s));
    expect(out).toMatchObject({ ok: true, title: "Bring-in test", chapters: 2, suggested: 1 });
    expect(stages).toEqual(["checking", "creating"]);
    expect(committed.message).toBe("Brought in from Yu Wang’s computer on November 4, 2026");
    // Through the one creation path: a private repo in the person's account, from the private template.
    expect(repo.generateFromTemplate).toHaveBeenCalledWith(expect.objectContaining({ owner: "fishdream25", private: true, templateRepo: "p" }));
    const paths = committed.files.map((f) => f.path).sort();
    expect(paths).toContain("study-guide/atoms.md");
    expect(paths).toContain("slides/gases.slides.md");
    expect(paths).toContain("assets/atoms/fig.png");
    expect(committed.files.find((f) => f.path === "assets/atoms/fig.png")).toHaveProperty("bytes");
    // Alembic rebuilds the settings: every page a draft; the completed page only offered.
    const manifest = JSON.parse((committed.files.find((f) => f.path === "alembic.json") as { content: string }).content) as { status?: unknown; units: unknown[] };
    expect(manifest.status).toBeUndefined();
    expect(manifest.units).toEqual([{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }]);
    expect(deps.suggest).toHaveBeenCalledWith(expect.stringMatching(/^pkg-bring-in-test-/), ["study-guide/atoms.md"]);
    expect(deps.record).toHaveBeenCalledWith(expect.objectContaining({ installationId: 7, head: "head1", ownMessage: committed.message, title: "Bring-in test" }));
  });

  it("the title the person gives wins; Alembic's own files and stray ones are left out with a reason", async () => {
    const { deps } = fakeDeps();
    const out = await bringInCourse({ zip: zipFolder(await fixtureCourse(), { ".github/workflows/x.yml": enc("on: push"), "notes/todo.txt": enc("x") }), title: "My chemistry" }, deps);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.title).toBe("My chemistry");
    expect(out.packageId).toMatch(/^pkg-my-chemistry-/);
    expect(out.leftOut.map((x) => x.path).sort()).toEqual([".github/workflows/x.yml", "notes/todo.txt"]);
  });

  it("a course that can't be brought in lists every problem at once, and nothing is made", async () => {
    const files = await fixtureCourse();
    const sums = [...files].map(([p, b]) => `${createHash("sha256").update(b).digest("hex")}  ./${p}`).join("\n");
    files.set("study-guide/atoms.md", enc("# changed after the checksums were made"));
    files.set("study-guide/gases.md", enc("# changed too"));
    files.delete("practice/atoms.md");
    files.set("extra.md", enc("not listed"));
    const { deps, repo } = fakeDeps();
    const out = await bringInCourse({ zip: zipFolder(files, { SHA256SUMS: enc(sums) }) }, deps);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.problems).toEqual(expect.arrayContaining([
      "study-guide/atoms.md: doesn't match its checksum",
      "study-guide/gases.md: doesn't match its checksum",
      "practice/atoms.md: listed in SHA256SUMS but missing",
      "extra.md: not in SHA256SUMS",
    ]));
    expect(deps.maker).not.toHaveBeenCalled();
    expect(repo.generateFromTemplate).not.toHaveBeenCalled();
  });

  it("an unsafe zip is refused before anything is made; a person without GitHub connected is told so", async () => {
    const { deps, repo } = fakeDeps();
    const bad = await bringInCourse({ zip: zipSync({ "../x.md": enc("x"), "/abs.md": enc("y") } as Zippable) }, deps);
    expect(bad).toMatchObject({ ok: false, message: "The zip can't be brought in:" });
    expect(!bad.ok && bad.problems).toHaveLength(2);
    expect(repo.generateFromTemplate).not.toHaveBeenCalled();
    deps.maker.mockResolvedValueOnce({ ok: false, reason: "connect" } as never);
    const conn = await bringInCourse({ zip: zipFolder(await fixtureCourse()) }, deps);
    expect(conn).toMatchObject({ ok: false, message: expect.stringMatching(/Connect GitHub first/) });
  });

  it("the person's own name is used when the sign-in gives one", async () => {
    const { deps, committed } = fakeDeps();
    await bringInCourse({ zip: zipFolder(await fixtureCourse()), personName: "Ann Lee", now: new Date("2026-11-04T15:00:00Z") }, deps);
    expect(committed.message).toBe("Brought in from Ann Lee’s computer on November 4, 2026");
  });

  it("the history line and its date read plainly", () => {
    expect(bringInMessage("  Ann   Lee ", "May 1, 2026")).toBe("Brought in from Ann Lee’s computer on May 1, 2026");
    expect(bringInMessage(null, "May 1, 2026")).toBe("Brought in from a computer on May 1, 2026");
    expect(bringInDate(new Date("2026-11-05T02:00:00Z"), "America/Chicago")).toBe("November 4, 2026");
    expect(bringInDate(new Date("2026-11-05T02:00:00Z"), "Not/AZone")).toBe("November 5, 2026");
  });
});

describe("bringInCourse: a course's review history (FC-16 O6)", () => {
  const LOG = "private/coursewerk/LOG.jsonl", LOG2 = "private/coursewerk/LOG.2.jsonl";
  const withLog = async (extra: Record<string, Uint8Array> = {}) => zipFolder(await fixtureCourse(), { [LOG]: enc('{"seq":1}\n'), "private/coursewerk/dispatch/a.json": enc("{}"), ...extra });

  it("a course without a decision log is brought in without a check", async () => {
    const { deps } = fakeDeps();
    expect((await bringInCourse({ zip: zipFolder(await fixtureCourse()) }, deps)).ok).toBe(true);
    expect(deps.chainCheck).not.toHaveBeenCalled();
  });

  it("a course with a log is checked first, given every record, and comes in when the check passes", async () => {
    const { deps, committed } = fakeDeps();
    const out = await bringInCourse({ zip: await withLog() }, deps);
    expect(out.ok).toBe(true);
    const given = deps.chainCheck.mock.calls[0]![0];
    expect([...given.keys()].sort()).toEqual(["private/coursewerk/LOG.jsonl", "private/coursewerk/dispatch/a.json"]);
    expect(given.get(LOG)).toBe('{"seq":1}\n');
    expect(committed.files.map((f) => f.path)).toContain(LOG);
  });

  it("a log the check refuses is said plainly, and nothing is made", async () => {
    const { deps, repo } = fakeDeps();
    deps.chainCheck.mockResolvedValueOnce({ ok: false, problems: ["record 2: hash differs from its content"], records: null, head: null });
    const out = await bringInCourse({ zip: await withLog() }, deps);
    expect(out).toEqual({ ok: false, message: "The course can't be brought in: its review history doesn't check out:", problems: ["The course's review history was changed on the computer, not only added to."] });
    expect(deps.maker).not.toHaveBeenCalled();
    expect(repo.generateFromTemplate).not.toHaveBeenCalled();
  });

  it("a check that can't run (no release, or anything else going wrong) refuses: fail closed", async () => {
    for (const err of [new ReleaseUnavailable("no release is pinned here"), new Error("spawn failed")]) {
      const { deps, repo } = fakeDeps();
      deps.chainCheck.mockRejectedValueOnce(err);
      const out = await bringInCourse({ zip: await withLog() }, deps);
      expect(out).toMatchObject({ ok: false, message: expect.stringMatching(/review history can't be checked right now/) });
      expect(out.ok === false && /records_check|spawn|release/.test(out.message)).toBe(false);
      expect(repo.generateFromTemplate).not.toHaveBeenCalled();
    }
  });

  it("a log part that can't come with the course refuses the whole course (never a shortened history)", async () => {
    const { deps, repo } = fakeDeps();
    const out = await bringInCourse({ zip: await withLog({ [LOG2]: enc(randomBytes(2 * 1024 * 1024 + 1).toString("hex")) }) }, deps);
    expect(out).toMatchObject({ ok: false, problems: [`${LOG2}: larger than 4 MB`] });
    expect(deps.chainCheck).not.toHaveBeenCalled();
    expect(repo.generateFromTemplate).not.toHaveBeenCalled();
  });
});

describe("bringing in, when the course can't be made (G9 critic 3)", () => {
  it("a template we can't reach: our setup problem, in plain words; nothing recorded", async () => {
    const { deps, repo } = fakeDeps();
    vi.mocked(repo.generateFromTemplate).mockRejectedValueOnce(new GitHubError("GitHub POST /repos/t/p/generate failed", 404, "Not Found"));
    expect(await bringInCourse({ zip: zipFolder(await fixtureCourse()) }, deps)).toEqual({ ok: false, message: "Alembic couldn't start your course because of a setup problem on our side. We've been told; please try again later." });
    expect(deps.record).not.toHaveBeenCalled();
  });
});
