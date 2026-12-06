import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOfflineDevice } from "./browser";
import { OfflineKeeper } from "./keeper";
import { MemorySnapshotStore } from "./snapshot-store";
import { MemoryPictureStore, PICTURE_CACHE } from "./pictures";
import { MemoryDraftStore, draftKey } from "@/lib/device-save/store";

afterEach(() => { vi.useRealTimers(); });

const snap = (id: string) => ({ packageId: id, userId: "u1", title: id, openedAt: 1, savedAt: 1, head: "h", keep: false, instructor: false, mayPrivate: true, outline: null, pages: {}, pictures: { kept: false, paths: {}, bytes: 0 } });

describe("signing out on this device (Door F stage 2)", () => {
  it("[claim] empties what is kept for offline use: courses, pictures, whose they were", async () => {
    const store = new MemorySnapshotStore();
    const pictures = new MemoryPictureStore();
    await store.put(snap("gc"));
    await store.putSettings({ id: "settings", allowance: 1, declinedAt: null, userId: "u1" });
    await pictures.put("gc", "a.png", new Blob(["x"]));
    const k = new OfflineKeeper({ store, pictures, post: async () => ({ status: 0, json: null }), fetchBlob: async () => null, now: () => 0 });
    const deleted: string[] = [];
    // The changes not yet in a course are a different store, and stay (they are the person's work).
    const drafts = new MemoryDraftStore();
    await drafts.put({ key: draftKey("gc", "a.md"), text: "mine", baseVersion: "v", savedAt: 1, private: false, synced: false });
    await clearOfflineDevice(k, { delete: async (n: string) => { deleted.push(n); return true; } });
    expect(await store.list()).toEqual([]);
    expect((await store.settings()).userId).toBeNull();
    expect(pictures.m.size).toBe(0);
    expect(deleted).toEqual([PICTURE_CACHE]);
    expect(await drafts.get(draftKey("gc", "a.md"))).not.toBeNull();
  });
  it("removes the whole database when it can't be opened, and never holds the sign-out up", async () => {
    const gone: string[] = [];
    await clearOfflineDevice({ clearAll: async () => { throw new Error("blocked"); } }, undefined, { deleteDatabase: (n: string) => { gone.push(n); return {} as IDBOpenDBRequest; } });
    expect(gone).toEqual(["alembic-offline"]);
    vi.useFakeTimers();
    const p = clearOfflineDevice({ clearAll: () => new Promise(() => {}) }, undefined, undefined);
    vi.advanceTimersByTime(1500);
    await expect(p).resolves.toBeUndefined();
  });
});
