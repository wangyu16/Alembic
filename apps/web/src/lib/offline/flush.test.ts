import { describe, expect, it } from "vitest";
import { MemoryDraftStore, claimDraft, devicePerson, draftKey, mayKeepAs, parkedKey, resumeFrom } from "@/lib/device-save/store";
import { unsentCount } from "./browser";
import { draftLockName, resultLine, sendKeptChanges, type FlushDeps } from "./flush";

type Reply = { ok: true } | { ok: false; retryable: boolean; reason: string };
function deps(store: MemoryDraftStore, o: { reply?: (pkg: string, path: string) => Reply; status?: FlushDeps["syncStatus"]; userId?: string; held?: string[] } = {}) {
  const sent: Array<{ packageId: string; path: string; text: string; baseVersion: string | null; syncId: string; ownerId: string; fromOpenEditor: boolean }> = [];
  let n = 0;
  const held = new Set(o.held ?? []);
  const d: FlushDeps = {
    store, now: () => 5, newSyncId: () => `00000000-0000-0000-0000-00000000000${n++}`, userId: o.userId ?? "u1",
    send: async (a) => { sent.push({ ...a }); return (o.reply ?? (() => ({ ok: true })))(a.packageId, a.path); },
    withLock: async (name, fn) => (held.has(name) ? false : (await fn(), true)),
    ...(o.status ? { syncStatus: o.status } : {}),
  };
  return { d, sent };
}

const kept = (path: string, o: Partial<{ pkg: string; text: string; baseVersion: string; private: boolean; synced: boolean; sentId: string; userId: string | null }> = {}) => ({
  key: draftKey(o.pkg ?? "gc", path), text: o.text ?? `offline edit of ${path}`, baseVersion: o.baseVersion ?? "v0", savedAt: 1, private: o.private ?? false, synced: o.synced ?? false,
  ...(o.sentId ? { sentId: o.sentId } : {}), ...(o.userId === null ? {} : { userId: o.userId ?? "u1" }),
});

