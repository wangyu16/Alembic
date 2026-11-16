import { describe, expect, it } from "vitest";
import { COURSE_CREATED, historyOf } from "./history";

const names = new Map([["u1", "Ana"], ["u2", "Ben"]]);
const nameOf = (id: string) => names.get(id) ?? null;

describe("a document's History (history-v3 §1)", () => {
  it("[H.1] who comes from Alembic's trailers only on commits Alembic made; a forged trailer on a GitHub push reads 'edited on GitHub'", () => {
    const commits = [
      { sha: "c3", message: "Saved study guide\n\nAlembic-Write: r3\nAlembic-Door: sync\nAlembic-Actor: u1", date: "2026-10-29T10:00:00Z" },
      { sha: "c2", message: "Fix typo\n\nAlembic-Actor: u2", date: "2026-10-28T10:00:00Z", login: "mallory" },
      { sha: "c1", message: "Kept version (both changed)\n\nAlembic-Door: sync\nAlembic-Actor: u2\nAlembic-Kept: true", date: "2026-10-27T10:00:00Z" },
      { sha: "c0", message: "Drafted\n\nAlembic-Door: changeset\nAlembic-On-Behalf-Of: u1", date: "2026-10-26T10:00:00Z" },
    ];
    const h = historyOf(commits, new Set(["c3", "c1", "c0"]), nameOf);
    expect(h.map((e) => e.who)).toEqual([
      { kind: "member", name: "Ana" },
      { kind: "github", login: null },
      { kind: "member", name: "Ben" },
      { kind: "assistant", forName: "Ana" },
    ]);
    expect(h.map((e) => e.kept)).toEqual([false, false, true, false]);
    expect(h[1]!.summary).toBe("Fix typo");
  });
  it("[H.1] at most 50 entries; summaries are one plain line", () => {
    const commits = Array.from({ length: 80 }, (_, i) => ({ sha: `c${i}`, message: `Line\u0007one\n\nbody`, date: "2026-10-29T00:00:00Z" }));
    const h = historyOf(commits, new Set(), nameOf);
    expect(h).toHaveLength(50);
    expect(h[0]!.summary).toBe("Line one");
  });
});

describe("historyOf: older summaries", () => {
  it("reads an old 'sync N file(s)' summary of Alembic's own commit as Saved, but not on other commits", () => {
    const commits = [
      { sha: "a".repeat(40), message: "sync 1 file(s)\n\nAlembic-Actor: u1", date: "2026-10-29T00:00:00Z" },
      { sha: "b".repeat(40), message: "sync 1 file(s)", date: "2026-10-28T00:00:00Z" },
    ];
    const [ours, theirs] = historyOf(commits, new Set(["a".repeat(40)]), () => "Ann");
    expect(ours!.summary).toBe("Saved");
    expect(theirs!.summary).toBe("sync 1 file(s)");
  });
});

describe("[blind round 4 T3] a version kept aside is said on its own page only", () => {
  it("an older summary's note is removed everywhere and read for the page it named", () => {
    const c = [{ sha: "b".repeat(40), message: "Brought back from fishdream25's computer (introduction.md kept as the other version)\n\nAlembic-Actor: u1", date: "2026-11-08T00:00:00Z" }];
    const here = historyOf(c, new Set(["b".repeat(40)]), () => "Ann", "study-guide/introduction.md")[0]!;
    const other = historyOf(c, new Set(["b".repeat(40)]), () => "Ann", "study-guide/gases.md")[0]!;
    expect(here).toMatchObject({ summary: "Brought back from fishdream25's computer", keptAside: true });
    expect(other.summary).toBe("Brought back from fishdream25's computer");
    expect(other.keptAside).toBeUndefined();
  });
});

describe("historyOf: the course's first version", () => {
  const created = { sha: "c0", message: "Create course “Chem 101”", date: "2026-10-01T00:00:00Z" };
  const later = { sha: "c1", message: "Fix typo", date: "2026-10-02T00:00:00Z" };
  it("Alembic's own first version reads plainly, by Alembic", () => {
    const [, first] = historyOf([later, created], new Set(["c0"]), nameOf);
    expect(first).toMatchObject({ summary: COURSE_CREATED, who: { kind: "alembic" } });
  });
  it("an unrecorded first version (a course made before it was recorded) reads the same, when the list reaches it", () => {
    const [, first] = historyOf([later, created], new Set(), nameOf, undefined, { complete: true });
    expect(first).toMatchObject({ summary: COURSE_CREATED, who: { kind: "alembic" }, ours: false });
  });
  it("the same words on a later GitHub push, or with the list not reaching the start, stay 'edited on GitHub'", () => {
    const fake = { sha: "c2", message: "Create course “Chem 101”", date: "2026-10-03T00:00:00Z" };
    expect(historyOf([fake, later, created], new Set(), nameOf, undefined, { complete: true })[0]!.who).toEqual({ kind: "github", login: null });
    expect(historyOf([later, created], new Set(), nameOf)[1]!.who).toEqual({ kind: "github", login: null });
  });
});

describe("[blind read 2] cut lines end in an ellipsis", () => {
  it("a line over 200 characters, and an accepted suggestion's note stored cut at 100", () => {
    const note = "Blind A suggestion 3: added a closing line to the Introduction study guide. Please accept (test cour";
    expect(note.length).toBe(100);
    const out = historyOf([
      { sha: "a", message: `${"x".repeat(250)}\n\nAlembic-Actor: u1`, date: "2026-11-01T00:00:00Z" },
      { sha: "b", message: `Suggestion from Ana accepted: ${note}\n\nAlembic-Actor: u1`, date: "2026-10-31T00:00:00Z" },
      { sha: "c", message: "Suggestion from Ana accepted: short and done.\n\nAlembic-Actor: u1", date: "2026-10-30T00:00:00Z" },
    ], new Set(["a", "b", "c"]), nameOf);
    expect(out[0]!.summary).toHaveLength(200);
    expect(out[0]!.summary.endsWith("…")).toBe(true);
    expect(out[1]!.summary).toBe(`Suggestion from Ana accepted: ${note}…`);
    expect(out[2]!.summary).toBe("Suggestion from Ana accepted: short and done.");
  });
});
