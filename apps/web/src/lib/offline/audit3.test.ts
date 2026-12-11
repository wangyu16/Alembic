/**
 * Independent audit, round 3, of Door F stage 2 (offline courses). Each block is a probe: a test that FAILS documents a
 * finding; a passing one documents something verified sound.
 */
import { describe, expect, it } from "vitest";
import { MemoryDraftStore, claimDraft, devicePerson, devicePersonSince, draftKey, mayKeepAs, parkedKey } from "@/lib/device-save/store";
import { SyncScheduler } from "@/lib/device-save/scheduler";
import { sendKeptChanges, type FlushDeps } from "./flush";

/** The real sync route's rule (sync/route.ts): no session -> 401 refused; ownerId missing/other -> refused; else recorded as the session user. */
const route = (session: { user: string | null }, ownerId: string | undefined) =>
  !session.user ? { ok: false as const, retryable: false, reason: "Sign in again to send your changes." }
    : typeof ownerId !== "string" || !ownerId ? { ok: false as const, retryable: false, reason: "Alembic was updated: reload" }
    : ownerId !== session.user ? { ok: false as const, retryable: false, reason: "Signed in as someone else" } : null;

function device(store: MemoryDraftStore, session: { user: string | null }, extra: Partial<FlushDeps> = {}) {
  const recorded: Array<{ path: string; text: string; actor: string; ownerId: string }> = [];
  let n = 0;
  const d: FlushDeps = {
    store, now: () => 5, newSyncId: () => `00000000-0000-0000-0000-00000000000${n++}`,
    send: async (a) => {
      const refused = route(session, a.ownerId);
      if (refused) return refused;
      recorded.push({ path: a.path, text: a.text, actor: session.user!, ownerId: a.ownerId });
      return { ok: true };
    },
    ...extra,
  };
  return { d, recorded };
}

const mapStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe("R3 priority 1: never mis-attribute or lose a person's text", () => {
  it("FINDING (MEDIUM): B types into A's leftover tab; the device keeps it as A's and it is later sent as A's", async () => {
    const store = new MemoryDraftStore();
    const key = draftKey("gc", "units/a.md");
    const session = { user: "A" as string | null };
    const tabUser = "A"; // embedded-editor.tsx: keep() writes userId = c.userId and sends ownerId = c.userId (server-rendered, never re-read)
    const s = new SyncScheduler({
      now: () => 0, setTimer: () => null, clearTimer: () => {}, newSyncId: () => "11111111-1111-1111-1111-111111111111",
      send: async () => route(session, tabUser) ?? { ok: true },
    });
    // After round 3 the editor asks the browser who is signed in before keeping (embedded-editor.tsx stillMine ->
    // mayKeepAs); modelled exactly so here.
    const keep = async (text: string) => {
      if (!mayKeepAs(session.user, tabUser, false)) return;
      s.edit({ text, baseVersion: "v0" }); await store.put({ key, text, baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: tabUser });
    };
    // A signs out in tab 1 and leaves; B signs in in tab 1, then switches to tab 2 (A's studio, still open) and types.
    session.user = "B";
    await keep("B's words");
    await s.syncNow();
    expect(await store.get(key), "nothing kept as A's").toBeNull();
    // Days later A signs in on this device: the studio sends A's kept changes.
    session.user = "A";
    const { d, recorded } = device(store, session, { userId: "A" });
    await sendKeptChanges(undefined, new Set(), d);
    expect(recorded.map((r) => [r.text, r.actor]), "words typed while B was signed in must not land as A's").toEqual([]);
  });

  it("FINDING (LOW, transition only): a pre-deploy tab's record (no owner) on a device whose person is already someone else is put aside for THAT person", async () => {
    const store = new MemoryDraftStore();
    const ls = mapStorage();
    // After the deploy A used this device first (devicePerson = A, set once), then signed out.
    devicePerson("A", ls, 5); // set at time 5 (recorded, round 3)
    // B's tab from before the deploy (old JS) stayed open; B signs in again and types there: old keep() writes no userId.
    await store.put({ key: draftKey("gc", "units/b.md"), text: "B's words in the old tab", baseVersion: "v0", savedAt: 9, private: false, synced: false });
    // The send is refused ("Alembic was updated: reload"); B reloads, as told.
    const dp = devicePerson("B", ls);
    const got = await claimDraft(store, "gc", "units/b.md", "B", dp === "B", dp, devicePersonSince(ls));
    expect(got?.text, "B reloads as told and must get B's own words back").toBe("B's words in the old tab");
  });

  it("FINDING (LOW): with no usable localStorage a record from before owners is hidden, then overwritten by the first keystroke", async () => {
    const store = new MemoryDraftStore();
    const key = draftKey("gc", "units/c.md");
    await store.put({ key, text: "legacy unsent", baseVersion: "v0", savedAt: 1, private: false, synced: false });
    const broken = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
    const dp = devicePerson("A", broken);
    expect(dp).toBeNull();
    expect(await claimDraft(store, "gc", "units/c.md", "A", false, dp)).toBeNull(); // "left where it is, never shown or sent"
    // embedded-editor.tsx keep(): the person's first keystroke on the course text is stored under the same key.
    await store.put({ key, text: "course text + typing", baseVersion: "v1", savedAt: 2, private: false, synced: false, userId: "A" });
    const all = [...await store.list("gc:"), ...await store.list("parked:")];
    expect(all.some((x) => x.text === "legacy unsent"), "the legacy text must not be silently replaced").toBe(true);
  });
});

describe("R3: verified sound", () => {
  it("round 1 probe 1, without its vacuous shortcut: a legacy record is never sent for B even when B IS the flush's person", async () => {
    const store = new MemoryDraftStore();
    await store.put({ key: draftKey("gc", "units/a.md"), text: "A's words", baseVersion: "v0", savedAt: 1, private: false, synced: false });
    const { d, recorded } = device(store, { user: "B" }, { userId: "B" });
    await sendKeptChanges("gc", new Set(), d);
    expect(recorded).toEqual([]);
  });

  it("the flush sends records put aside for me with ownerId = me; never another's, even with a forged/stale person", async () => {
    const store = new MemoryDraftStore();
    await store.put({ key: parkedKey("A", "gc", "a.md"), text: "A's", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "A" });
    await store.put({ key: parkedKey("B", "gc", "b.md"), text: "B's", baseVersion: "v0", savedAt: 1, private: false, synced: false, userId: "B" });
    // A stale tab still thinking it is A, while B is signed in: refused, nothing recorded, both kept.
    const stale = device(store, { user: "B" }, { userId: "A" });
    const r = await sendKeptChanges(undefined, new Set(), stale.d);
    expect(stale.recorded).toEqual([]);
    expect(r.waiting).toEqual([{ packageId: "gc", path: "a.md" }]);
    expect(await store.get(parkedKey("A", "gc", "a.md"))).toMatchObject({ text: "A's", synced: false });
    const b = device(store, { user: "B" }, { userId: "B" });
    await sendKeptChanges(undefined, new Set(), b.d);
    expect(b.recorded).toEqual([{ path: "b.md", text: "B's", actor: "B", ownerId: "B" }]);
    expect(await store.get(parkedKey("B", "gc", "b.md"))).toBeNull(); // put-aside record leaves once in the course
  });
});
