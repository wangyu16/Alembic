/**
 * This semester's form pages combine block by block (2026-12-10 re-check F2, write-path-v3 §4.1 `constructs`): one block
 * per top-level paragraph, list, table or heading, so the forms' fields and entries (each its own paragraph or entry,
 * term-forms.ts) are combined one by one; a table stays one block (simultaneous changes keep both versions).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { coursePageText, termFormPathKind } from "@alembic/package-contract";
import { kindForPath } from "./course-committer";
import { decideFile, splitBlocks } from "./version-rule";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const HEAD = coursePageText("Office hours — Fall 2026", "doc-abc123");
const OH = `${HEAD}**Who:** Dr. Lee\n\n**When:** Mon 2–4 pm\n\n**Where:** Room 401\n\n**How to book:** Drop in\n`;
const decide = (path: string, base: string, current: string, incoming: string) =>
  decideFile({ path, kind: kindForPath(path), baseVersion: h(base), baseText: base, currentText: current, incomingText: incoming, fromOpenEditor: true });

describe("a form page's kind", () => {
  it("the five form kinds' pages under a term are `constructs`; other term pages and the rest keep theirs", () => {
    for (const k of ["announcements", "schedule", "assignments", "office-hours", "links"]) {
      expect(termFormPathKind(`current/fall-2026/${k}.md`)).toBe(k);
      expect(kindForPath(`current/fall-2026/${k}.md`)).toBe("constructs");
    }
    expect(kindForPath("current/fall-2026/syllabus.md")).toBe("whole");
    expect(kindForPath("current/fall-2026/files/links/x.md")).not.toBe("constructs");
    expect(termFormPathKind("current/Fall_2026/links.md")).toBeNull();
    expect(termFormPathKind("private/pages/semesters/fall-2026/links.md")).toBeNull();
    expect(kindForPath("study-guide/gases.md")).toBe("sections");
  });
  it("cut one block per field", () => {
    expect(splitBlocks(OH, "constructs", "current/fall-2026/office-hours.md").map((b) => b.split("\n")[0])).toEqual([
      "{{nyml", "# Office hours — Fall 2026", "**Who:** Dr. Lee", "**When:** Mon 2–4 pm", "**Where:** Room 401", "**How to book:** Drop in",
    ]);
  });
});

describe("two people's changes to one form page", () => {
  const path = "current/fall-2026/office-hours.md";
  it("different fields (also neighbours): combined, both kept, in either order", async () => {
    const when = OH.replace("Mon 2–4 pm", "Tue 10–11 am");
    const where = OH.replace("Room 401", "Room 512");
    const who = OH.replace("Dr. Lee", "Dr. Lee and Sam");
    const cases: Array<[string, string, string]> = [
      [when, where, when.replace("Room 401", "Room 512")],
      [who, when, who.replace("Mon 2–4 pm", "Tue 10–11 am")],
    ];
    for (const [x, y, both] of cases) {
      expect(await decide(path, OH, x, y)).toEqual({ outcome: "combined", write: both });
      expect(await decide(path, OH, y, x)).toEqual({ outcome: "combined", write: both });
    }
  });
  it("the same field: both kept (the open editor's on top), never combined", async () => {
    const d = await decide(path, OH, OH.replace("Room 401", "Room 1"), OH.replace("Room 401", "Room 2"));
    expect(d.outcome).toBe("both-changed");
  });
  it("links: different entries combined; announcements: a new one above and another's text, combined", async () => {
    const L = `${HEAD}[A](https://a.example)\n\n[B](https://b.example)\n\n[C](https://c.example)\n`;
    const d = await decide("current/fall-2026/links.md", L, L.replace("[A]", "[A2]"), L.replace("[C]", "[C2]"));
    expect(d).toEqual({ outcome: "combined", write: L.replace("[A]", "[A2]").replace("[C]", "[C2]") });
    const A = `${HEAD}## Exam\n\n*2026-12-05*\n\nFriday.\n\n## Welcome\n\n*2026-08-20*\n`;
    const added = A.replace("## Exam", "## New\n\n*2026-12-09*\n\n## Exam");
    const edited = A.replace("*2026-08-20*\n", "*2026-08-20*\n\nGlad you're here.\n");
    expect(await decide("current/fall-2026/announcements.md", A, added, edited)).toEqual({ outcome: "combined", write: added.replace("*2026-08-20*\n", "*2026-08-20*\n\nGlad you're here.\n") });
  });
  it("a table is one block: two cells changed at once keep both versions", async () => {
    const S = `${HEAD}| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n| 1 | Aug 24 | Atoms | Ch. 1 |  |\n`;
    const d = await decide("current/fall-2026/schedule.md", S, S.replace("Atoms", "Atoms, ions"), S.replace("| Ch. 1 |  |", "| Ch. 1 | PS 1 |"));
    expect(d.outcome).toBe("both-changed");
  });
});
