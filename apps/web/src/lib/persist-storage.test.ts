import { describe, expect, it, vi } from "vitest";
import { ensurePersistentStorage } from "./persist-storage";

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe("asking the browser to keep changes kept on this device (Door F stage 1)", () => {
  it("asks once, remembers a refusal, and reports an already-persisted store without asking", async () => {
    const st = store();
    const persist = vi.fn(async () => false);
    const nav = { storage: { persisted: async () => false, persist } } as never;
    expect(await ensurePersistentStorage(nav, st)).toBe("refused");
    expect(await ensurePersistentStorage(nav, st)).toBe("refused");
    expect(persist).toHaveBeenCalledTimes(1);
    const granted = { storage: { persisted: async () => true, persist: vi.fn() } } as never;
    expect(await ensurePersistentStorage(granted, store())).toBe("persisted");
  });
  it("says unsupported when the browser has no such request, or it fails", async () => {
    expect(await ensurePersistentStorage({ storage: undefined } as never, store())).toBe("unsupported");
    expect(await ensurePersistentStorage({ storage: { persisted: async () => { throw new Error("x"); }, persist: async () => true } } as never, store())).toBe("unsupported");
  });
});

describe("asking again when Alembic is installed as an app (Door F)", () => {
  it("asks once more after a refusal, and remembers a grant", async () => {
    const st = store();
    let grant = false;
    const persist = vi.fn(async () => grant);
    const nav = { storage: { persisted: async () => false, persist } } as never;
    expect(await ensurePersistentStorage(nav, st)).toBe("refused");
    grant = true; // installed: the browser now agrees
    expect(await ensurePersistentStorage(nav, st)).toBe("refused"); // a page visit doesn't ask again
    expect(await ensurePersistentStorage(nav, st, { askAgain: true })).toBe("persisted");
    expect(persist).toHaveBeenCalledTimes(2);
    expect(st.getItem("alembic.storage.persist")).toBe("persisted");
  });
  it("still says refused, in words the page can show, when the installed app is refused too", async () => {
    const st = store();
    const nav = { storage: { persisted: async () => false, persist: async () => false } } as never;
    expect(await ensurePersistentStorage(nav, st, { askAgain: true })).toBe("refused");
    expect(st.getItem("alembic.storage.persist")).toBe("refused");
  });
});

describe("the calm one-time note after a refusal (hands-on check 2026-11-12)", () => {
  it("is due only after a refusal, and only until it was seen", async () => {
    const { storageNoteDue, STORAGE_NOTE_SEEN } = await import("./persist-storage");
    const st = store();
    expect(storageNoteDue(st)).toBe(false);
    st.setItem("alembic.storage.persist", "persisted");
    expect(storageNoteDue(st)).toBe(false);
    st.setItem("alembic.storage.persist", "refused");
    expect(storageNoteDue(st)).toBe(true);
    st.setItem(STORAGE_NOTE_SEEN, "1");
    expect(storageNoteDue(st)).toBe(false);
  });
});
