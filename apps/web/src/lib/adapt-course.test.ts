/** Adapting a published course into a new one (docs/specs/v3/adapt-suggest-update-v3.md §2), with fakes for GitHub and the database. */
import { describe, expect, it } from "vitest";
import type { CourseRepoDeps, FirstFile, UpstreamSnapshot } from "@alembic/package-ops";
import { GitHubError } from "@alembic/github-bridge";
import { adaptCourse, type AdaptDeps } from "./adapt-course";

const enc = (t: string) => new TextEncoder().encode(t);
const doc = (uid: string, title: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: ${uid}\n}}\n\n# ${title}\n`;
const snapshot = (over: Partial<UpstreamSnapshot> = {}): UpstreamSnapshot => ({
  packageId: "pkg-chem-aaaaaa", title: "General Chemistry", ownerName: "Ada", publicSha: "a".repeat(40), licence: "CC-BY-SA-4.0",
  publicManifest: { title: "General Chemistry", units: [{ slug: "gases", title: "Gases" }] },
  files: new Map([["study-guide/gases.md", enc(doc("doc-gases-0001", "Gases"))], ["private/instructor/key.md", enc("answers")], ["provenance/coursewerk/x.json", enc("{}")]]),
  ...over,
});

function fakes(over: Partial<AdaptDeps> = {}) {
  const commits: Array<{ message: string; files: FirstFile[] }> = [];
  const linked: Parameters<AdaptDeps["link"]>[0][] = [];
  const recorded: Parameters<AdaptDeps["record"]>[0][] = [];
  const repoDeps: CourseRepoDeps = {
    generateFromTemplate: async (i) => ({ owner: i.owner, repo: i.name }),
    waitForHead: async () => "0".repeat(40),
    commit: async (_c, i) => { commits.push({ message: i.message, files: i.files }); return "1".repeat(40); },
  };
  const deps: AdaptDeps = {
    upstream: async () => ({ ok: true, snapshot: snapshot(), ownerId: "u-ada" }),
    maker: async () => ({ ok: true, place: { owner: "bo", templateOwner: "alembic", privateTemplate: "tpl" }, installationId: 7, authorName: "Bo", deps: repoDeps }),
    record: async (i) => { recorded.push(i); return true; },
    link: async (i) => { linked.push(i); },
    ...over,
  };
  return { deps, commits, linked, recorded };
}

describe("adapting a course", () => {
  it("makes a new course from the original's published files, credited, with its link and lineage recorded", async () => {
    const f = fakes();
    const r = await adaptCourse({ upstreamId: "pkg-chem-aaaaaa", title: "  Chemistry for nurses " }, f.deps);
    expect(r).toMatchObject({ ok: true, title: "Chemistry for nurses", files: 1 });
    expect(f.commits).toHaveLength(1);
    expect(f.commits[0]!.message).toBe("Adapted from “General Chemistry” by Ada");
    const paths = f.commits[0]!.files.map((x) => x.path).sort();
    // The original's published page, and this course's own site files (About, licence, citation); nothing private of the original.
    expect(paths).toEqual([".alembic/upstream.json", "CITATION.cff", "LICENSE", "README.md", "alembic.json", "private/README.md", "study-guide/gases.md"]);
    expect(f.commits[0]!.files.some((x) => "content" in x && x.content === "answers")).toBe(false);
    const about = f.commits[0]!.files.find((x) => x.path === "README.md") as { content: string };
    expect(about.content).toContain("adapted from “General Chemistry” by Ada");
    const manifest = JSON.parse((f.commits[0]!.files.find((x) => x.path === "alembic.json") as { content: string }).content);
    expect(manifest).toMatchObject({ title: "Chemistry for nurses", license: "CC-BY-SA-4.0" });
    expect(f.recorded[0]).toMatchObject({ title: "Chemistry for nurses", installationId: 7, ownMessage: "Adapted from “General Chemistry” by Ada" });
    expect(f.linked[0]!.lineage).toEqual([expect.objectContaining({ key: "uid:doc-gases-0001", upstreamPath: "study-guide/gases.md" })]);
    expect(f.linked[0]!.texts.map((t) => t.path)).toContain("study-guide/gases.md"); // every first text is a known version
    expect(f.linked[0]!.ownerId).toBe("u-ada");
  });

  it("refuses what the original can't give (unpublished, archived, closed licence) before making anything", async () => {
    const f = fakes({ upstream: async () => ({ ok: false, message: "That course hasn't been published yet: only published courses can be adapted." }) });
    expect(await adaptCourse({ upstreamId: "x" }, f.deps)).toMatchObject({ ok: false, message: expect.stringMatching(/published/) });
    const g = fakes({ upstream: async () => ({ ok: true, snapshot: snapshot({ licence: "ALL-RIGHTS-RESERVED" }), ownerId: null }) });
    expect(await adaptCourse({ upstreamId: "x" }, g.deps)).toMatchObject({ ok: false });
    expect([...f.commits, ...g.commits]).toHaveLength(0);
  });

  it("asks to connect GitHub first; a failed link record leaves the course (its link is in the repository)", async () => {
    const f = fakes({ maker: async () => ({ ok: false, reason: "connect" }) });
    expect(await adaptCourse({ upstreamId: "x" }, f.deps)).toMatchObject({ ok: false, message: expect.stringMatching(/Connect GitHub/) });
    const g = fakes({ link: async () => { throw new Error("db down"); } });
    expect(await adaptCourse({ upstreamId: "x" }, g.deps)).toMatchObject({ ok: true });
  });
});

describe("adapting, when the course can't be made (G9 critic 3)", () => {
  const failing = (e: unknown) => {
    const f = fakes();
    return fakes({ maker: async () => ({ ok: true, place: { owner: "bo", templateOwner: "alembic", privateTemplate: "tpl" }, installationId: 7, authorName: "Bo",
      deps: { generateFromTemplate: async () => { throw e; }, waitForHead: async () => "0", commit: async () => "1" } }), upstream: f.deps.upstream });
  };
  it("a template we can't reach: our setup problem, no Git words", async () => {
    const f = failing(new GitHubError("GitHub POST /repos/alembic/tpl/generate failed", 404, "Not Found"));
    expect(await adaptCourse({ upstreamId: "x" }, f.deps)).toEqual({ ok: false, message: "Alembic couldn't start your course because of a setup problem on our side. We've been told; please try again later." });
    expect(f.recorded).toHaveLength(0);
  });
  it("GitHub unreachable keeps its own reason; an unknown failure the general one", async () => {
    expect(await adaptCourse({ upstreamId: "x" }, failing(new TypeError("fetch failed")).deps)).toMatchObject({ ok: false, message: expect.stringMatching(/couldn't be reached/) });
    expect(await adaptCourse({ upstreamId: "x" }, failing(new Error("odd")).deps)).toEqual({ ok: false, message: "The course couldn't be made. Please try again." });
  });
});
