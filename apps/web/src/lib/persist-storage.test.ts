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
