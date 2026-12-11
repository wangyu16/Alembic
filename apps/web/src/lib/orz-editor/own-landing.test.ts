/**
 * 2026-11-12 hands-on check (HIGH): one teacher alone on a slides page types, the save lands ("Saved to the course"),
 * types again and presses Save now: Needs you showed "Two versions of 'Introduction · Slides'". The editor's version
 * moved on only when the saved text came back as a live update, a few seconds after "Saved to the course"; Save now
 * in between was sent from the version before the save that had just landed, and a whole-page kind (slides, handouts)
 * can never combine two changes. These tests run the editor's saving against a course that applies the real version
 * rule, with the live update not (yet) arrived.
 */
import { describe, expect, it } from "vitest";
import type { SendResult } from "@/lib/device-save/scheduler";
import { rebasedKept, sendAndConfirm, type OwnLanded } from "./own-landing";
import { Course, openEditor } from "./own-landing.harness";

const PAGES = [
  ["slides", "slides/introduction.slides.md", "{{nyml\nkind: slides\ntitle: Introduction\n}}\n\n## Learning objectives\n- One\n\n---\n\n## Summary\n- Key point\n"],
  ["study guide", "study-guide/introduction.md", "{{nyml\ntitle: Introduction\n}}\n\n# Introduction\n\n## Gases\nText.\n\n## Summary\nKey point.\n"],
  ["paged", "handouts/lab-safety.paged.md", "{{nyml\ntitle: Lab safety\n}}\n\n# Lab safety\n\nGoggles on.\n"],
] as const;

describe("Save now right after a save landed (one person alone)", () => {
  for (const [name, path, text] of PAGES) {
    it(`${name}: no Two versions item, and the course has the newest text`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: true });
      ed.type(text + " FIX CHECK A");
      await ed.autosave();
      expect(ed.status).toBe("synced"); // "Saved to the course"
      ed.type(text + " FIX CHECK A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(0);
      expect(course.text).toBe(text + " FIX CHECK A B");
      expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "landed"]);
    });
  }

  it("Save now pressed while the autosave is still on its way goes from the autosave's version", async () => {
    const [, path, text] = PAGES[0];
    const course = new Course(path, text);
    const ed = await openEditor(course, { learnsOwnVersion: true });
    ed.type(text + " A");
    const auto = ed.autosave(); // not awaited: Save now comes while it waits for the worker
    ed.type(text + " A B");
    await ed.saveNow();
    await auto;
    expect(course.bothChanged).toBe(0);
    expect(course.text).toBe(text + " A B");
  });

  for (const [name, path, text] of PAGES) {
    it(`${name}, before the fix (the version moved only with the live update): the same steps made a Two versions item`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: false });
      ed.type(text + " A");
      await ed.autosave();
      ed.type(text + " A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(1);
    });
  }
});

describe("Save now right after a save landed, learnt through the server's wait (save speed, 2026-12-08)", () => {
  for (const [name, path, text] of PAGES) {
    it(`[SP.4] ${name}: "Saved" only once the course has it, no Two versions item, the newest text`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: true, waits: true });
      ed.type(text + " FIX CHECK A");
      await ed.autosave();
      expect(ed.status).toBe("synced");
      expect(course.rows.every((r) => r.status === "done")).toBe(true); // "Saved to the course" came after the worker wrote it
      ed.type(text + " FIX CHECK A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(0);
      expect(course.text).toBe(text + " FIX CHECK A B");
    });
  }
});

describe("sendAndConfirm", () => {
  const d = { text: "t", baseVersion: null };
  it("learns nothing for a sync not written yet, refused, or combined", async () => {
    const seen: OwnLanded[] = [];
    const base = { send: async () => ({ ok: true }) as SendResult, sleep: async () => {}, onOwnVersion: (l: OwnLanded) => { seen.push(l); }, maxWaitMs: 3000 };
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "pending", ownLanded: async () => ({ version: "v", commit: null }) });
    await sendAndConfirm(d, "x", { ...base, send: async () => ({ ok: false, retryable: true, reason: "offline" }), syncStatus: async () => "done", ownLanded: async () => ({ version: "v", commit: null }) });
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => null });
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => { throw new Error("network"); } });
    expect(seen).toEqual([]);
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => ({ version: "v", commit: "c" }) });
    expect(seen).toEqual([{ version: "v", commit: "c" }]);
  });
});

