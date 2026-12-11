/**
 * Closed-loop round 1 audit probes for the committer's adaptive reads (Door E b, commit 375dd19). A failing test is a
 * finding (see the audit report).
 */
import { describe, expect, it } from "vitest";
import { gitBlobSha, type WorkingRepoAdapter } from "@alembic/github-bridge";
import { adaptiveReads, WHOLE_AFTER } from "./adaptive-reads";

const enc = (t: string) => new TextEncoder().encode(t);

describe("audit1: adaptive reads across a return's queued changes", () => {
  it("[LOW] the hand-out commit (every change's merge base) stays cached while each change reads a new head (no re-download per change)", async () => {
    const files = new Map<string, Uint8Array>();
    for (let k = 0; k < 200; k++) files.set(`private/coursewerk/units/u${k}.json`, enc(`{"k":${k}}\n`));
    const archives = new Map<string, number>();
    const repo = { head: async () => "h", readFile: async (_r: string, p: string) => new TextDecoder().decode(files.get(p) ?? new Uint8Array()) } as unknown as WorkingRepoAdapter;
    const client = {
      listTreeEntries: async () => ({ truncated: false, entries: [...files].map(([path, b]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(b), size: b.length })) }),
      getTreeArchive: async (_c: unknown, ref: string) => { archives.set(ref, (archives.get(ref) ?? 0) + 1); return new Map(files); },
      getBlob: async () => new Uint8Array(),
    };
    const read = adaptiveReads(repo, client as never, { owner: "o", repo: "r" });
    const base = "b".repeat(40);
    // Three queued parts of one return: each reads its own head and the hand-out commit, file by file (processRow).
    for (const head of ["1", "2", "3"].map((c) => c.repeat(40))) {
      for (const p of files.keys()) { await read.readFile(head, p); await read.readFile(base, p); }
    }
    expect(WHOLE_AFTER).toBe(50);
    expect(archives.get(base)).toBe(1);
  });
});