describe("back online: changes kept on this device go to the course", () => {
  it("[claim] an edit made offline is sent on reconnect with the version it was edited from, marked as not typed now", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("units/a.md", { baseVersion: "v-kept" }));
    await store.put(kept("units/b.md"));
    await store.put(kept("units/done.md", { synced: true }));
    const { d, sent } = deps(store);
    const r = await sendKeptChanges("gc", new Set(), d);
    expect(sent.map((x) => [x.path, x.baseVersion, x.fromOpenEditor])).toEqual([["units/a.md", "v-kept", false], ["units/b.md", "v0", false]]);
    expect(r.saved).toEqual([{ packageId: "gc", path: "units/a.md" }, { packageId: "gc", path: "units/b.md" }]);
    const a = (await store.get(draftKey("gc", "units/a.md")))!;
    expect(a).toMatchObject({ synced: true, sentId: sent[0]!.syncId, userId: "u1" });
    expect(resumeFrom(a, { text: "the merged text", version: "v2" }).pending).toBeNull();
  });

  it("[M3] every course with this person's changes is sent; a course that refuses keeps the rest of its changes", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("a.md", { pkg: "gc" }));
    await store.put(kept("x.md", { pkg: "bio" }));
    await store.put(kept("y.md", { pkg: "bio" }));
    const { d, sent } = deps(store, { reply: (pkg) => (pkg === "bio" ? { ok: false, retryable: false, reason: "no longer a member" } : { ok: true }) });
    const r = await sendKeptChanges(undefined, new Set(), d);
    expect(sent.map((x) => `${x.packageId}:${x.path}`).sort()).toEqual(["bio:x.md", "gc:a.md"]);
    expect(r.refused).toEqual(["bio"]);
    expect(r.waiting.map((x) => x.path).sort()).toEqual(["x.md", "y.md"]);
    expect((await store.get(draftKey("bio", "y.md")))!.synced).toBe(false);
  });

  it("[H1] only the signed-in person's changes are sent; another person's, or one with no owner, never", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("units/a.md", { userId: "A" }));
    await store.put(kept("units/legacy.md", { userId: null }));
    await store.put({ ...kept("units/p.md", { userId: "A" }), key: parkedKey("A", "gc", "units/p.md") });
    const asB = deps(store, { userId: "B" });
    await sendKeptChanges(undefined, new Set(), asB.d);
    expect(asB.sent).toEqual([]);
    const noOne = deps(store, { userId: "" });
    await sendKeptChanges(undefined, new Set(), noOne.d);
    expect(noOne.sent).toEqual([]);
    // A, signed in again: theirs go, the one put aside for them too (and leaves the device once sent).
    const asA = deps(store, { userId: "A" });
    await sendKeptChanges(undefined, new Set(), asA.d);
    expect(asA.sent.map((x) => x.path).sort()).toEqual(["units/a.md", "units/p.md"]);
    expect(await store.get(parkedKey("A", "gc", "units/p.md"))).toBeNull();
  });

  it("[M1] a page open in an editor (it holds the page's lock) or open here is left to it; private text leaves the device once sent", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("units/open.md"));
    await store.put(kept("units/other-tab.md"));
    await store.put(kept("private/key.md", { private: true }));
    const { d, sent } = deps(store, { held: [draftLockName(draftKey("gc", "units/other-tab.md"))] });
    await sendKeptChanges("gc", new Set(["gc:units/open.md"]), d);
    expect(sent.map((x) => x.path)).toEqual(["private/key.md"]);
    expect(await store.get(draftKey("gc", "private/key.md"))).toBeNull();
    expect((await store.get(draftKey("gc", "units/other-tab.md")))!.synced).toBe(false);
  });

  it("still offline: the change stays on this device, unsent", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("units/a.md"));
    const { d } = deps(store, { reply: () => ({ ok: false, retryable: true, reason: "offline" }) });
    const r = await sendKeptChanges("gc", new Set(), d);
    expect(r).toMatchObject({ saved: [], waiting: [{ packageId: "gc", path: "units/a.md" }], refused: [] });
    expect((await store.get(draftKey("gc", "units/a.md")))!.synced).toBe(false);
  });

  it("a change whose earlier sending arrived (its reply was lost) isn't sent twice", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("units/a.md", { sentId: "11111111-1111-1111-1111-111111111111" }));
    const { d, sent } = deps(store, { status: async () => "done" });
    const r = await sendKeptChanges("gc", new Set(), d);
    expect(sent).toEqual([]);
    // Sent in an earlier pass: tidied up, never announced again (blind check F3).
    expect(r.saved).toEqual([]);
    expect(r.confirmed).toEqual([{ packageId: "gc", path: "units/a.md" }]);
    expect((await store.get(draftKey("gc", "units/a.md")))!.synced).toBe(true);
  });

  it("[claim] the result line: pages saved, and those with both changes point to the existing compare", () => {
    expect(resultLine(3, 1, 0)).toEqual({ text: "3 pages kept on this device saved to the course, 1 has both changes:", compare: true });
    expect(resultLine(1, 0, 0)).toEqual({ text: "1 page kept on this device saved to the course", compare: false });
    expect(resultLine(0, 0, 2)).toEqual({ text: "2 pages still waiting to be sent", compare: false });
    expect(resultLine(0, 0, 0)).toBeNull();
  });
});

