import { describe, expect, it, vi } from "vitest";
import { WorkingManifestV3Schema } from "@alembic/package-contract";
import { chapterSlug, createCourseRepoV3, makeCourseRepo, repoNameFor, type FirstFile } from "./course-create-v3";
import { firstStudyGuide } from "../../package-contract/src/profile/coursewerk-oer";

describe("createCourseRepoV3", () => {
  it("generates a private repo in the owner's account and commits a valid v3 manifest and first chapter", async () => {
    const committed: Array<{ path: string; content: string }> = [];
    const deps = {
      generateFromTemplate: vi.fn(async (i: { owner: string; name: string }) => ({ owner: i.owner, repo: i.name })),
      waitForHead: vi.fn(async () => "base0"),
      commit: vi.fn(async (_c: unknown, i: { expectedHead: string; files: FirstFile[] }) => { committed.push(...(i.files as Array<{ path: string; content: string }>)); expect(i.expectedHead).toBe("base0"); return "head1"; }),
    };
    const out = await createCourseRepoV3({ title: "General Chemistry I", owner: "fishdream25", templateOwner: "fishdream25", privateTemplate: "alembic-private-template", license: "CC-BY-4.0", chapters: ["Atoms & Ions"] }, deps);
    expect(deps.generateFromTemplate).toHaveBeenCalledWith(expect.objectContaining({ owner: "fishdream25", private: true, templateRepo: "alembic-private-template" }));
    expect(out.repo.name).toMatch(/^general-chemistry-i-[a-z0-9]{6}-private$/);
    expect(out.head).toBe("head1");
    const m = WorkingManifestV3Schema.parse(JSON.parse(committed.find((f) => f.path === "alembic.json")!.content));
    expect(m.schemaVersion).toBe(3);
    expect(m.units).toEqual([{ slug: "atoms-ions", title: "Atoms & Ions" }]);
    const guide = committed.find((f) => f.path === "study-guide/atoms-ions.md")!.content;
    expect(guide).toMatch(/^\{\{nyml\nkind: document\nformat: 1\ntitle: Atoms & Ions\nuid: doc-[0-9a-z]+\n\}\}\n/);
  });
  it("[RC.26] someone who knows their table of contents gets every chapter, and with startParts every part, in the first commit", async () => {
    const committed: Array<{ path: string; content: string }> = [];
    const deps = { generateFromTemplate: vi.fn(async () => ({ owner: "o", repo: "r" })), waitForHead: vi.fn(async () => "b"), commit: vi.fn(async (_c: unknown, i: { files: FirstFile[] }) => { committed.push(...(i.files as Array<{ path: string; content: string }>)); return "h"; }) };
    await createCourseRepoV3({ title: "Chem", owner: "o", templateOwner: "o", privateTemplate: "t", license: "CC-BY-4.0", chapters: ["Atoms", "", "Gases"], startParts: true }, deps);
    const m = WorkingManifestV3Schema.parse(JSON.parse(committed.find((f) => f.path === "alembic.json")!.content));
    expect(m.units.map((c) => c.slug)).toEqual(["atoms", "gases"]);
    // Every part of each chapter, and the site type's starting files (family SITE-TYPE-CONTRACT §5).
    expect(committed.map((f) => f.path).sort()).toEqual(["CITATION.cff", "LICENSE", "README.md", "alembic.json", "private/README.md",
      ...["atoms", "gases"].flatMap((s) => [`assessment-support/${s}.md`, `concepts/${s}.md`, `practice/${s}.md`, `slides/${s}.slides.md`, `study-guide/${s}.md`])].sort());
    expect(m.type).toBe("oer-course@1");
  });
  it("[K1.27] a new course starts from its site type: the README from its starter, the licence's own text, and a citation that is valid CFF", async () => {
    const committed: Array<{ path: string; content: string }> = [];
    const deps = { generateFromTemplate: vi.fn(async () => ({ owner: "o", repo: "r" })), waitForHead: vi.fn(async () => "b"), commit: vi.fn(async (_c: unknown, i: { files: FirstFile[] }) => { committed.push(...(i.files as Array<{ path: string; content: string }>)); return "h"; }) };
    await createCourseRepoV3({ title: 'Chem "101": Atoms', owner: "o", templateOwner: "o", privateTemplate: "t", license: "ALL-RIGHTS-RESERVED", authorName: "Yu \\ Wang" }, deps);
    const file = (p: string) => committed.find((f) => f.path === p)!.content;
    expect(file("README.md")).toMatch(/^\{\{nyml\n[\s\S]*uid: doc-/);
    expect(file("LICENSE")).toMatch(/All rights reserved/);
    const cff = file("CITATION.cff");
    expect(cff).toContain('title: "Chem \\"101\\": Atoms"'); // escaped for YAML double quotes
    expect(cff).toContain('name: "Yu \\\\ Wang"');
    expect(cff).not.toMatch(/^license:/m); // not an open licence: the line is left out, never written empty
    expect(cff).not.toMatch(/^url:/m); // no website yet
  });
  it("[§7.5a] makeCourseRepo checks every path before any repository is made, and commits bytes as given", async () => {
    const deps = { generateFromTemplate: vi.fn(async () => ({ owner: "o", repo: "r" })), waitForHead: vi.fn(async () => "b"), commit: vi.fn(async () => "h") };
    const place = { owner: "o", templateOwner: "o", privateTemplate: "t" };
    await expect(makeCourseRepo(place, { packageId: "pkg-x-abc123", title: "X", message: "m", files: [{ path: "alembic.json", content: "{}" }, { path: "../outside.md", content: "x" }] }, deps)).rejects.toThrow();
    expect(deps.generateFromTemplate).not.toHaveBeenCalled();
    const png = new Uint8Array([1, 2, 3]);
    const out = await makeCourseRepo(place, { packageId: "pkg-x-abc123", title: "X", message: "Brought in", files: [{ path: "assets/a/fig.png", bytes: png }] }, deps);
    expect(out).toEqual({ repo: { owner: "o", name: "r" }, head: "h", files: ["assets/a/fig.png", "README.md"] });
    expect(deps.generateFromTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: "x-abc123-private", private: true }));
    expect(deps.commit).toHaveBeenCalledWith({ owner: "o", repo: "r" }, { expectedHead: "b", message: "Brought in", files: [{ path: "assets/a/fig.png", bytes: png }, { path: "README.md", content: expect.any(String) }] });
  });
  it("the private template's README never stays as the course's About page (Publish would copy it to the public copy)", async () => {
    const commit = vi.fn(async (_c: unknown, _i: { files: FirstFile[] }) => "h");
    const deps = { generateFromTemplate: vi.fn(async () => ({ owner: "o", repo: "r" })), waitForHead: vi.fn(async () => "b"), commit };
    const place = { owner: "o", templateOwner: "o", privateTemplate: "t" };
    await makeCourseRepo(place, { packageId: "pkg-x-abc123", title: "Gases", message: "Brought in", files: [{ path: "study-guide/gases.md", content: "# Gases\n" }] }, deps);
    const readme = commit.mock.calls[0]![1].files.find((f) => f.path === "README.md") as { content: string };
    expect(readme.content).toMatch(/^\{\{nyml\n[\s\S]*title: Gases\n[\s\S]*uid: doc-/);
    expect(readme.content).not.toMatch(/private|never published|repository/i);
    // A package that brings its own About page keeps it as given.
    commit.mockClear();
    await makeCourseRepo(place, { packageId: "pkg-x-abc123", title: "Gases", message: "Brought in", files: [{ path: "README.md", content: "# Mine\n" }] }, deps);
    expect(commit.mock.calls[0]![1].files).toEqual([{ path: "README.md", content: "# Mine\n" }]);
  });
  it("a new course records the release of its type's tools it was made with, so no update is offered for it (D5/D6)", async () => {
    const committed: Array<{ path: string; content: string }> = [];
    const deps = {
      generateFromTemplate: vi.fn(async (i: { owner: string; name: string }) => ({ owner: i.owner, repo: i.name })),
      waitForHead: vi.fn(async () => "base0"),
      commit: vi.fn(async (_c: unknown, i: { files: FirstFile[] }) => { committed.push(...(i.files as Array<{ path: string; content: string }>)); return "head1"; }),
    };
    const harness = { name: "oer-course", version: "coursewerk-1.0.2" };
    const out = await createCourseRepoV3({ title: "Chem", owner: "o", templateOwner: "o", privateTemplate: "t", license: "CC-BY-4.0", harness }, deps);
    expect(out.manifest.harness).toEqual(harness);
    expect(JSON.parse(committed.find((f) => f.path === "alembic.json")!.content).harness).toEqual(harness);
    committed.length = 0;
    const plain = await createCourseRepoV3({ title: "Chem", owner: "o", templateOwner: "o", privateTemplate: "t", license: "CC-BY-4.0" }, deps);
    expect(plain.manifest.harness).toBeUndefined();
  });

  it("names and slugs are safe", () => {
    expect(chapterSlug("  ")).toBe("chapter-1");
    expect(repoNameFor("!!!", "pkg-x-abc123")).toBe("course-abc123-private");
    expect(firstStudyGuide("a }} b\nc", "doc-abcdefghij")).toContain("title: a } } b c\n");
  });
});
