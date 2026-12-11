import { describe, expect, it } from "vitest";
import { COURSE_CREATED } from "@alembic/package-ops";
import { courseHistory, isPrivatePlace, NEUTRAL_SUMMARY, PAGES_PER_CHANGE, SETTINGS_LABEL, whoWords, type CommitWithFiles } from "./course-history";

const sha = (c: string) => c.repeat(40);
const names = new Map([["u1", "Ana"], ["u2", "Ben"]]);
const base = { nameOf: (id: string) => names.get(id) ?? null, chapters: [{ slug: "gases", title: "Gases and Their Laws" }] };
const mod = (path: string) => ({ path, status: "modified" as const });
const commit = (c: string, message: string, files: CommitWithFiles["files"], truncated = false): CommitWithFiles =>
  ({ sha: sha(c), message, date: `2026-12-0${"abcdef".indexOf(c) + 1}T10:00:00Z`, files, truncated });

const saved = commit("a", "Saved study-guide/gases.md\n\nAlembic-Write: r1\nAlembic-Door: sync\nAlembic-Actor: u1", [mod("study-guide/gases.md")]);
const privOnly = commit("b", "Saved private/exams/midterm-key.md\n\nAlembic-Door: sync\nAlembic-Actor: u2", [mod("private/exams/midterm-key.md")]);
const mixed = commit("c", "Saved midterm-key.md and gases.md\n\nAlembic-Door: sync\nAlembic-Actor: u2", [mod("private/exams/midterm-key.md"), mod("study-guide/gases.md")]);
const settings = commit("d", "Course details updated\n\nAlembic-Door: courseop\nAlembic-Actor: u1", [mod("alembic.json"), mod(".alembic/site.json"), mod(".github/workflows/pages.yml")]);
const outside = commit("e", "Fix typo\n\nAlembic-Actor: u1", [mod("README.md")]);

describe("course-wide History (course-map-v3 §2)", () => {
  it("newest first as given; when, who, the line in page names, and the pages it touched", () => {
    const [e] = courseHistory([saved], { ...base, ours: new Set([sha("a")]), mayPrivate: true });
    expect(e).toMatchObject({ sha: sha("a"), date: "2026-12-01T10:00:00Z", who: { kind: "member", name: "Ana" }, actorId: "u1", summary: "Saved Gases and Their Laws · Study guide" });
    expect(e!.pages).toEqual([{ path: "study-guide/gases.md", label: "Gases and Their Laws · Study guide", removed: false, private: false }]);
  });

  it("who: trailers only on Alembic's own commits; a forged trailer reads 'edited on GitHub'; no actor reads 'Alembic'", () => {
    const noActor = commit("f", "Website set up\n\nAlembic-Door: courseop", [mod("README.md")]);
    const list = courseHistory([outside, noActor], { ...base, ours: new Set([sha("f")]), mayPrivate: true });
    expect(list.map((e) => whoWords(e.who))).toEqual(["edited on GitHub", "Alembic"]);
    expect(list[0]!.actorId).toBeUndefined();
    expect(whoWords({ kind: "assistant", forName: "Ana" })).toBe("the assistant, for Ana");
    expect(whoWords({ kind: "member", name: "Ben" })).toBe("Ben");
  });

  it("the course's settings file reads 'Course settings' (once); the course's machinery files are left out", () => {
    const [e] = courseHistory([settings], { ...base, ours: new Set([sha("d")]), mayPrivate: true });
    expect(e!.pages).toEqual([{ path: null, label: SETTINGS_LABEL, removed: false, private: false }]);
    expect(JSON.stringify(e)).not.toMatch(/alembic\.json|\.github|\.alembic/);
  });

  it("a person who may see Private sees private pages, marked private", () => {
    const list = courseHistory([privOnly, mixed], { ...base, ours: new Set([sha("b"), sha("c")]), mayPrivate: true });
    expect(list).toHaveLength(2);
    expect(list[0]!.pages).toEqual([{ path: "private/exams/midterm-key.md", label: "Midterm key", removed: false, private: true }]);
    expect(list[1]!.summary).toBe("Saved Midterm key and Gases");
  });

  it("[adversarial] a person who may not see Private never sees a private page: not its name, not its place, not its line", () => {
    const list = courseHistory([saved, privOnly, mixed, settings], { ...base, ours: new Set([sha("a"), sha("b"), sha("c"), sha("d")]), mayPrivate: false });
    const text = JSON.stringify(list).replaceAll('"private":false', "");
    expect(text).not.toMatch(/private/i);
    expect(list.flatMap((e) => e.pages).every((p) => !p.private)).toBe(true);
    expect(text).not.toMatch(/midterm/i);
    // The private-only change is gone; the mixed one keeps its public page and says only "Saved changes".
    expect(list.map((e) => e.sha)).toEqual([sha("a"), sha("c"), sha("d")]);
    expect(list[1]).toMatchObject({ summary: NEUTRAL_SUMMARY, pages: [{ path: "study-guide/gases.md", private: false }] });
  });

  it("[adversarial] a change touching only private pages and the course's machinery disappears for them too", () => {
    const sneaky = commit("f", "Moved midterm\n\nAlembic-Door: sync", [mod("private/exams/midterm.md"), mod(".alembic/x.json")]);
    expect(courseHistory([sneaky], { ...base, ours: new Set(), mayPrivate: false })).toEqual([]);
  });

  it("[adversarial] a GitHub edit to a private page, with a message naming it, disappears; any case or stray slash counts as private", () => {
    const pushes = [
      commit("a", "Add exam answers for midterm", [{ path: "private/exams/midterm.md", status: "added" }]),
      commit("b", "Answers", [mod("Private/answers.md")]),
      commit("c", "Answers", [mod("/private/answers.md")]),
      commit("d", "Answers", [mod("PRIVATE")]),
    ];
    expect(courseHistory(pushes, { ...base, ours: new Set(), mayPrivate: false })).toEqual([]);
    expect(["private/a.md", "Private/a.md", "/private/a.md", "private", " private/x"].every(isPrivatePlace)).toBe(true);
    expect(["privateer/a.md", "notes/private/a.md", "study-guide/private.md"].some(isPrivatePlace)).toBe(false);
  });

  it("[adversarial] a list GitHub cut short may hide a private page: its line is said neutrally to them", () => {
    const big = commit("a", "Saved midterm-key.md and 299 more\n\nAlembic-Door: sync", [mod("study-guide/gases.md")], true);
    const [e] = courseHistory([big], { ...base, ours: new Set([sha("a")]), mayPrivate: false });
    expect(e!.summary).toBe(NEUTRAL_SUMMARY);
    const [v] = courseHistory([big], { ...base, ours: new Set([sha("a")]), mayPrivate: true });
    expect(v!.summary).toContain("Midterm key");
  });

  it("a move is one page (its last state); a removed page says so; at most a few pages are named, the rest counted", () => {
    const moved = commit("a", "Renamed", [{ path: "notes/a.md", status: "removed" }, { path: "notes/b.md", status: "added" }, { path: "notes/a.md", status: "removed" }]);
    const [m] = courseHistory([moved], { ...base, ours: new Set(), mayPrivate: true });
    expect(m!.pages.map((p) => [p.label, p.removed])).toEqual([["A", true], ["B", false]]);
    const many = commit("b", "Saved", Array.from({ length: PAGES_PER_CHANGE + 3 }, (_, i) => mod(`notes/n${i}.md`)));
    const [n] = courseHistory([many], { ...base, ours: new Set(), mayPrivate: true });
    expect(n!.pages).toHaveLength(PAGES_PER_CHANGE);
    expect(n!.morePages).toBe(3);
  });

  it("a restore's date is kept apart (shown in the reader's time); a kept version reads plainly; the course's first version", () => {
    const restored = commit("a", "Restored the version of Gases · Study guide from 2026-11-01T09:30:00.000Z\n\nAlembic-Door: restore\nAlembic-Actor: u1", [mod("study-guide/gases.md")]);
    const kept = commit("b", "Kept version (both changed)\n\nAlembic-Door: sync\nAlembic-Actor: u2\nAlembic-Kept: true", [mod("study-guide/gases.md")]);
    const created = commit("c", "Create course “Chem”", [mod("README.md")]);
    const list = courseHistory([restored, kept, created], { ...base, ours: new Set([sha("a"), sha("b")]), mayPrivate: true, complete: true });
    expect(list[0]).toMatchObject({ summary: "Restored the version of Gases · Study guide", restoredAt: "2026-11-01T09:30:00.000Z" });
    expect(list[1]).toMatchObject({ summary: "The other version, kept when two changes met", kept: true });
    expect(list[2]).toMatchObject({ summary: COURSE_CREATED, who: { kind: "alembic" } });
  });
});

