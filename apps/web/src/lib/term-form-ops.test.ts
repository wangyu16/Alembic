/**
 * This semester's forms' changes (owner 2026-12-09): each change goes from the page's current text and keeps all else
 * exactly; a page not in the shape is never written; and the form's text is saved through the very path typing takes
 * (the page editor's own harness: SyncScheduler, sendAndConfirm, the course's version rule).
 */
import { describe, expect, it } from "vitest";
import { coursePageText, readTermForm, TERM_FORM_STARTERS, termFormLine, writeTermForm } from "@alembic/package-contract";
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
    const set = ok(ops.setCell("schedule", two, 1, 2, ["2", "", "", "", ""], "Gases | liquids"));
    expect(set).toContain("| 2 |  | Gases \\| liquids |  |  |\n");
    expect(readTermForm("schedule", set)!.value.rows[1]![2]).toBe("Gases | liquids");
    expect(ops.setCell("schedule", set, 1, 2, ["2", "", "", "", ""], "Other")).toEqual({ ok: false, why: "changed" });
    const back = ok(ops.removeRow("schedule", set, 1, readTermForm("schedule", set)!.value.rows[1]!));
    expect(back).toBe(SCHED);
    expect(ok(ops.move("schedule", two, 1, -1, ["2", "", "", "", ""]))).toContain("| 2 |  |  |  |  |\n| 1 |");
  });
  it("office hours: a field set; the starter of before the forms becomes the fields", () => {
    const old = `${head("Office hours")}| Who | When | Where |\n|---|---|---|\n|  |  |  |\n`;
    expect(ok(ops.setField(old, "where", "", "Room 214"))).toBe(`${head("Office hours")}**Who:**\n\n**When:**\n\n**Where:** Room 214\n\n**How to book:**\n`);
  });
  it("office hours and links in the shape of before 2026-12-10 (lists) still open as the form; the next real change writes each field and link as its own paragraph, nothing else changed", () => {
    const oh = `${head("Office hours")}Come by.\n\n- **Who:** Dr. Lee\n- **When:** Mon 2–4 pm\n- **Where:** Room 401\n- **How to book:** Drop in\n`;
    expect(readTermForm("office-hours", oh)).toMatchObject({ start: "shape", legacy: true, value: { intro: "Come by.", where: "Room 401" } });
    // Not a change: never rewritten.
    expect(ops.setField(oh, "where", "Room 401", "Room 401")).toEqual({ ok: false, why: "unchanged" });
    const next = ok(ops.setField(oh, "where", "Room 401", "Room 512"));
    expect(next).toBe(`${head("Office hours")}Come by.\n\n**Who:** Dr. Lee\n\n**When:** Mon 2–4 pm\n\n**Where:** Room 512\n\n**How to book:** Drop in\n`);
    expect(readTermForm("office-hours", next)).toMatchObject({ start: "shape", value: { who: "Dr. Lee", when: "Mon 2–4 pm", where: "Room 512", book: "Drop in" } });
    expect(readTermForm("office-hours", next)!.legacy).toBeUndefined();
    const ln = `${head("Links")}- [A](https://a.example)\n- [B \\[2\\]](https://b.example)\n`;
    expect(readTermForm("links", ln)).toMatchObject({ legacy: true, value: { links: [{ title: "A" }, { title: "B [2]" }] } });
    expect(ok(ops.addLink(ln, { title: "C", url: "https://c.example" }))).toBe(`${head("Links")}[A](https://a.example)\n\n[B \\[2\\]](https://b.example)\n\n[C](https://c.example)\n`);
  });
  it("links: added, edited, moved; a title's brackets are written so they read back", () => {
    const L = `${head("Links")}${TERM_FORM_STARTERS.links}`;
    const two = ok(ops.addLink(L, { title: "Text [2nd ed.]", url: "https://book.example/x" }));
    expect(two).toContain("\n\n[Text \\[2nd ed.\\]](https://book.example/x)\n");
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
  it("a co-author's change meanwhile follows the page's own rule (a form's page combines entry by entry: a new announcement above and an edit of another are both kept); the course's text still opens as the form", async () => {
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
    expect(course.rows[0]!.result?.files[0]?.outcome).toBe("combined");
    expect(readTermForm("announcements", course.text)!.value.items).toEqual([
      { date: "2026-12-08", title: "Office hours moved", text: "" },
      ...readTermForm("announcements", mine)!.value.items,
    ]);
  });
});

// ——— every op changes only its own field (property), and finds the entry the person saw ———

/** A small seeded random source (the same cases every run). */
function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
}
const POOL = ["", "a", "Room 214", "Mon | Wed", "2–4 pm", "**bold**", "back\\slash", "Ünïcode", "x  y", "[1]", "- not a list", "#7", "|", "Ch. 1, 2"];

