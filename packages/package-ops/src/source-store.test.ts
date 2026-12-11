import { describe, expect, it } from "vitest";
import { SourcePointerSchema } from "@alembic/package-contract";
import { MemorySourceStore, newSourceId, newStorageKey, SourceBodyMismatch } from "./source-store";

describe("source ids and keys", () => {
  it("ids match the contract's pattern and are distinct", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newSourceId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(/^src_[a-z2-7]{26}$/.test(id)).toBe(true);
    expect(() => SourcePointerSchema.shape.id.parse([...ids][0])).not.toThrow();
  });
  it("storage keys carry 128 random bits under the package", () => {
    expect(newStorageKey("pkg-abc")).toMatch(/^pkg-abc\/[0-9a-f]{32}$/);
    expect(() => newStorageKey("../x")).toThrow();
  });
  it("the memory store hashes and really deletes", async () => {
    const s = new MemorySourceStore();
    s.objects.set("k", new TextEncoder().encode("abc"));
    expect((await s.stat("k"))?.sha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    await s.delete("k");
    expect(await s.stat("k")).toBeNull();
  });
});

describe("put (the server-proxied upload)", () => {
  async function* chunks(...parts: string[]) { for (const p of parts) yield new TextEncoder().encode(p); }
  it("stores bytes or a stream and returns its hash and size", async () => {
    const s = new MemorySourceStore();
    expect(await s.put("a", new TextEncoder().encode("abc"), "text/plain")).toEqual({ sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sizeBytes: 3 });
    expect(await s.put("b", chunks("a", "bc"), "text/plain", 3)).toEqual({ sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sizeBytes: 3 });
  });
  it("keeps nothing when the stream is shorter or longer than announced", async () => {
    const s = new MemorySourceStore();
    await expect(s.put("short", chunks("ab"), "text/plain", 3)).rejects.toBeInstanceOf(SourceBodyMismatch);
    await expect(s.put("long", chunks("ab", "cd"), "text/plain", 3)).rejects.toBeInstanceOf(SourceBodyMismatch);
    await expect(s.put("nosize", chunks("ab"), "text/plain")).rejects.toThrow();
    expect(s.objects.size).toBe(0);
  });
});
