/**
 * The form's waiting changes (term-form-queue.ts, 2026-12-10 re-check F1/F3/F4), alone: queued while a version is on its
 * way or the editor takes no typing, made in order, a field's newer change in its older one's place, Save now's flush,
 * and the save words.
 */
import { describe, expect, it } from "vitest";
import { IN_COURSE, KEPT_HERE } from "@/lib/orz-editor/device-status";
import { flushQueue, FormQueue, formSaveWords, NOT_SAVED_YET, WAITING_TO_SAVE, type OpResult } from "./term-form-queue";
import type { FormEdit } from "./term-form-ops";

function setup() {
  let text = "a";
  let can = false;
  let typing = true;
  const q = new FormQueue({ current: () => text, type: (t) => { if (!typing) return false; text = t; return true; }, canApply: () => can });
  const add = (key: string, s: string) => ({ key, change: (t: string): FormEdit => ({ ok: true, text: t + s }) });
  return { q, add, get text() { return text; }, set can(v: boolean) { can = v; }, set typing(v: boolean) { typing = v; } };
}

describe("FormQueue", () => {
  it("queues while a version is on its way; made in order once it is in; a later change of a field takes its place", () => {
    const t = setup();
    const ended: OpResult[] = [];
    expect(t.q.run(t.add("x", "1"), (r) => ended.push(r))).toEqual({ kind: "queued" });
    expect(t.q.run(t.add("y", "2"))).toEqual({ kind: "queued" });
    expect(t.q.run(t.add("x", "3"))).toEqual({ kind: "queued" });
    expect(t.q.pending).toBe(2);
    expect(t.q.drain()).toEqual([]); // still on its way
    t.can = true;
    expect(t.q.drain()).toEqual([{ kind: "done" }, { kind: "done" }]);
    expect(t.text).toBe("a32");
    expect(ended).toEqual([]); // the first x was replaced (its settle with it)
  });
  it("while changes wait, a new one waits behind them (never made out of order)", () => {
    const t = setup();
    t.q.run(t.add("x", "1"));
    t.can = true;
    t.typing = false; // the editor takes no typing for a moment
    expect(t.q.drain()).toEqual([]);
    expect(t.q.run(t.add("y", "2"))).toEqual({ kind: "queued" });
    t.typing = true;
    t.q.drain();
    expect(t.text).toBe("a12");
  });
  it("refused and conflict end a waiting change (settle says which); Discard drops one; refused without a force", () => {
    const t = setup();
    const ended: OpResult[] = [];
    t.q.run({ key: "x", change: () => ({ ok: false, why: "changed" }), force: (s) => ({ ok: true, text: `${s}!` }) }, (r) => ended.push(r));
    t.q.run({ key: "y", change: () => ({ ok: false, why: "changed" }) }, (r) => ended.push(r));
    t.q.run(t.add("z", "z"));
    t.q.drop("z");
    t.can = true;
    t.q.drain();
    expect(ended).toEqual([{ kind: "conflict" }, { kind: "refused", why: "changed" }]);
    expect(t.q.replace({ key: "x", change: () => ({ ok: false, why: "changed" }), force: (s) => ({ ok: true, text: `${s}!` }) })).toEqual({ kind: "done" });
    expect(t.text).toBe("a!");
  });
  it("Save now's flush waits for the version (up to its limit), then makes the changes anyway", async () => {
    const t = setup();
    t.q.run(t.add("x", "1"));
    let now = 0;
    const out = await flushQueue(t.q, { sleep: async (ms) => { now += ms; }, now: () => now, waitMs: 1000 });
    expect(out).toEqual([{ kind: "done" }]);
    expect(now).toBeGreaterThanOrEqual(1000);
    t.q.run(t.add("y", "2"));
    now = 0;
    await flushQueue(t.q, { sleep: async (ms) => { now += ms; if (now >= 500) t.can = true; }, now: () => now, waitMs: 35_000 });
    expect(now).toBe(500);
    expect(t.text).toBe("a12");
  });
});

describe("formSaveWords", () => {
  it("never 'Saved to the course' while a change waits or a field holds text not taken", () => {
    const saved = { text: IN_COURSE, tone: "saved" as const };
    expect(formSaveWords(saved, { pending: 0, unsent: false })).toBe(saved);
    expect(formSaveWords(saved, { pending: 1, unsent: false })!.text).toBe(WAITING_TO_SAVE);
    expect(formSaveWords(saved, { pending: 0, unsent: true })!.text).toBe(NOT_SAVED_YET);
    // Saving words already say it isn't in the course: kept.
    expect(formSaveWords({ text: KEPT_HERE, tone: "pending" }, { pending: 0, unsent: true })!.text).toBe(KEPT_HERE);
  });
});