describe("an op changes only its own field (property, 400 cases a kind)", () => {
  it("office hours: setField changes that field; the header, the text above and the other fields stay exactly", () => {
    const r = rng(7);
    const pick = () => termFormLine(POOL[Math.floor(r() * POOL.length)]);
    for (let n = 0; n < 400; n++) {
      const v = { intro: r() < 0.3 ? "Find us here." : "", who: pick(), when: pick(), where: pick(), book: pick() };
      const text = writeTermForm("office-hours", head("Office hours"), v);
      const key = (["who", "when", "where", "book"] as const)[Math.floor(r() * 4)]!;
      const next = pick();
      const res = ops.setField(text, key, v[key], next);
      if (!res.ok) { expect(res.why).toBe("unchanged"); expect(next).toBe(v[key]); continue; }
      expect(res.text.startsWith(head("Office hours"))).toBe(true);
      expect(readTermForm("office-hours", res.text)!.value).toEqual({ ...v, [key]: next });
    }
  });
  it("tables: setCell changes that one cell, also when a co-author added a row above meanwhile (found where it is now)", () => {
    const r = rng(11);
    const pick = () => termFormLine(POOL[Math.floor(r() * POOL.length)]);
    for (let n = 0; n < 400; n++) {
      const rows = Array.from({ length: 1 + Math.floor(r() * 5) }, (_, i) => [String(i + 1), pick(), pick(), pick(), pick()]);
      const seen = writeTermForm("schedule", head("Schedule"), { intro: "", rows });
      const i = Math.floor(r() * rows.length), k = 1 + Math.floor(r() * 4);
      const meanwhile = r() < 0.5;
      const now = meanwhile ? writeTermForm("schedule", head("Schedule"), { intro: "", rows: [["0", "", "", "", ""], ...rows] }) : seen;
      const next = pick();
      const res = ops.setCell("schedule", now, i, k, rows[i]!, next);
      const before = readTermForm("schedule", now)!.value.rows;
      if (!res.ok) { expect(res.why).toBe("unchanged"); continue; }
      const after = readTermForm("schedule", res.text)!.value.rows;
      const at = meanwhile ? i + 1 : i;
      expect(after).toEqual(before.map((row, j) => (j === at ? row.map((c, m) => (m === k ? next : c)) : row)));
    }
  });
  it("links and announcements: an edit changes that entry only", () => {
    const r = rng(23);
    for (let n = 0; n < 400; n++) {
      const links = Array.from({ length: 1 + Math.floor(r() * 5) }, (_, i) => ({ title: `Link ${i} ${POOL[Math.floor(r() * POOL.length)]}`.trim(), url: `https://x.example/${i}` }));
      const text = writeTermForm("links", head("Links"), { intro: "", links });
      const i = Math.floor(r() * links.length);
      const now = { title: `New ${n}`, url: `https://y.example/${n}` };
      const res = ops.editLink(text, i, links[i]!, now);
      expect(readTermForm("links", ok(res))!.value.links).toEqual(links.map((l, j) => (j === i ? now : l)));
    }
    const items = readTermForm("announcements", ANN)!.value.items;
    const t = ok(ops.editAnnouncement(ANN, 1, items[1]!, { ...items[1]!, text: "Changed." }));
    expect(readTermForm("announcements", t)!.value.items).toEqual([items[0], { ...items[1]!, text: "Changed." }]);
  });
});

describe("adversarial: an entry the person saw, after a co-author's change meanwhile", () => {
  const A = `${head("Assignments")}| Assignment | Due | Notes |\n|---|---|---|\n| Problem set 1 |  | Ch. 1 |\n| Lab report |  |  |\n`;
  it("a row added above: the cell goes into the row the person typed in, never the new row with the same empty cell", () => {
    const seen = readTermForm("assignments", A)!.value.rows;
    // A co-author added an empty row at the top: the row now at the person's place has the same empty Due.
    const now = A.replace("|---|---|---|\n", "|---|---|---|\n|  |  |  |\n");
    expect(readTermForm("assignments", now)!.value.rows.map((x) => x[0])).toEqual(["", "Problem set 1", "Lab report"]);
    const t = ok(ops.setCell("assignments", now, 1, 1, seen[1]!, "Oct 3"));
    expect(readTermForm("assignments", t)!.value.rows).toEqual([["", "", ""], ["Problem set 1", "", "Ch. 1"], ["Lab report", "Oct 3", ""]]);
  });
  it("the row is there twice now (can't tell which): refused, nothing written", () => {
    const twice = `${head("Assignments")}| Assignment | Due | Notes |\n|---|---|---|\n| Quiz |  |  |\n| Quiz |  |  |\n| Quiz |  |  |\n`;
    expect(ops.removeRow("assignments", twice, 5, ["Quiz", "", ""])).toEqual({ ok: false, why: "changed" });
    expect(ops.move("assignments", twice, 7, -1, ["Quiz", "", ""])).toEqual({ ok: false, why: "changed" });
  });
  it("another cell of the same row changed meanwhile: this cell is still set (both kept); this cell changed: refused", () => {
    const seen = readTermForm("assignments", A)!.value.rows[0]!;
    const notes = ok(ops.setCell("assignments", A, 0, 2, seen, "Ch. 1–2"));
    expect(readTermForm("assignments", ok(ops.setCell("assignments", notes, 0, 1, seen, "Sep 4")))!.value.rows[0]).toEqual(["Problem set 1", "Sep 4", "Ch. 1–2"]);
    expect(ops.setCell("assignments", notes, 0, 2, seen, "Ch. 3")).toEqual({ ok: false, why: "changed" });
  });
  it("a link removed above the one being edited: the edit still lands on it; one removed: Remove of it is refused", () => {
    const L = `${head("Links")}- [A](https://a.example)\n- [B](https://b.example)\n- [C](https://c.example)\n`;
    const noA = ok(ops.removeAt("links", L, 0, { title: "A", url: "https://a.example" }));
    const t = ok(ops.editLink(noA, 2, { title: "C", url: "https://c.example" }, { title: "C2", url: "https://c.example" }));
    expect(readTermForm("links", t)!.value.links.map((l) => l.title)).toEqual(["B", "C2"]);
    expect(ops.removeAt("links", noA, 0, { title: "A", url: "https://a.example" })).toEqual({ ok: false, why: "changed" });
  });
});
