/**
 * This semester's forms open in two tabs (or on two devices), 2026-12-08 hands-on check (HIGH): tab B saved one field;
 * tab A's form, still showing the older value, saved ANOTHER field, and the older value of the first came back
 * silently ("Tue 10–11 am" → "Mon and Wed, 2–4 pm"; "Room 512" → "Room 401").
 *
 * Run through the page editor's own saving and live updates (own-landing.harness: SyncScheduler, sendAndConfirm, the
 * version rules of remote-version.ts, a course applying the real version rule) with the form's own pieces: the field
 * session (what was typed, and the value when typing started) and the ops, applied to the editor's text at that moment.
 * The form is never redrawn in these steps: what it showed is the snapshot taken when the page opened.
 */
import { describe, expect, it } from "vitest";
import { coursePageText, readTermForm } from "@alembic/package-contract";
import { Course, openLiveEditor } from "@/lib/orz-editor/own-landing.harness";
import { readLive } from "@/lib/orz-editor/live-read";
import * as ops from "./term-form-ops";

const path = "current/fall-2026/office-hours.md";
const PAGE = `${coursePageText("Office hours — Fall 2026", "doc-abc123")}**Who:** Dr. Lee only\n\n**When:** Mon and Wed, 2–4 pm\n\n**Where:** Room 401\n\n**How to book:** Drop in\n`;
/** The same page in the shape of before 2026-12-10 (one list: the four fields one block). */
const LEGACY = `${coursePageText("Office hours — Fall 2026", "doc-abc123")}- **Who:** Dr. Lee only\n- **When:** Mon and Wed, 2–4 pm\n- **Where:** Room 401\n- **How to book:** Drop in\n`;
const ok = (r: ops.FormEdit) => { if (!r.ok) throw new Error(`refused: ${r.why}`); return r.text; };
const fields = (t: string) => readTermForm("office-hours", t)!.value;

/** The person types in a field of a form drawn once (`shown`), then leaves it: the change goes to `ed`'s text as it is now. */
function typeInField(ed: { getText(): string; typeText(t: string): boolean }, shown: ReturnType<typeof fields>, key: "who" | "when" | "where" | "book") {
  let s: ops.FieldSession | null = { was: shown[key], draft: shown[key] }; // focus: the value when typing started
  return {
    type: (draft: string) => { s = { ...s!, draft }; },
    /** The page's value of the field now, as the form follows it while drawn (a co-author's version came in). */
    follow: (value: string) => { s = ops.followPage(s, value); },
    leave: (): ops.FormEdit | null => {
      const c = ops.leaveField(s!, (a, b) => a.trim() === b.trim());
      if (!c) return null;
      const r = ops.setField(ed.getText(), key, c.was, c.next);
      if (r.ok) ed.typeText(r.text);
      return r;
    },
  };
}

describe("two tabs, one office-hours page", () => {
  it("tab B saves When; tab A's form, never redrawn, saves Where: the course keeps B's When and A's Where (no Two versions)", async () => {
    const course = new Course(path, PAGE);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    const shownInA = fields(a.getText()); // drawn once, never again in this test
    const where = typeInField(a, shownInA, "where");

    b.typeText(ok(ops.setField(b.getText(), "when", "Mon and Wed, 2–4 pm", "Tue 10–11 am")));
    await b.saveNow();
    expect(fields(course.text).when).toBe("Tue 10–11 am");

    expect(await a.live()).toBe("show"); // B's version comes into A's editor (A's form isn't redrawn)
    where.type("Room 512");
    expect(where.leave()?.ok).toBe(true);
    await a.saveNow();

    expect(fields(course.text)).toMatchObject({ who: "Dr. Lee only", when: "Tue 10–11 am", where: "Room 512", book: "Drop in" });
    expect(course.bothChanged).toBe(0);
    expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "landed"]);
    // And B, when A's version comes in, shows both.
    expect(await b.live()).toBe("show");
    expect(fields(b.getText())).toMatchObject({ when: "Tue 10–11 am", where: "Room 512" });
  });

  it("the same field: A started typing in When before B's When came in; A's change is refused and B's value stays", async () => {
    const course = new Course(path, PAGE);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    const when = typeInField(a, fields(a.getText()), "when");
    when.type("Mon only");
    b.typeText(ok(ops.setField(b.getText(), "when", "Mon and Wed, 2–4 pm", "Tue 10–11 am")));
    await b.saveNow();
    await a.live();
    when.follow(fields(a.getText()).when); // typed in: keeps what was typed and where it started
    expect(when.leave()).toEqual({ ok: false, why: "changed" });
    await a.saveNow();
    expect(fields(course.text).when).toBe("Tue 10–11 am");
    expect(a.getText()).toBe(course.text);
  });

  it("a field not typed in follows the page (an open, untouched field never writes an older value back)", () => {
    const s = ops.followPage({ was: "Room 401", draft: "Room 401" }, "Room 512");
    expect(s).toEqual({ was: "Room 512", draft: "Room 512" });
    expect(ops.leaveField(s!, (x, y) => x === y)).toBeNull();
    // Typed in: it keeps its start, so the change is checked against what the person saw.
    expect(ops.followPage({ was: "Room 401", draft: "Room 4" }, "Room 512")).toEqual({ was: "Room 401", draft: "Room 4" });
  });

  it("each field its own block (2026-12-10): the same change made from the older text (the live update not in) is combined, both kept", async () => {
    const course = new Course(path, PAGE);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    b.typeText(ok(ops.setField(b.getText(), "when", "Mon and Wed, 2–4 pm", "Tue 10–11 am")));
    await b.saveNow();
    a.typeText(ok(ops.setField(a.getText(), "where", "Room 401", "Room 512")));
    await a.saveNow();
    expect(course.bothChanged).toBe(0);
    expect(fields(course.text)).toMatchObject({ when: "Tue 10–11 am", where: "Room 512" });
  });

  it("the shape of before (the four fields one list, one block): the same change from the older text kept two versions, the older When on top (why the editor must be in step, and why the shape changed)", async () => {
    const course = new Course(path, LEGACY);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    b.typeText(ok(ops.setField(b.getText(), "when", "Mon and Wed, 2–4 pm", "Tue 10–11 am")));
    await b.saveNow();
    // A's editor never got B's version (it was dropped): its form's Where change goes from the older text.
    a.typeText(ok(ops.setField(a.getText(), "where", "Room 401", "Room 512")));
    await a.saveNow();
    // The four fields are one block: the course couldn't combine, and the open editor's text went on top.
    expect(course.bothChanged).toBe(1);
    expect(fields(course.text).when).toBe("Mon and Wed, 2–4 pm");
  });

  it("a live version that can't be read at once is read again (it was dropped), so the form's next change goes from it", async () => {
    const course = new Course(path, PAGE);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    b.typeText(ok(ops.setField(b.getText(), "when", "Mon and Wed, 2–4 pm", "Tue 10–11 am")));
    await b.saveNow();
    const version = await course.record(course.text);
    let tries = 0;
    const text = await readLive(async () => (++tries < 3 ? null : { text: course.text }), { sleep: async () => {}, superseded: () => false });
    expect(tries).toBe(3);
    expect(a.applyRemote(text!, version)).toBe("show");
    a.typeText(ok(ops.setField(a.getText(), "where", "Room 401", "Room 512")));
    await a.saveNow();
    expect(fields(course.text)).toMatchObject({ when: "Tue 10–11 am", where: "Room 512" });
    expect(course.bothChanged).toBe(0);
  });
});
