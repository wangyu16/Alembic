/**
 * 2026-12-11 (a screenshot run): select-all in the page editor, then typing or pasting, replaced the folded "Document
 * settings" line too, and pages were saved without their `{{nyml}}` header (their uid, title, theme). The course keeps
 * the header (`keepPageHeader`, course committer); these tests run the open editor's saving against a course that does
 * so: the screen gets the header back, the editor goes on from the course's version, and nothing becomes Needs you.
 */
import { describe, expect, it } from "vitest";
import { pageUid } from "@alembic/package-ops";
import { Course, openLiveEditor } from "./own-landing.harness";

const UID = "doc-aaaaaaaaaaaaaaaa";
const HEAD = `{{nyml\nkind: document\nformat: 1\ntitle: Gases\nuid: ${UID}\ntheme: paper\n}}`;
const PAGE = `${HEAD}\n\n# Gases\n\n## Pressure\n\nText.\n`;
const PATH = "units/gases/study-guide.md";
const uidOf = pageUid;

describe("the page's header survives select-all in the open editor", () => {
  it("select-all and type: the course keeps the header, the screen shows it again, the next save lands as typed", async () => {
    const course = new Course(PATH, PAGE);
    const ed = await openLiveEditor(course);
    ed.typeText("Hello");
    await ed.saveNow();
    expect(course.text).toBe(`${HEAD}\n\nHello`);
    expect(ed.getText()).toBe(course.text); // brought in after the save, as after a combined one
    expect(course.bothChanged).toBe(0);
    ed.typeText(`${course.text} world`);
    await ed.saveNow();
    expect(course.text).toBe(`${HEAD}\n\nHello world`);
    expect(course.rows.at(-1)!.result!.files[0]!.outcome).toBe("landed");
    expect(course.bothChanged).toBe(0);
  });

  it("delete everything, then type: the header stays", async () => {
    const course = new Course(PATH, PAGE);
    const ed = await openLiveEditor(course);
    ed.typeText("");
    await ed.saveNow();
    expect(course.text).toBe(`${HEAD}\n`);
    ed.typeText(`${ed.getText()}\nNew start.\n`);
    await ed.saveNow();
    expect(uidOf(course.text)).toBe(UID);
    expect(course.text.endsWith("New start.\n")).toBe(true);
    expect(course.bothChanged).toBe(0);
  });

  it("paste another page's whole text: its uid is never taken", async () => {
    const course = new Course(PATH, PAGE);
    const ed = await openLiveEditor(course);
    ed.typeText(`{{nyml\nkind: document\nformat: 1\ntitle: Liquids\nuid: doc-bbbbbbbbbbbbbbbb\n}}\n\n# Liquids\n`);
    await ed.saveNow();
    expect(uidOf(course.text)).toBe(UID);
    expect(uidOf(ed.getText())).toBe(UID);
    expect(course.text).not.toContain("doc-bbbbbbbbbbbbbbbb");
  });

  it("typing goes on while the save is on its way: the header and the newer typing both stay", async () => {
    const course = new Course(PATH, PAGE);
    const ed = await openLiveEditor(course);
    const release = course.hold();
    ed.typeText("Hello");
    const saving = ed.saveNow();
    ed.typeText("Hello there");
    await release();
    await saving;
    await ed.saveNow();
    expect(course.text).toBe(`${HEAD}\n\nHello there`);
    expect(ed.getText()).toBe(course.text);
    expect(course.bothChanged).toBe(0);
  });
});