describe("[H1] a page on a shared device: each person sees and sends only their own text", () => {
  it("B opening A's page: A's unsent (or private) text is put aside for A, never shown to B; A gets it back", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("private/key.md", { userId: "A", text: "A's answer key edit", private: true }));
    expect(await claimDraft(store, "gc", "private/key.md", "B", false)).toBeNull();
    expect(await store.get(draftKey("gc", "private/key.md"))).toBeNull();
    expect(resumeFrom(null, { text: "course", version: "v1" }, false, "B").text).toBe("course");
    // B types: B's own record; A's waits aside.
    await store.put(kept("private/key.md", { userId: "B", text: "B's edit", private: true }));
    expect((await claimDraft(store, "gc", "private/key.md", "A", false))!.text).toBe("A's answer key edit");
    expect((await store.get(parkedKey("B", "gc", "private/key.md")))!.text).toBe("B's edit");
  });
  it("even unclaimed, another person's record is never resumed", () => {
    expect(resumeFrom({ ...kept("a.md", { userId: "A" }) }, { text: "course", version: "v0" }, false, "B")).toEqual({ text: "course", pending: null });
  });
  it("a record from before owners were kept: adopted only by the device's own person, else put aside for them (never lost)", async () => {
    const store = new MemoryDraftStore();
    await store.put(kept("a.md", { userId: null }));
    expect(await claimDraft(store, "gc", "a.md", "B", false, "A")).toBeNull();
    expect(await store.get(parkedKey("A", "gc", "a.md"))).toMatchObject({ userId: "A" });
    expect((await claimDraft(store, "gc", "a.md", "A", true, "A"))?.text).toBe("offline edit of a.md");
    await store.put(kept("b.md", { userId: null }));
    expect(await claimDraft(store, "gc", "b.md", "A", true, "A")).toMatchObject({ userId: "A" });
    // No device person known at all: moved out of the way (never shown, sent or overwritten; round 3).
    await store.put(kept("c.md", { userId: null }));
    expect(await claimDraft(store, "gc", "c.md", "B", false, null)).toBeNull();
    expect(await store.get(draftKey("gc", "c.md"))).toBeNull();
    expect(await store.get(parkedKey("orphan", "gc", "c.md"))).toMatchObject({ text: "offline edit of c.md" });
    // Saved after the device's person was set (a tab still on the old code): whoever opens it now gets it (round 3).
    await store.put({ ...kept("d.md", { userId: null }), savedAt: 50 });
    expect(await claimDraft(store, "gc", "d.md", "B", false, "A", 10)).toMatchObject({ userId: "B" });
    await store.put({ ...kept("e.md", { userId: null }), savedAt: 5 });
    expect(await claimDraft(store, "gc", "e.md", "B", false, "A", 10)).toBeNull();
    expect(await store.get(parkedKey("A", "gc", "e.md"))).not.toBeNull();
  });
  it("[round 3] an open editor keeps text only while the browser is signed in as its person", () => {
    expect(mayKeepAs("A", "A", false)).toBe(true);
    expect(mayKeepAs("B", "A", false)).toBe(false);
    expect(mayKeepAs(null, "A", false)).toBe(false);
    expect(mayKeepAs(undefined, "A", false)).toBe(false);
    expect(mayKeepAs(undefined, "A", true)).toBe(false); // offline page, can't tell: no (Door F audit 1 F1; was true)
    expect(mayKeepAs("B", "A", true)).toBe(false);
    expect(mayKeepAs("A", undefined, false)).toBe(false);
  });
  it("[round 3; Door F audit 2 M2] sign-out counts every change the course hasn't confirmed, a tried send included", async () => {
    // Round 3 left out a change with a sentId (its reply may have been lost); but every tried send writes one, sign-out's
    // own send-now included, so offline the question never came (audit 2 M2). Not confirmed: it counts.
    const store = new MemoryDraftStore();
    await store.put(kept("a.md"));
    await store.put(kept("b.md", { sentId: "11111111-1111-1111-1111-111111111111" }));
    await store.put(kept("c.md", { userId: "B" }));
    await store.put(kept("d.md", { synced: true, sentId: "22222222-2222-2222-2222-222222222222" }));
    expect(await unsentCount("u1", store)).toBe(2);
  });
  it("[round 2 MEDIUM 1] the device's person is set once and never overwritten", () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(devicePerson("A", st)).toBe("A");
    expect(devicePerson("B", st)).toBe("A");
    expect(devicePerson("A", undefined)).toBeNull();
  });
  it("[round 2 LOW] the page's own record supersedes one put aside for the same person", async () => {
    const store = new MemoryDraftStore();
    await store.put({ ...kept("a.md", { text: "older" }), key: parkedKey("u1", "gc", "a.md") });
    await store.put(kept("a.md", { text: "newer" }));
    const { d, sent } = deps(store);
    await sendKeptChanges(undefined, new Set(), d);
    expect(sent.map((x) => [x.text, x.ownerId])).toEqual([["newer", "u1"]]);
    expect(await store.get(parkedKey("u1", "gc", "a.md"))).toBeNull();
  });
  it("[round 2 MEDIUM 2] online, a version equal to the one I edited from (a restore) shows the course; only the offline page shows my saved text", () => {
    const k = { ...kept("a.md", { text: "mine", synced: true }) };
    expect(resumeFrom(k, { text: "original", version: "v0" }, false, "u1").text).toBe("original");
    expect(resumeFrom(k, { text: "original", version: "v0" }, false, "u1", true).text).toBe("mine");
  });
});