describe("course-wide History: pages by their titles; a page moved to Private said so (browser check 2026-12-07)", () => {
  const moved = commit("a", "Moved pages/lab-safety.md to Private\n\nAlembic-Door: courseop\nAlembic-Actor: u1",
    [{ path: "pages/lab-safety.md", status: "removed" }, { path: "private/pages/lab-safety.md", status: "added" }, mod("alembic.json")]);
  const gone = commit("b", "Removed pages/old.md\n\nAlembic-Door: courseop\nAlembic-Actor: u1", [{ path: "pages/old.md", status: "removed" }]);
  const titled = commit("c", "Saved pages/field-trips.md\n\nAlembic-Door: sync\nAlembic-Actor: u1", [mod("pages/field-trips.md")]);

  it("a page with a header title is named by it (as the panel names it); without one, by its file name", () => {
    const [e] = courseHistory([titled], { ...base, ours: new Set([sha("c")]), mayPrivate: true, titles: new Map([["pages/field-trips.md", "Field trips to the plant"]]) });
    expect(e!.pages[0]!.label).toBe("Field trips to the plant");
    const [f] = courseHistory([titled], { ...base, ours: new Set([sha("c")]), mayPrivate: true });
    expect(f!.pages[0]!.label).toBe("Field trips");
  });

  it("moved into Private: said to people who may see Private; a page removed outright stays removed; others see it removed", () => {
    const [m, g] = courseHistory([moved, gone], { ...base, ours: new Set([sha("a"), sha("b")]), mayPrivate: true });
    expect(m!.pages.find((p) => p.path === "pages/lab-safety.md")).toMatchObject({ removed: true, movedToPrivate: true });
    expect(m!.pages.find((p) => p.path === "private/pages/lab-safety.md")).toMatchObject({ removed: false, private: true });
    expect(g!.pages[0]!.movedToPrivate).toBeUndefined();
    const [n] = courseHistory([moved], { ...base, ours: new Set([sha("a")]), mayPrivate: false });
    expect(n!.pages.find((p) => p.path === "pages/lab-safety.md")).toMatchObject({ removed: true });
    expect(n!.pages.find((p) => p.path === "pages/lab-safety.md")!.movedToPrivate).toBeUndefined();
    expect(JSON.stringify(n)).not.toMatch(/private\//);
  });
});
