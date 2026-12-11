/**
 * What the panel tells the rest of the studio in the tab (assistant-sessions-v3 §22.5): a Keep's pages for an open
 * editor, a reply running for the Assistant button, the transcript last seen for the next opening.
 */
import { describe, expect, it } from "vitest";
import { cacheKey, fromCache, keptConcerns, keptNotice, lastCached, readCached, saveCached, toCache, workingConversation, workingKey } from "./assistant-live";
import type { ConversationView, ViewEvent } from "./assistant-thread";

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
const view = (id = "ac-000000000001"): ConversationView => ({
  conversation: { id, state: "working", budget: 200, careful: false, credits: 1, estimated: false, endReason: null, startedAt: "2026-12-08T10:00:00Z", endedAt: null },
  turns: [{ id: "at-000000000001", seq: 1, message: "hi", status: "working", model: "default", credits: 0, estimated: false, final: false, endReason: null, startedAt: null, endedAt: null }],
  events: [], cursor: 3, more: false, draft: null, box: { otherCourse: false, restingUntil: null, someoneWaiting: false }, balance: 10, ceiling: 300,
});
const ev = (seq: number, text = "x"): ViewEvent => ({ seq, turnId: "at-000000000001", kind: "text", payload: { text }, at: "2026-12-08T10:00:00Z" });

describe("[AS.P12m] the tab's own notes (§22.5)", () => {
  it("[AS.P12] a Keep concerns the open page only when it names it on the same course", () => {
    expect(keptConcerns({ packageId: "p", paths: ["a.md", "b.md"], waiting: false }, "p", "b.md")).toEqual({ packageId: "p", paths: ["a.md", "b.md"], waiting: false });
    expect(keptConcerns({ packageId: "q", paths: ["b.md"] }, "p", "b.md")).toBeNull();
    expect(keptConcerns({ packageId: "p", paths: ["a.md"] }, "p", "b.md")).toBeNull();
    expect(keptConcerns(null, "p", "b.md")).toBeNull();
    expect(keptNotice("holding")).toMatch(/takes typing again as soon as it is here/);
    expect(keptNotice("late")).toMatch(/^This page changed/);
  });

  it("[AS.P12] a running reply is remembered for the Assistant button, forgotten after 30 minutes or when it ends", () => {
    const s = store();
    s.setItem(workingKey("p"), JSON.stringify({ id: "ac-000000000001", at: 1000 }));
    expect(workingConversation("p", s, 2000)).toBe("ac-000000000001");
    expect(workingConversation("p", s, 1000 + 31 * 60_000)).toBeNull();
    s.setItem(workingKey("p"), JSON.stringify({ id: "nope", at: 1000 }));
    expect(workingConversation("p", s, 2000)).toBeNull();
  });

  it("[AS.P12] the transcript is kept bounded, in order, its cursor at the last event kept; read back for the next opening", () => {
    const s = store();
    saveCached("p", view(), [ev(2), ev(1), ev(3)], s);
    const c = readCached("ac-000000000001", s)!;
    expect(c.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(c.view.cursor).toBe(3);
    expect(lastCached("p", s)?.view.conversation.id).toBe("ac-000000000001");
    // Over the bound: the first events kept, the cursor at the last of them, `more` so the read brings the rest.
    const big = toCache(view(), [ev(1, "a".repeat(300)), ev(2, "b".repeat(300)), ev(3, "c".repeat(300))], JSON.stringify(view()).length + 900)!;
    const b = fromCache(big)!;
    expect(b.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(b.view).toMatchObject({ cursor: 2, more: true });
    expect(fromCache("{nonsense")).toBeNull();
    expect(s.getItem(cacheKey("ac-000000000001"))).toBeTruthy();
  });
});
