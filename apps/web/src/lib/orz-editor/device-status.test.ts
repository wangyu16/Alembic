import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EDITOR_WORDS, IN_COURSE, KEPT_HERE, keptNow, OFFLINE_KEPT, REFUSED, RETRYING, SAVING, saveWords, type SaveWordsState } from "./device-status";
import { makeHooks } from "./hooks";

const at = (over: Partial<SaveWordsState>): SaveWordsState => ({ sync: { kind: "synced", at: null }, offline: false, dirty: false, saving: false, ...over });

describe("the editor's save words (FC-19 hooks.saveStatus, D-131)", () => {
  it("the routine wait on this device is calm: a neutral dot, never 'Unsaved changes'", () => {
    expect(saveWords(at({ sync: { kind: "saved" } }))).toEqual({ text: KEPT_HERE, tone: "pending" });
    expect(saveWords(at({ dirty: true }))).toEqual({ text: KEPT_HERE, tone: "pending" }); // typed, the scheduler not told yet
  });
  it("says Saving… while a save is in flight (the scheduler's or the editor's Save now)", () => {
    expect(saveWords(at({ sync: { kind: "syncing" } }))).toEqual({ text: SAVING, tone: "pending" });
    expect(saveWords(at({ sync: { kind: "saved" }, saving: true }))).toEqual({ text: SAVING, tone: "pending" });
  });
  it("green only once the course has it", () => {
    expect(saveWords(at({}))).toEqual({ text: IN_COURSE, tone: "saved" });
    expect(saveWords(at({ sync: { kind: "synced", at: 1 } })).tone).toBe("saved");
  });
  it("offline with a change waiting: kept on this device, never 'Saved' (blind re-check F3)", () => {
    expect(saveWords(at({ offline: true, sync: { kind: "saved" } }))).toEqual({ text: OFFLINE_KEPT, tone: "unsaved" });
    expect(saveWords(at({ offline: true, dirty: true }))).toEqual({ text: OFFLINE_KEPT, tone: "unsaved" });
    // Online, a send that failed: kept here and tried again, never "Offline" (hands-on check 2026-11-12).
    expect(saveWords(at({ sync: { kind: "retrying", reason: "offline" } }))).toEqual({ text: RETRYING, tone: "unsaved" });
    expect(saveWords(at({ offline: true, sync: { kind: "retrying", reason: "offline" } }))).toEqual({ text: OFFLINE_KEPT, tone: "unsaved" });
    // offline with nothing waiting: what is shown is in the course
    expect(saveWords(at({ offline: true }))).toEqual({ text: IN_COURSE, tone: "saved" });
  });
  it("a refused save is red, in plain words, whatever else is true", () => {
    expect(saveWords(at({ sync: { kind: "refused", reason: "x" }, offline: true, saving: true }))).toEqual({ text: REFUSED, tone: "error" });
  });
  it("no developer words", () => {
    for (const w of [KEPT_HERE, SAVING, IN_COURSE, OFFLINE_KEPT, RETRYING, REFUSED]) expect(w).not.toMatch(/sync|commit|push|git|branch|draft/i);
  });
  it("makeHooks passes the words on only when given", () => {
    const base = { packageId: "p", docPath: "a.md", saveToDevice: async () => {}, readCourseText: async () => null, assetUrls: new Map(), mintUid: async () => "doc-x" };
    expect(makeHooks(base).saveStatus).toBeUndefined();
    const h = makeHooks({ ...base, saveStatus: ({ dirty }) => saveWords(at({ dirty })) });
    expect(h.saveStatus!({ dirty: true, saving: false })).toEqual({ text: KEPT_HERE, tone: "pending" });
  });
});

describe("[hands-on re-check 2026-11-12] while sending keeps failing", () => {
  const base: SaveWordsState = { sync: { kind: "saved" }, offline: false, dirty: true, saving: false };
  it("a new edit after a failed send says 'Not saved yet…', not 'Saved on this device', until a send gets through", () => {
    expect(saveWords({ ...base, failing: true })).toEqual({ text: RETRYING, tone: "unsaved" });
    expect(saveWords({ ...base, failing: false })).toEqual({ text: KEPT_HERE, tone: "pending" });
    expect(saveWords({ ...base, failing: true, sync: { kind: "syncing" } }).text).toBe(SAVING); // trying now
    expect(saveWords({ ...base, failing: true, dirty: false, sync: { kind: "synced", at: 1 } }).text).toBe(IN_COURSE);
  });
  it("offline, Save now shows the offline words, never 'Saving…'", () => {
    expect(saveWords({ sync: { kind: "synced", at: 1 }, offline: true, dirty: false, saving: true })).toEqual({ text: OFFLINE_KEPT, tone: "unsaved" });
  });
});

describe("[family D-144] the toast after Save now", () => {
  it("is Alembic's own words, never the editor's plain \"Saved.\"", () => {
    expect(EDITOR_WORDS.saved).toBe(IN_COURSE);
  });
  it("the workspace editor gives them through the kit's setWords right after mounting", () => {
    const src = readFileSync(join(__dirname, "embedded-editor.tsx"), "utf8");
    expect(src).toMatch(/editor\.current = e;\s*\n\s*e\.setWords\(EDITOR_WORDS\)/);
  });
});

describe("keptNow (BV12: no flash of 'Saved to the course' while a change is being kept)", () => {
  it("while a change is being kept, a synced status reads as kept on this device; anything else is unchanged", () => {
    const synced = { kind: "synced" as const, at: 1 };
    expect(saveWords({ sync: keptNow(synced, true), offline: false, dirty: false, saving: false }).text).toBe(KEPT_HERE);
    expect(saveWords({ sync: keptNow(synced, false), offline: false, dirty: false, saving: false }).text).toBe(IN_COURSE);
    expect(keptNow({ kind: "syncing" }, true)).toEqual({ kind: "syncing" });
    expect(keptNow({ kind: "refused", reason: "x" }, true)).toEqual({ kind: "refused", reason: "x" });
  });
});
