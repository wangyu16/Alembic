/**
 * Door F (the installed app, f2b89aa) — adversarial audit round 1. Each test states what SHOULD hold and fails today.
 * See the audit report for ranking and the browser steps that confirm F1 on the testing site.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { storedSessionUser } from "@/lib/offline/stored-session";
import { mayKeepAs, MemoryDraftStore, draftKey } from "@/lib/device-save/store";
import { clearOfflineDevice } from "@/lib/offline/browser";
import { clearGotoSession } from "@/lib/goto-live";
import { markReloadingSafely, reloadingSafely } from "@/lib/device-save/send-sync";
import { reloadSafely } from "./update";

afterEach(() => { vi.useRealTimers(); });

describe("F1 (HIGH): offline sign-out in one window; another window of the offline page keeps editing as the old owner", () => {
  it("after A signs out with no connection, an editor still open on /offline may no longer keep text as A", () => {
    // offline-app.tsx:277-280, verbatim: the offline page's answer to "who is signed in?".
    const offlineSessionUser = (cookie: string, online: boolean) => {
      const who = storedSessionUser(cookie);
      return who === null && !online ? undefined : who;
    };
    // A signed out offline in another window: forgetStoredSignIn() removed the cookie, markSigningOut() set the flag.
    const answer = offlineSessionUser("theme=dark", /* online */ false);
    // embedded-editor.tsx askNow(): keeping (and later sending) goes on while mayKeepAs(...) is true.
    // Confirmed in Chrome against alembic-test: the next person's typing is stored as { userId: A, synced: false }
    // and would be sent into A's course when A signs in again (design §7.7: "never shown or sent as anyone else's").
    expect(mayKeepAs(answer, "A", /* fromDevice */ true)).toBe(false);
  });
});

describe("F2 (MEDIUM, pre-existing stage 2): sign-out leaves full copies of the person's pages on the device", () => {
  it("a draft already in the course (synced: true) is a kept page and is cleared with the courses", async () => {
    const drafts = new MemoryDraftStore();
    const key = draftKey("gc", "chapter-1.md");
    await drafts.put({ key, text: "the whole page as A last saved it", baseVersion: "v2", savedAt: 1, private: false, synced: true, userId: "A" });
    const k = { clearAll: async () => {} };
    // Adopted (fix round): the draft store is now a parameter of clearOfflineDevice; the probe passes its own store.
    const unsent = draftKey("gc", "chapter-2.md");
    const awaiting = draftKey("gc", "chapter-3.md");
    await drafts.put({ key: unsent, text: "not in the course yet", baseVersion: "v1", savedAt: 1, private: false, synced: false, sentId: "s0", userId: "A" }); // a tried send
    // Realistic (audit 2 M1): a landed copy carries the sentId of the send that carried it; it goes too.
    await drafts.put({ key: awaiting, text: "landed through the editor", baseVersion: "v1", savedAt: 1, private: false, synced: true, sentId: "s1", userId: "A" });
    await clearOfflineDevice(k, { delete: async () => true }, undefined, drafts);
    // Nothing reaches the draft store: the synced copy stays until someone else happens to open that very page.
    expect(await drafts.get(key)).toBeNull();
    // Only changes not in the course stay, for their owner.
    expect(await drafts.get(unsent)).not.toBeNull();
    expect(await drafts.get(awaiting)).toBeNull();
  });
});

describe("F3 (LOW): sign-out leaves page text in the tab's sessionStorage (the installed app is one long-lived window)", () => {
  it("clearGotoSession also removes the assistant's kept selection and 'here' notes", () => {
    const m = new Map<string, string>([
      ["alembic.goto.x", "1"],
      ["alembic.selection.pkg", JSON.stringify({ path: "a.md", text: "up to 3000 characters of A's page" })],
      ["alembic.here.pkg", JSON.stringify({ path: "a.md", label: "Unit 1 · Gases" })],
    ]);
    const store = { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, removeItem: (k: string) => { m.delete(k); } };
    clearGotoSession(store);
    expect([...m.keys()]).toEqual([]);
  });
});

describe("F4 (LOW): the 'reloading safely' flag outlives a reload that didn't happen", () => {
  it("is lifted again if the page is still here shortly after asking to reload", async () => {
    vi.useFakeTimers();
    await reloadSafely({
      askEditorsToSend: () => {},
      markReloading: markReloadingSafely,
      reload: () => { /* cancelled: another beforeunload handler's "Stay on page" (use-unsaved-guard), or a blocked navigation */ },
      sleep: async () => {},
    });
    await vi.advanceTimersByTimeAsync(5_000);
    // Still true: every EmbeddedEditor on this page (or reached by client navigation) skips "Leave site?" for good.
    expect(reloadingSafely()).toBe(false);
  });
});
