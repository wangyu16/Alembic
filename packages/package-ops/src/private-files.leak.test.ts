/**
 * The course's private files (owner 2026-12-03) on every path that copies, exports or brings in files: never to the
 * public side (Adapt reads only the public repo and copies nothing private; Publish: publish-job.test.ts; the
 * committer: course-committer.test.ts), never handed out to a computer nor taken back from one, kept private when a
 * course is brought in, and Door C accepts them on GitHub as private edits (its public-repo check removes anything
 * private: door-c-loop).
 */
import { describe, expect, it } from "vitest";
import { inPrivateSpace, isProjectable } from "@alembic/package-contract";
import { classifyOutside, classifyPushedContent } from "./door-c";
import { planCourseImport } from "./course-import";
import { HANDOUT_MARKER, handoutMarker, planBundle, planHandBack } from "./handout";
import { notCopied } from "./upstream-v3";

const enc = (t: string) => new TextEncoder().encode(t);
const UNITS = [{ slug: "gases", title: "Gases" }];
const PRIVATE = ["private/files/answer-key.pdf", "private/files/grades.xlsx", "private/files/notes.md", "private/files/data.csv", "private/files/index.html", "private/files/Report (2).docx"];

function course(): Map<string, Uint8Array> {
  const m = new Map<string, Uint8Array>([
    ["alembic.json", enc(JSON.stringify({ schemaVersion: 3, title: "Chem", units: UNITS }))],
    ["study-guide/gases.md", enc("# Gases\n")],
    ["README.md", enc("# Chem\n")],
    ["private/instructor/key.md", enc("answers\n")],
  ]);
  for (const p of PRIVATE) m.set(p, enc(`bytes of ${p}`));
  return m;
}

describe("private files and the computer (hand-out, hand-back)", () => {
  it("[PF.5] are never in the hand-out zip (instructor pages still are)", () => {
    const b = planBundle([...course()].map(([path, bytes]) => ({ path, bytes })));
    for (const p of PRIVATE) {
      expect(b.files.has(p), p).toBe(false);
      expect(b.tags[p], p).toBeUndefined();
    }
    expect(b.files.has("private/instructor/key.md")).toBe(true);
  });

  it("[PF.5] are never taken back from a folder, and a folder without them deletes none", () => {
    const out = planBundle([...course()].map(([path, bytes]) => ({ path, bytes })));
    const back = new Map(out.files);
    back.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-chem-abc123", handoutId: "h1", title: "Chem", at: "2026-12-03T00:00:00Z" }));
    back.set("private/files/sneaked-in.pdf", enc("%PDF new"));
    back.set("private/files/answer-key.pdf", enc("%PDF changed on the computer"));
    const r = planHandBack({ files: back, packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: out.tags, late: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes.some((c) => c.path.startsWith("private/files/"))).toBe(false);
    expect(r.plan.leftOut.filter((x) => x.path.startsWith("private/files/")).map((x) => x.why)).toEqual([
      "private files stay in Alembic (add or replace them in the course's Private tab)",
      "private files stay in Alembic (add or replace them in the course's Private tab)",
    ]);
  });
});

describe("private files and other courses (Adapt)", () => {
  it("[PF.4] are never copied into an adapted course, whatever their kind", () => {
    for (const p of PRIVATE) {
      expect(notCopied(p), p).toBe(true);
      expect(isProjectable(p), p).toBe(false);
    }
  });
});

describe("private files brought in with a course (bring in)", () => {
  it("[PF.4] stay private in the new course: kept only in the private part, never projectable", () => {
    const r = planCourseImport({ files: course(), sums: null, packageId: "pkg-new-aaaaaa", title: "Chem", ready: [] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const brought = r.plan.files.filter((f) => f.path.startsWith("private/files/")).map((f) => f.path).sort();
    expect(brought).toEqual([...PRIVATE].sort());
    for (const p of brought) {
      expect(inPrivateSpace(p)).toBe(true);
      expect(isProjectable(p)).toBe(false);
    }
  });
});

describe("private files pushed on GitHub (Door C)", () => {
  it("[PF.4] are private edits like any private file; the names Alembic can't accept are undone", () => {
    const v = classifyOutside([...PRIVATE, "private/files/bad%2e.pdf", "private/files/../../x"].map((path) => ({ path, mode: "100644" })));
    expect(v.edits.sort()).toEqual([...PRIVATE].sort());
    expect(v.undo.map((u) => u.path)).toEqual(["private/files/bad%2e.pdf", "private/files/../../x"]);
    // Any kind is held as it is (no picture check on a private file's bytes).
    const c = classifyPushedContent({ files: PRIVATE.map((path) => ({ path, status: "added" as const, bytes: enc("<script>x</script>") })), manifestBefore: null, manifestAfter: null, pathsAfter: new Set(PRIVATE), pusherIsOwner: true });
    expect(c.undo).toEqual([]);
  });
});
