/**
 * Independent audit, round 2, of Door F stage 2 (offline courses). Each block is a probe: a test that FAILS documents
 * a finding; a passing one documents something verified sound.
 */
import { describe, expect, it } from "vitest";
import { MemoryDraftStore, claimDraft, devicePerson, draftKey, parkedKey, resumeFrom } from "@/lib/device-save/store";
import { SyncScheduler } from "@/lib/device-save/scheduler";
import { sendKeptChanges, type FlushDeps } from "./flush";

/**
 * The sync route records the change as whoever's cookie the request carries (sync/route.ts: actorId = user.id).
 * After round 2 the route also refuses a text whose owner isn't the signed-in person (the trust boundary; the real
 * route is tested directly in sync/route.test.ts): modelled here exactly as the route does it.
 */
const route = (session: { user: string | null }, ownerId: string | undefined) =>
  !session.user ? { ok: false as const, retryable: false, reason: "Sign in again to send your changes." }
    : ownerId !== session.user ? { ok: false as const, retryable: false, reason: "Signed in as someone else" } : null;
function deviceWithSession(store: MemoryDraftStore, session: { user: string | null }, extra: Partial<FlushDeps> = {}) {
  const recorded: Array<{ path: string; text: string; actor: string }> = [];
  let n = 0;
  const d: FlushDeps = {
    store, now: () => 5, newSyncId: () => `00000000-0000-0000-0000-00000000000${n++}`,
    send: async (a) => {
      const refused = route(session, a.ownerId);
      if (refused) return refused;
      recorded.push({ path: a.path, text: a.text, actor: session.user! });
      return { ok: true };
    },
    ...extra,
  };
  return { d, recorded };
}

