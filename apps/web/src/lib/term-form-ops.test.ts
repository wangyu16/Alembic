/**
 * This semester's forms' changes (owner 2026-12-09): each change goes from the page's current text and keeps all else
 * exactly; a page not in the shape is never written; and the form's text is saved through the very path typing takes
 * (the page editor's own harness: SyncScheduler, sendAndConfirm, the course's version rule).
 */
import { describe, expect, it } from "vitest";
import { coursePageText, readTermForm, TERM_FORM_STARTERS } from "@alembic/package-contract";
import { Course, openEditor } from "@/lib/orz-editor/own-landing.harness";
import * as ops from "./term-form-ops";

const head = (title: string) => coursePageText(`${title} — Fall 2026`, "doc-abc123");
const ANN = `${head("Announcements")}## Midterm moved\n\n*2026-12-05*\n\nIt is on **Friday** now.\n\n## Welcome\n\n*2026-08-20*\n`;
const ok = (r: ops.FormEdit) => { if (!r.ok) throw new Error(`refused: ${r.why}`); return r.text; };

describe("announcements", () => {
  it("post goes at its date's place, newest first; the header and the others stay exactly", () => {
    const t = ok(ops.postAnnouncement(ANN, { date: "2026-11-01", title: "Lab closed", text: "" }));
    expect(t).toBe(`${head("Announcements")}## Midterm moved\n\n*2026-12-05*\n\nIt is on **Friday** now.\n\n## Lab closed\n\n*2026-11-01*\n\n## Welcome\n\n*2026-08-20*\n`);
    expect(readTermForm("announcements", t)?.value.items.map((a) => a.title)).toEqual(["Midterm moved", "Lab closed", "Welcome"]);
  });
  it("edit keeps its place; a new date moves it; a stale edit (changed meanwhile) is refused", () => {
    const items = readTermForm("announcements", ANN)!.value.items;
    const same = ok(ops.editAnnouncement(ANN, 1, items[1]!, { ...items[1]!, text: "Hello." }));
    expect(readTermForm("announcements", same)!.value.items[1]!.text).toBe("Hello.");
    const moved = ok(ops.editAnnouncement(ANN, 1, items[1]!, { ...items[1]!, date: "2026-12-24" }));
    expect(readTermForm("announcements", moved)!.value.items.map((a) => a.title)).toEqual(["Welcome", "Midterm moved"]);
    expect(ops.editAnnouncement(same, 1, items[1]!, { ...items[1]!, title: "X" })).toEqual({ ok: false, why: "changed" });
  });
  it("remove, then Undo puts it back exactly", () => {
    const items = readTermForm("announcements", ANN)!.value.items;
    const gone = ok(ops.removeAt("announcements", ANN, 0, items[0]!));
    expect(readTermForm("announcements", gone)!.value.items.map((a) => a.title)).toEqual(["Welcome"]);
    expect(ok(ops.restoreAt("announcements", gone, 0, items[0]!))).toBe(ANN);
  });
  it("the first post on an untouched starter of before the forms replaces it; on a new item's page it simply adds", () => {
    const old = `${head("Announcements")}Newest first.\n\n## Welcome\n\n`;
    expect(ok(ops.postAnnouncement(old, { date: "2026-12-01", title: "Hi", text: "" }))).toBe(`${head("Announcements")}## Hi\n\n*2026-12-01*\n`);
    expect(ok(ops.postAnnouncement(`${head("Announcements")}${TERM_FORM_STARTERS.announcements}`, { date: "2026-12-01", title: "Hi", text: "" }))).toBe(`${head("Announcements")}## Hi\n\n*2026-12-01*\n`);
  });
  it("removing the last entry under a text above is refused (the page would open as text next time)", () => {
    const t = `${head("Announcements")}Read these weekly.\n\n## A\n\n*2026-01-01*\n`;
    expect(ops.removeAt("announcements", t, 0, { date: "2026-01-01", title: "A", text: "" })).toEqual({ ok: false, why: "would-leave-shape" });
  });
});

describe("a page edited out of the shape is never written by the form", () => {
  it("every change refuses and the text stays as it is", () => {
    const hand = `${head("Schedule")}Week 1: gases. Week 2: liquids.\n`;
    expect(ops.addRow("schedule", hand)).toEqual({ ok: false, why: "not-shape" });
    expect(ops.setField(`${head("Office hours")}Ask me after class.\n`, "who", "", "Me")).toEqual({ ok: false, why: "not-shape" });
    expect(ops.addLink(`${head("Links")}- [A](https://a.b) my note\n`, { title: "B", url: "https://c.d" })).toEqual({ ok: false, why: "not-shape" });
  });
});

