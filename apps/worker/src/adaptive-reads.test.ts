/**
 * A return of thousands of records must not read them one by one (hand-out-v3 §11, claim H.13): GitHub requests
 * counted for the committer's reads.
 */
import { describe, expect, it } from "vitest";
import { gitBlobSha, type WorkingRepoAdapter } from "@alembic/github-bridge";
import { adaptiveReads, WHOLE_AFTER } from "./adaptive-reads";

const enc = (t: string) => new TextEncoder().encode(t);

function world(n: number) {
  const files = new Map<string, Uint8Array>();
  for (let k = 0; k < n; k++) files.set(`private/coursewerk/units/u${k}.json`, enc(`{"k":${k}}\n`));
  const count = { single: 0, listing: 0, archive: 0, blob: 0 };
  const repo = {
    head: async () => "a".repeat(40),
    readFile: async (_ref: string, path: string) => { count.single++; const b = files.get(path); return b ? new TextDecoder().decode(b) : null; },
  } as unknown as WorkingRepoAdapter;
  const client = {
    listTreeEntries: async () => { count.listing++; return { truncated: false, entries: [...files].map(([path, b]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(b), size: b.length })) }; },
    getTreeArchive: async () => { count.archive++; return new Map(files); },
    getBlob: async () => { count.blob++; return new Uint8Array(); },
  };
  return { files, count, read: adaptiveReads(repo, client as never, { owner: "o", repo: "r" }) };
}

describe("the committer's reads (H.13)", () => {
  it("a few files: one read each, no archive", async () => {
    const w = world(10);
    for (const p of w.files.keys()) await w.read.readFile("a".repeat(40), p);
    expect(w.count).toEqual({ single: 10, listing: 0, archive: 0, blob: 0 });
  });

  it("3,000 records at one commit: at most 50 single reads, then one listing and one archive", async () => {
    const w = world(3000);
    for (const [p, b] of w.files) expect(await w.read.readFile("a".repeat(40), p)).toBe(new TextDecoder().decode(b));
    expect(w.count.single).toBe(WHOLE_AFTER);
    expect(w.count.listing).toBe(1);
    expect(w.count.archive).toBe(1);
    expect(w.count.blob).toBe(0);
    expect(w.count.single + w.count.listing + w.count.archive + w.count.blob).toBeLessThan(100);
  });

  it("a missing file reads as missing; refs that aren't commits stay single reads", async () => {
    const w = world(60);
    for (const p of w.files.keys()) await w.read.readFile("a".repeat(40), p);
    expect(await w.read.readFile("a".repeat(40), "nope.md")).toBeNull();
    for (let k = 0; k < 60; k++) await w.read.readFile("main", "private/coursewerk/units/u1.json");
    expect(w.count.archive).toBe(1);
  });
});