describe("R2 priority 1: never mis-attribute a person's text", () => {
  it("FINDING (HIGH): a tab still open from A's session sends A's kept changes under B's cookie (who is cached, the route trusts the cookie)", async () => {
    const store = new MemoryDraftStore();
    // A's change that didn't go (the course was busy at sign-out, or the 6 s ran out): it stays, A's alone.
    await store.put({ key: draftKey("gc", "units/a.md"), text: "A's words", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" });
    const session = { user: "A" as string | null };
    // Tab 2 (A's studio, offline-line.tsx OfflineKeeping) confirmed A once: who.current = "A" (offline-line.tsx:58,63).
    const who = "A";
    // In tab 1, A signs out; B signs in. Tab 2 stays open. The laptop sleeps/wakes: tab 2 gets "online" -> sendKept().
    session.user = null;
    session.user = "B";
    const { d, recorded } = deviceWithSession(store, session, { userId: who });
    await sendKeptChanges(undefined, new Set(), d);
    expect(recorded.filter((r) => r.actor !== "A"), "A's text must never be recorded as B's").toEqual([]);
    // Refused, not retried, and still on the device as A's.
    expect(await store.get(draftKey("gc", "units/a.md"))).toMatchObject({ text: "A's words", synced: false, userId: "A" });
  });

  it("FINDING (HIGH, same cause): A's open editor in a leftover tab sends on hide/close even after a refusal, under B's cookie", async () => {
    const session = { user: "A" as string | null };
    const recorded: Array<{ text: string; actor: string }> = [];
    const s = new SyncScheduler({
      now: () => 0, setTimer: () => null, clearTimer: () => {}, newSyncId: () => "s1",
      // The open editor's send carries its person (embedded-editor.tsx: ownerId = the editor's userId, here A).
      send: async (dr) => route(session, "A") ?? (recorded.push({ text: dr.text, actor: session.user! }), { ok: true }),
    });
    s.edit({ text: "A typing", baseVersion: "v0" }); // A typed in tab 2, then went to tab 1 and signed out
    session.user = null;
    await s.syncNow(); // idle timer fires after sign-out: 401 -> refused
    expect(s.current.kind).toBe("refused");
    session.user = "B"; // B signs in in tab 1
    await s.syncNow(); // B switches to the leftover tab and closes it: visibilitychange/unmount -> syncNow (embedded-editor.tsx onHide, cleanup)
    expect(recorded.filter((r) => r.actor !== "A"), "A's typing must never be recorded as B's").toEqual([]);
    expect(s.hasUnsynced, "A's typing stays on the device").toBe(true);
  });

  it("FINDING (MEDIUM): a record from before owners is adopted by whoever opened ANY page last, not the device's person", async () => {
    // After round 2: the device's person is set once (devicePerson, as the editor calls it), never overwritten.
    const ls = new Map<string, string>();
    const storage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v) };
    const open = (me: string, path: string) => { const d = devicePerson(me, storage); return claimDraft(store, "gc", path, me, d === me, d); };
    const store = new MemoryDraftStore();
    // A's unsent change from before the deploy (no owner), on units/y.md. After the deploy A opens units/x.md, signs out.
    await store.put({ key: draftKey("gc", "units/y.md"), text: "A's legacy words", baseVersion: "v0", savedAt: 1, private: false, synced: false });
    await open("A", "units/x.md");
    // B signs in, opens any page first (flips the device's person to B), then units/y.md.
    await open("B", "units/z.md");
    const got = await open("B", "units/y.md");
    expect(got, "B must not be handed A's text (it is then shown and sent as B's)").toBeNull();
    // Never lost to A: put aside for A, and A gets it back.
    expect((await open("A", "units/y.md"))?.text).toBe("A's legacy words");
  });

  it("FINDING (LOW): a page's own record and one put aside for the same person can coexist; both are sent, the older last", async () => {
    // Reached when A's leftover tab keeps writing the main key after B's open parked A's earlier record.
    const store = new MemoryDraftStore();
    await store.put({ key: parkedKey("A", "gc", "units/a.md"), text: "older", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" });
    await store.put({ key: draftKey("gc", "units/a.md"), text: "newer", baseVersion: "v0", savedAt: 2, private: false, synced: false, userId: "A" });
    const { d, recorded } = deviceWithSession(store, { user: "A" }, { userId: "A" });
    await sendKeptChanges("gc", new Set(), d);
    expect(recorded.map((r) => r.text), "only the newest text of a page should go").toEqual(["newer"]);
  });
});

describe("R2: M4's new resume rule", () => {
  it("FINDING (MEDIUM): a co-author restores the version I edited from; reopening (online) shows my text as if saved, and my next keystroke undoes the restore", () => {
    // I saved "mine" from v0 (it landed as v1; the record keeps baseVersion v0, synced: true). A co-author restores v0's
    // exact text, so the course's version is v0 again (versions are sha256 of the text).
    const kept = { key: draftKey("gc", "units/a.md"), text: "mine", baseVersion: "v0", savedAt: 2, private: false, synced: true, userId: "A" };
    const r = resumeFrom(kept, { text: "original", version: "v0" }, false, "A");
    // The editor would show "mine" with base v0 and status "Saved to the course"; typing sends mine+typing from v0,
    // which lands by rule 1 over the restore.
    expect(r.text, "the online editor must show what the course has").toBe("original");
  });
});

describe("R2: verified sound", () => {
  it("another person's record is never resumed, listed or sent; it comes back for its owner", async () => {
    const store = new MemoryDraftStore();
    await store.put({ key: draftKey("gc", "a.md"), text: "A's", baseVersion: "v0", savedAt: 1, private: true, synced: false, userId: "A" });
    expect(await claimDraft(store, "gc", "a.md", "B", false)).toBeNull();
    const b = deviceWithSession(store, { user: "B" }, { userId: "B" });
    await sendKeptChanges(undefined, new Set(), b.d);
    expect(b.recorded).toEqual([]);
    expect(resumeFrom({ key: "gc:a.md", text: "A's", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" }, { text: "c", version: "v0" }, false, "B").text).toBe("c");
    const back = await claimDraft(store, "gc", "a.md", "A", false);
    expect(back?.text).toBe("A's");
    const a = deviceWithSession(store, { user: "A" }, { userId: "A" });
    await sendKeptChanges(undefined, new Set(), a.d);
    expect(a.recorded).toEqual([{ path: "a.md", text: "A's", actor: "A" }]);
  });

  it("nothing is sent without a confirmed person; a refusing course keeps all its changes", async () => {
    const store = new MemoryDraftStore();
    await store.put({ key: draftKey("gc", "a.md"), text: "x", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" });
    await store.put({ key: draftKey("gc", "b.md"), text: "y", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" });
    const none = deviceWithSession(store, { user: "A" });
    expect((await sendKeptChanges(undefined, new Set(), none.d)).saved).toEqual([]);
    const refused = deviceWithSession(store, { user: null }, { userId: "A" });
    const r = await sendKeptChanges(undefined, new Set(), refused.d);
    expect(r.waiting.length).toBe(2);
    expect((await store.list("gc:")).every((x) => x.synced === false)).toBe(true);
  });
});
