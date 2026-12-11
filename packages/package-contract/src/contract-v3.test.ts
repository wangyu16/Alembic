/**
 * Claims K1.1–K1.9 of docs/specs/v3/package-contract-v3.md.
 * Adversarial by design: the public/private boundary is the one thing this
 * contract must never get wrong.
 */
import { describe, expect, it } from "vitest";
import {
  assertPathAllowedInPublicRepo,
  assertPathAllowedInWorkingRepo,
  assertPublishWritable,
  assertPrivatePath,
  assertRegularTree,
  inPrivateSpace,
  privateSpaceFolders,
  isHarnessPath,
  isProjectable,
  isReservedChapterSlug,
  isServerOnlyPath,
  normalizePath,
  sourcePointerPath,
  SourcePointerSchema,
  spaceForPathV3,
} from "./contract-v3";

const PUBLIC_DIRS = ["study-guide", "slides", "practice", "concepts", "assessment-support", "assets", "current", "provenance"];
const ROOT_FILES = ["alembic.json", "README.md", "LICENSE", "CITATION.cff", ".gitignore", "orz-site.json"];

/** Deterministic generator of hostile path variants around a target. */
function disguises(target: string): string[] {
  const out = new Set<string>();
  const parts = target.split("/");
  out.add(`./${target}`);
  out.add(`/${target}`);
  out.add(`${parts[0]}//${parts.slice(1).join("/")}`);
  out.add(target.replace(/\//g, "\\"));
  out.add(`study-guide/../${target}`);
  out.add(`study-guide/%2e%2e/${target}`);
  out.add(`study-guide/..%2f${target}`);
  out.add(`%70rivate/${parts.slice(1).join("/")}`);
  out.add(`${target}/`);
  out.add(`${parts[0]}/./${parts.slice(1).join("/")}`);
  out.add(`\u202e${target}`); // right-to-left override
  out.add(`${parts[0]}\u200b/${parts.slice(1).join("/")}`); // zero-width space
  out.add(`${target}\u0000.md`);
  out.add(`${parts[0]}/\u0007${parts.slice(1).join("/")}`);
  out.add(`study-guide/e\u0301x.md`); // decomposed é (not NFC)
  return [...out];
}

describe("K1.1 path hygiene and the public boundary", () => {
  it("rejects every disguise of a private path, for both repos", () => {
    for (const target of ["private/instructor/key.md", "private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json"]) {
      for (const p of disguises(target)) {
        expect(() => assertPathAllowedInPublicRepo(p), p).toThrow();
        expect(() => assertPathAllowedInWorkingRepo(p), p).toThrow();
        expect(isProjectable(p), p).toBe(false);
      }
    }
  });

  it("never lets the public repo accept a private-space path", () => {
    for (const sub of ["instructor/a.md", "sources/x.json", "coursewerk/LOG.jsonl", "legacy/y.md", "anything.md"]) {
      expect(() => assertPathAllowedInPublicRepo(`private/${sub}`)).toThrow(/must never be written to the public/);
    }
  });

  it("is case-sensitive: `Private/` is not the private space and is unclassifiable", () => {
    expect(() => spaceForPathV3("Private/instructor/key.md")).toThrow();
  });

  it("returns a clean path unchanged", () => {
    expect(normalizePath("study-guide/chapters/gases/fig-1.svg")).toBe("study-guide/chapters/gases/fig-1.svg");
  });

  it("accepts NFC non-ASCII names", () => {
    expect(normalizePath("assets/caf\u00e9.svg")).toBe("assets/caf\u00e9.svg");
  });

  it("rejects over-long segments and paths", () => {
    expect(() => normalizePath(`assets/${"a".repeat(256)}`)).toThrow(/segment too long/);
    expect(() => normalizePath(`assets/${"a/".repeat(600)}x`)).toThrow(/too long/);
  });
});

describe("K1.2 the working repo accepts exactly the classifiable paths", () => {
  it("accepts every public dir, root file and private subfolder", () => {
    for (const d of PUBLIC_DIRS) expect(() => assertPathAllowedInWorkingRepo(`${d}/x.md`)).not.toThrow();
    for (const f of ROOT_FILES) expect(() => assertPathAllowedInWorkingRepo(f)).not.toThrow();
    for (const s of ["instructor", "sources", "coursewerk", "legacy"]) {
      expect(() => assertPathAllowedInWorkingRepo(`private/${s}/a`)).not.toThrow();
    }
  });
  it("rejects unknown directories and root files", () => {
    // metadata/ was a legacy folder of the bridge; the definition doesn't place it (2026-11-01).
    for (const p of ["materials/x.md", "private-instructor/key.md", "notes.md", "src/index.ts", "metadata/PROVENANCE.json"]) {
      expect(() => assertPathAllowedInWorkingRepo(p), p).toThrow();
    }
  });
});

describe("K1.3 projection", () => {
  it("projects public content but never generated or private paths", () => {
    for (const d of PUBLIC_DIRS.filter((d) => d !== "provenance")) expect(isProjectable(`${d}/x.md`), d).toBe(true);
    expect(isProjectable("provenance/sources.md")).toBe(true);
    // The type package's public records are published as they are (family SITE-TYPE-CONTRACT §5).
    expect(isProjectable("provenance/coursewerk/summary.json")).toBe(true);
    for (const p of [
      ".github/workflows/deploy.yml",
      ".alembic/assets/a.json",
      ".gitignore",
      "private/instructor/key.md",
    ]) {
      expect(isProjectable(p), p).toBe(false);
    }
  });
  it("projects the remaining root files", () => {
    for (const f of ["README.md", "LICENSE", "CITATION.cff", "orz-site.json"]) expect(isProjectable(f), f).toBe(true);
    expect(isProjectable("alembic.json")).toBe(false); // generated by Publish (PublicManifestV3)
  });
});

describe("Publish's write check (G0 round 2)", () => {
  it("unit files must be projectable; generated files must be on the generated list", () => {
    expect(() => assertPublishWritable("study-guide/x.md", "unit")).not.toThrow();
    expect(() => assertPublishWritable("alembic.json", "unit")).toThrow();
    expect(() => assertPublishWritable("alembic.json", "generated")).not.toThrow();
    expect(() => assertPublishWritable(".alembic/assets/a.json", "generated")).not.toThrow();
    expect(() => assertPublishWritable("study-guide/x.md", "generated")).toThrow();
    expect(() => assertPublishWritable("private/instructor/k.md", "generated")).toThrow();
    expect(() => assertPublishWritable("private/instructor/k.md", "unit")).toThrow();
  });
});

describe("K1.4 private subfolders", () => {
  it("accepts exactly the four subfolders", () => {
    for (const s of ["instructor", "sources", "coursewerk", "legacy"]) expect(() => assertPrivatePath(`private/${s}/f`)).not.toThrow();
    for (const p of ["private/notes/f", "private/f.md", "private/instructor", "study-guide/x.md"]) {
      expect(() => assertPrivatePath(p), p).toThrow();
    }
  });
});

describe("K1.7 server-only and harness paths", () => {
  it("marks dot-folders, .gitignore and source pointers server-only", () => {
    for (const p of [".github/workflows/x.yml", ".alembic/assets/a.json", ".gitignore", "private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json"]) {
      expect(isServerOnlyPath(p), p).toBe(true);
    }
    for (const p of ["study-guide/x.md", "private/instructor/k.md", "README.md"]) expect(isServerOnlyPath(p), p).toBe(false);
  });
  it("marks Coursewerk records as harness-only", () => {
    expect(isHarnessPath("private/coursewerk/LOG.jsonl")).toBe(true);
    expect(isHarnessPath("private/instructor/LOG.jsonl")).toBe(false);
  });
});

describe("K1.8 only regular files", () => {
  it("accepts regular files and directories", () => {
    expect(() =>
      assertRegularTree([
        { path: "study-guide", mode: "040000", type: "tree" },
        { path: "study-guide/a.md", mode: "100644" },
        { path: "assets/run.sh", mode: "100755" },
      ]),
    ).not.toThrow();
  });
  it("refuses symlinks and submodules", () => {
    expect(() => assertRegularTree([{ path: "study-guide/key.md", mode: "120000" }])).toThrow(/symlinks/);
    expect(() => assertRegularTree([{ path: "assets/lib", mode: "160000" }])).toThrow(/submodules/);
  });
});

describe("K1.9 reserved slugs", () => {
  it("reserves `course`", () => {
    expect(isReservedChapterSlug("course")).toBe(true);
    expect(isReservedChapterSlug("gases")).toBe(false);
  });
});

describe("K1.6 source pointer schema", () => {
  const ok = {
    schema: "alembic.source/1",
    id: "src_abcdefghijklmnopqrstuvwxyz",
    title: "Chemistry 2e",
    kind: "file",
    uploader: "7b0d6f1e-8a2b-4c3d-9e4f-5a6b7c8d9e0f",
    aiAllowed: false,
    sharedWithCourse: false,
    rightsNote: "Purchased copy",
    sha256: "a".repeat(64),
    size: 123,
    storageKey: "pkg-abc/2f9c…",
    removedAt: null,
  };
  it("accepts a valid pointer", () => {
    expect(SourcePointerSchema.parse(ok)).toEqual(ok);
  });
  it("rejects unknown fields and bad ids", () => {
    expect(() => SourcePointerSchema.parse({ ...ok, extra: 1 })).toThrow();
    expect(() => SourcePointerSchema.parse({ ...ok, id: "src_Title-of-Book" })).toThrow();
  });
  it("builds pointer paths only from valid ids", () => {
    expect(sourcePointerPath(ok.id)).toBe(`private/sources/${ok.id}.json`);
    expect(() => sourcePointerPath("../../x")).toThrow();
  });
});

describe("DC.12 the leak check decides by place only (door-c-v3 §3)", () => {
  it("private-space paths are private; public, generated and unclassifiable paths are not", () => {
    expect(inPrivateSpace("private/instructor/exam-1.md")).toBe(true);
    expect(inPrivateSpace("private/sources/src_abcdefghijklmnopqrstuvwxyz.json")).toBe(true);
    expect(inPrivateSpace("study-guide/ch1.md")).toBe(false);
    expect(inPrivateSpace("alembic.json")).toBe(false);
    expect(inPrivateSpace(".alembic/items.json")).toBe(false);
    expect(inPrivateSpace("Private/answers.md")).toBe(false); // not a course place at all
    expect(inPrivateSpace("../private/x.md")).toBe(false);
  });
  it("[DC.12] a name the contract would refuse is still private when it sits in a private folder (G5 r1 M3)", () => {
    for (const p of ["private/instructor/answers 100%.md", "private/instructor/a\u0001b.md", `private/instructor/${"x".repeat(300)}.md`,
      "private/instructor/e\u0301.md", "private//x.md", "private/instructor/../../x.md", "private/x\\y.md"]) expect(inPrivateSpace(p)).toBe(true);
    expect(inPrivateSpace("private")).toBe(false); // a root file of that name: not a place
    expect(inPrivateSpace("private/")).toBe(false);
    expect(inPrivateSpace("constructor/x.md")).toBe(false);
  });
  it("[DC.16] the private folders are exactly the places inPrivateSpace calls private (G5 r2 M-B)", () => {
    const folders = privateSpaceFolders();
    expect(folders).toContain("private");
    for (const f of folders) expect(inPrivateSpace(`${f}/x.md`)).toBe(true);
    for (const p of ["study-guide/x.md", "assets/x.png", "concepts/x.md"]) expect(folders).not.toContain(p.split("/")[0]);
  });
});