describe("rebasedKept (audit 1 MEDIUM-1)", () => {
  const rec = (text: string, extra: Partial<{ baseVersion: string | null; synced: boolean; userId: string }> = {}) => ({ key: "k", text, baseVersion: "v0", synced: false, userId: "u", savedAt: 1, private: false, ...extra });
  const a = { sentText: "A", sentFrom: "v0", lastKeptHere: "A B", userId: "u", version: "v1" };
  it("moves only the text this tab kept after its save, by this person, unsent, from the version the save went from", () => {
    expect(rebasedKept(rec("A B"), a)?.baseVersion).toBe("v1");
    expect(rebasedKept(rec("other tab's text"), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { userId: "someone else" }), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { synced: true }), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { baseVersion: "v9" }), a)).toBeUndefined();
    expect(rebasedKept(rec("A"), { ...a, lastKeptHere: "A" })).toBeUndefined(); // the sent text itself: onSynced's
    expect(rebasedKept(rec("A B"), { ...a, lastKeptHere: null })).toBeUndefined();
    expect(rebasedKept(null, a)).toBeUndefined();
  });
});

describe("sendAndConfirm through the server's wait (save speed, 2026-12-08)", () => {
  const d = { text: "t", baseVersion: null };
  type W = { status: "pending" | "done" | "none"; own?: OwnLanded | null };
  const setup = (answers: Array<W | Error>) => {
    const seen: OwnLanded[] = [];
    const asked = { wait: 0, status: 0, own: 0, slept: [] as number[] };
    const x = {
      send: async () => ({ ok: true }) as SendResult,
      waitLanded: async () => { asked.wait++; const a = answers.shift() ?? { status: "pending" }; if (a instanceof Error) throw a; return a; },
      syncStatus: async () => { asked.status++; return "done" as const; },
      ownLanded: async () => { asked.own++; return { version: "fallback", commit: "c" }; },
      sleep: async (ms: number) => { asked.slept.push(ms); },
      onOwnVersion: (l: OwnLanded) => { seen.push(l); },
    };
    return { x, seen, asked };
  };

  it("[SP.4] one request: done with its version, no polling, no separate ask, no fixed wait first", async () => {
    const { x, seen, asked } = setup([{ status: "done", own: { version: "v", commit: "c" } }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([{ version: "v", commit: "c" }]);
    expect(asked).toEqual({ wait: 1, status: 0, own: 0, slept: [] });
  });

  it("[SP.4] still on its way after one wait: asked again; done without a version of its own (combined): nothing adopted", async () => {
    const { x, seen, asked } = setup([{ status: "pending" }, { status: "done", own: null }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([]);
    expect(asked.wait).toBe(2);
    expect(asked.own).toBe(0);
  });

  it("[SP.4] the version not learnt by the wait: asked the older way (ownLandedVersionAction stays the fallback)", async () => {
    const { x, seen, asked } = setup([{ status: "done" }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([{ version: "fallback", commit: "c" }]);
    expect(asked.own).toBe(1);
  });

  it("[SP.4] the wait fails (an older server, the network): polled as before", async () => {
    const { x, seen, asked } = setup([new Error("404")]);
    await sendAndConfirm(d, "s", x);
    expect(asked.status).toBe(1);
    expect(asked.slept[0]).toBe(600);
    expect(seen).toEqual([{ version: "fallback", commit: "c" }]);
  });

  it("[SP.4] a save that never lands stops waiting after the bound and counts as sent (a slow worker never holds the person)", async () => {
    const { x, asked } = setup([]);
    const r = await sendAndConfirm(d, "s", { ...x, maxWaitMs: 30_000 });
    expect(r.ok).toBe(true);
    expect(asked.wait).toBe(3);
    expect(asked.status).toBe(0);
  });
});