describe("tables, office hours, links", () => {
  const SCHED = `${head("Schedule")}${TERM_FORM_STARTERS.schedule}`;
  it("schedule: a new row takes the next week; a cell is set only while it is what the person saw", () => {
    const two = ok(ops.addRow("schedule", SCHED));
    expect(readTermForm("schedule", two)!.value.rows.map((r) => r[0])).toEqual(["1", "2"]);
    const set = ok(ops.setCell("schedule", two, 1, 2, "", "Gases | liquids"));
    expect(set).toContain("| 2 |  | Gases \\| liquids |  |  |\n");
    expect(readTermForm("schedule", set)!.value.rows[1]![2]).toBe("Gases | liquids");
    expect(ops.setCell("schedule", set, 1, 2, "", "Other")).toEqual({ ok: false, why: "changed" });
    const back = ok(ops.removeRow("schedule", set, 1, readTermForm("schedule", set)!.value.rows[1]!));
    expect(back).toBe(SCHED);
    expect(ok(ops.move("schedule", two, 1, -1, ["2", "", "", "", ""]))).toContain("| 2 |  |  |  |  |\n| 1 |");
  });
  it("office hours: a field set; the starter of before the forms becomes the fields", () => {
    const old = `${head("Office hours")}| Who | When | Where |\n|---|---|---|\n|  |  |  |\n`;
    expect(ok(ops.setField(old, "where", "", "Room 214"))).toBe(`${head("Office hours")}- **Who:**\n- **When:**\n- **Where:** Room 214\n- **How to book:**\n`);
  });
  it("links: added, edited, moved; a title's brackets are written so they read back", () => {
    const L = `${head("Links")}${TERM_FORM_STARTERS.links}`;
    const two = ok(ops.addLink(L, { title: "Text [2nd ed.]", url: "https://book.example/x" }));
    expect(two).toContain("- [Text \\[2nd ed.\\]](https://book.example/x)\n");
    expect(readTermForm("links", two)!.value.links[1]).toEqual({ title: "Text [2nd ed.]", url: "https://book.example/x" });
    const moved = ok(ops.move("links", two, 1, -1, { title: "Text [2nd ed.]", url: "https://book.example/x" }));
    expect(readTermForm("links", moved)!.value.links.map((l) => l.title)).toEqual(["Text [2nd ed.]", "A useful site"]);
  });
});

describe("saved through the page editor's own path (the harness its tests use)", () => {
  const path = "current/fall-2026/announcements.md";
  it("a form change is kept, sent and lands as typing does; Save now right after lands the next one with no Two versions", async () => {
    const course = new Course(path, ANN);
    const ed = await openEditor(course, { learnsOwnVersion: true, waits: true });
    const first = ok(ops.postAnnouncement(ANN, { date: "2026-12-07", title: "Quiz on Monday", text: "" }));
    ed.type(first);
    await ed.autosave();
    expect(ed.status).toBe("synced");
    expect(course.text).toBe(first);
    const second = ok(ops.removeAt("announcements", first, 2, { date: "2026-08-20", title: "Welcome", text: "" }));
    ed.type(second);
    await ed.saveNow();
    expect(course.text).toBe(second);
    expect(course.bothChanged).toBe(0);
    expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "landed"]);
  });
  it("a co-author's change meanwhile follows the page's own rule (a term page is one block: both versions kept, as when typing); the course's text still opens as the form", async () => {
    const course = new Course(path, ANN);
    const ed = await openEditor(course, { learnsOwnVersion: true, waits: true });
    // A co-author's save lands first: a new announcement at the top.
    const theirs = ok(ops.postAnnouncement(ANN, { date: "2026-12-08", title: "Office hours moved", text: "" }));
    course.text = theirs;
    await course.record(theirs);
    // The form's change, made from the text this editor had: the oldest entry's text.
    const mine = ok(ops.editAnnouncement(ANN, 1, { date: "2026-08-20", title: "Welcome", text: "" }, { date: "2026-08-20", title: "Welcome", text: "Glad you're here." }));
    ed.type(mine);
    await ed.saveNow();
    expect(course.rows[0]!.result?.files[0]?.outcome).toBe("both-changed");
    expect([theirs, mine]).toContain(course.text);
    expect(readTermForm("announcements", course.text)).not.toBeNull();
  });
});
