/**
 * Chapters from the course overview (owner 2026-11-27): the outcome line, the removed chapters that can come back,
 * the confirmation's words, Publish offering a Publish after a rename or a move, and the wiring (owner or deputy,
 * one course operation each, named by place, a confirmation before a removal). Claims CH.1–CH.6 (docs/Status.md).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAPTERS_KEY_PREFIX, chapterOutcomeLine, removalLines, removedChapters } from "./chapter-outcome";
import { chaptersChangedSincePublish, nothingNew, publishSummary } from "./publish-view";

const course = (f: string) => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course", f), "utf8");
/** The Chapters section page (course-map-v3 step 2a: chapter management moved here from the overview). */
const chaptersPage = () => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/s/chapters/page.tsx"), "utf8");
const now = Date.parse("2026-11-27T12:00:00Z");
const base = "a".repeat(40);

describe("the Chapters panel's outcome line (CH.1)", () => {
  it("[CH.1] on its way; waiting for changes made on GitHub; done with History's line and where it shows; refused with the reason", () => {
    expect(chapterOutcomeLine({ status: "queued", result: null, finished_at: null }, now)!.text).toMatch(/^Saving the chapter change…/);
    expect(chapterOutcomeLine({ status: "retry", result: null, last_error: "waiting while changes made on GitHub are checked", finished_at: null }, now)!.text).toMatch(/^Waiting: changes made to the course on GitHub/);
    const done = (op: string, summary: string) => chapterOutcomeLine({ status: "done", result: { summary }, finished_at: "2026-11-27T11:59:00Z", payload: { op: { op } } }, now);
    expect(done("renameChapter", "Renamed chapter 3 to “Gases” (was “Gas”)")).toEqual({ text: "Renamed chapter 3 to “Gases” (was “Gas”). The website follows at your next Publish.", tone: "text-ok" });
    expect(done("moveChapter", "Moved “Gases” up to chapter 2")!.text).toBe("Moved “Gases” up to chapter 2. The website follows at your next Publish.");
    expect(done("removeChapter", "Removed chapter 3, “Gases”, and its 5 pages")!.text).toBe("Removed chapter 3, “Gases”, and its 5 pages. Any of its pages on the website come off at your next Publish.");
    expect(chapterOutcomeLine({ status: "refused", result: { reason: "that chapter is no longer in the course" }, finished_at: "2026-11-27T11:59:00Z" }, now)!.text)
      .toBe("Nothing was changed: that chapter is no longer in the course.");
    expect(chapterOutcomeLine({ status: "failed", result: null, finished_at: "2026-11-27T11:59:00Z" }, now)!.tone).toBe("text-danger");
    expect(chapterOutcomeLine({ status: "done", result: {}, finished_at: "2026-11-27T11:49:00Z" }, now)).toBeNull();
    expect(chapterOutcomeLine(null, now)).toBeNull();
    expect(CHAPTERS_KEY_PREFIX).toBe("courseop:chapters:");
  });
});

describe("removed chapters that can come back (CH.2)", () => {
  const row = (id: string, op: unknown, result: unknown, at: string) => ({ id, op, result, finished_at: at });
  it("[CH.2] a done removal not listed again and not restored since; the newest removal of a place only; a listed place never", () => {
    const rows = [
      row("r1", { op: "removeChapter", slug: "gases" }, { base, summary: "Removed chapter 3, “Gases”, and its 5 pages" }, "2026-11-27T10:00:00Z"),
      row("r2", { op: "removeChapter", slug: "atoms" }, { base: "b".repeat(40), summary: "Removed chapter 1, “Atoms”" }, "2026-11-27T11:00:00Z"),
      row("r3", { op: "restoreChapter", slug: "atoms", fromCommit: "b".repeat(40) }, { summary: "Brought back" }, "2026-11-27T11:30:00Z"),
      row("r4", { op: "removeChapter", slug: "bonds" }, { base: "c".repeat(40) }, "2026-11-27T09:00:00Z"),
      row("r5", { op: "removeChapter", slug: "gases" }, { base: "d".repeat(40) }, "2026-11-26T09:00:00Z"),
      row("r6", { op: "removeChapter", slug: "kinetics" }, { summary: "no base" }, "2026-11-27T09:30:00Z"),
    ];
    const list = removedChapters(rows, new Set(["bonds"]));
    expect(list.map((r) => r.id)).toEqual(["r1"]);
    expect(list[0]!.line).toBe("Removed chapter 3, “Gases”, and its 5 pages");
  });
});

describe("the confirmation before a removal says what happens to the pages (CH.3)", () => {
  const pages = ["concepts/gases.md", "study-guide/gases.md", "slides/gases.slides.md"];
  it("[CH.3] how many pages, which are private, which are on the website and when they come off, what stays, how to bring it back", () => {
    const lines = removalLines({ pages, onWebsite: new Set(["study-guide/gases.md"]), privatePages: new Set(["concepts/gases.md"]), others: 2, pictures: 1, computer: null, only: false });
    expect(lines).toEqual([
      "Its 3 pages are removed with it (1 of them is a planning page, public but not listed).",
      "1 of them is on the website now. The website keeps it until your next Publish, which takes it off.",
      "2 other pages in its own folders stay in the course, listed under Course.",
      "The 1 picture its pages use stays among the course’s assets.",
      "If someone is writing in one of its pages right now, what they save afterwards isn’t lost: it waits in Needs you, with a way to bring the chapter back.",
      "You can bring it back afterwards: under Removed chapters in this panel, Bring it back puts it back at its old place, with its pages as they are now.",
    ]);
    const quiet = removalLines({ pages: pages.slice(1), onWebsite: new Set(), privatePages: new Set(), others: 0, pictures: 0, computer: "Ana’s", only: true });
    expect(quiet).toContain("None of them is on the website.");
    expect(quiet).toContain("The course is on Ana’s computer: when it is brought back, this chapter’s pages from there are left out (and named).");
    expect(quiet).toContain("It is the course’s only chapter: the course has none until you add one.");
    expect(removalLines({ pages: [], onWebsite: new Set(), privatePages: new Set(), others: 0, pictures: 0, computer: null, only: false })[0]).toBe("It has no pages yet.");
  });
});

describe("Publish after a rename or a move (CH.4)", () => {
  const pub = { title: "Chem", units: [{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }] };
  it("[CH.4] a published chapter renamed or moved is something new to put up; an unpublished chapter's change isn't", () => {
    expect(chaptersChangedSincePublish({ units: [{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }] }, pub)).toBe(false);
    expect(chaptersChangedSincePublish({ units: [{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "The Gas Laws" }] }, pub)).toBe(true);
    expect(chaptersChangedSincePublish({ units: [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }] }, pub)).toBe(true);
    // A new chapter between them (its pages going up are counted apart), or a draft chapter renamed: nothing here.
    expect(chaptersChangedSincePublish({ units: [{ slug: "atoms", title: "Atoms" }, { slug: "new", title: "N" }, { slug: "gases", title: "Gases" }] }, pub)).toBe(false);
    expect(chaptersChangedSincePublish({ units: [{ slug: "atoms", title: "Atoms" }] }, pub)).toBe(false);
    expect(chaptersChangedSincePublish({ units: [] }, undefined)).toBe(false);
    expect(chaptersChangedSincePublish({ units: [] }, null)).toBe(false);
    expect(nothingNew({ goingUp: 0, comingOff: 0, otherChanges: 0, onWebsite: 3, siteFailed: false, chaptersChanged: true })).toBe(false);
    expect(publishSummary({ saving: 0, goingUp: 0, comingOff: 0, otherChanges: 0, onWebsite: 3, chaptersChanged: true, chapterDrafts: 0, courseDrafts: [] }))
      .toBe("Publish will update the chapters' titles and order on the website.");
  });
});

describe("the wiring (CH.5, CH.6)", () => {
  const actions = course("actions.ts");
  const page = chaptersPage();
  const list = course("chapter-list.tsx");
  it("[CH.5] owner or deputy only (the committer's own check), each action one course operation keyed by a per-page nonce and the chapter's place name", () => {
    expect(actions).toMatch(/async function queueChapterOp[\s\S]*?can\(role, "edit\.course-files"\)[\s\S]*?parseCourseOp\(raw\)[\s\S]*?queueCourseOp\(packageId, user\.id, op!, CHAPTERS_TAG, `\$\{nonce\}:\$\{verb\}:/);
    expect(actions).toMatch(/moveChapterAction[\s\S]*?dir === "up" \? \{ before: beside \} : \{ after: beside \}/);
    expect(actions).toMatch(/removeChapterAction[\s\S]*?form\.get\("confirmed"\) !== "yes"/);
    expect(actions).toMatch(/restoreRemovedChapterAction[\s\S]*?can\(role, "edit\.course-files"\)[\s\S]*?`restore:\$\{removalId\}`/);
    // The controls exist only for the people who may use them.
    expect(page).toMatch(/const mayEdit = can\(role, "edit\.course-files"\)/);
    expect(page).toMatch(/\{mayEdit \? \(\s*<div className="panel p-4" data-testid="chapters-panel">[\s\S]*?<ChapterList /);
    expect(page).toMatch(/removal: mayEdit \? removalLines\(/);
  });
  it("[CH.6] a removal is asked first, Keep it focused; the buttons wait while a chapter change is on its way", () => {
    expect(list).toMatch(/<dialog[\s\S]*?showModal|showModal[\s\S]*?<dialog/);
    expect(list).toMatch(/onClick=\{onKeep\} autoFocus>Keep it/);
    // The title the person saw goes with a removal (a chapter renamed or replaced meanwhile isn't removed).
    expect(list).toMatch(/name="was" value=\{row\.title\}/);
    expect(actions).toMatch(/op: "removeChapter", slug, \.\.\.\(was \? \{ was \} : \{\}\)/);
    expect(list).toMatch(/disabled=\{busy \|\| !prev\}/);
    // Add chapters first, above the list (owner 2026-11-27), then the chapters, then the removed ones.
    const body = list.slice(list.indexOf("export function ChapterList"));
    expect(body.indexOf("{add}")).toBeLessThan(body.indexOf("<ol"));
    expect(body.indexOf("<ol")).toBeLessThan(body.indexOf("removed-chapters"));
    expect(page).toMatch(/<ChapterList [^>]*add=\{\(\s*<section id="add-chapters"/);
    expect(page).not.toMatch(/>Chapters<\/h3>/);
    expect(list).toMatch(/disabled=\{busy \|\| !next\}/);
  });
});
