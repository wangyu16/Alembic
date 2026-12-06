import { describe, expect, it } from "vitest";
import { gitBlobSha, treeReader, TreeTooManyFilesError } from "./client";
import { GitHubError } from "./http";

const enc = (t: string) => new TextEncoder().encode(t);

function fake(files: Record<string, string>, opts: { substituted?: string; sizeEach?: number } = {}) {
  const calls = { list: 0, archive: 0, blob: 0 };
  const bytes = new Map(Object.entries(files).map(([p, t]) => [p, enc(t)]));
  const byBlob = new Map([...bytes].map(([, b]) => [gitBlobSha(b), b]));
  return {
    calls,
    client: {
      async listTreeEntries() {
        calls.list++;
        return { entries: [...bytes].map(([path, b]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(b), size: opts.sizeEach ?? b.length })), truncated: false };
      },
      async getTreeArchive() {
        calls.archive++;
        const m = new Map(bytes);
        if (opts.substituted) m.set(opts.substituted, enc("$Format:%H$ substituted by git archive"));
        return m;
      },
      async getBlob(_c: unknown, sha: string) { calls.blob++; return byBlob.get(sha)!; },
    },
  };
}

describe("reading many files of one tree", () => {
  it("[RC.11] [RC.18] a course-size tree costs one listing and one archive for all its files; each file is checked against its blob id", async () => {
    const files = Object.fromEntries(Array.from({ length: 330 }, (_, k) => [`study-guide/ch${k}.md`, `# ${k}`]));
    const f = fake(files, { substituted: "study-guide/ch7.md" });
    const read = treeReader(f.client as never, { owner: "o", repo: "r" });
    const got = await Promise.all(Object.keys(files).map((p) => read("W", p)));
    expect(got.map((b) => new TextDecoder().decode(b!))).toEqual(Object.values(files)); // ch7 comes from its blob, not the archive's altered copy
    expect(await read("W", "missing.md")).toBeNull();
    expect(f.calls).toEqual({ list: 1, archive: 1, blob: 1 });
  });

  it("[RC.18] a tree bigger than the archive limit is read blob by blob (bounded memory), never as one archive", async () => {
    const f = fake({ "assets/a.pdf": "a", "assets/b.pdf": "b" }, { sizeEach: 60 * 1024 * 1024 });
    const read = treeReader(f.client as never, { owner: "o", repo: "r" });
    await read("W", "assets/a.pdf"); await read("W", "assets/b.pdf");
    expect(f.calls).toEqual({ list: 1, archive: 0, blob: 2 });
  });
});

describe("files the reader skips (a course's private files, owner 2026-12-03)", () => {
  it("[RC.18] skipped files don't count toward the archive limit, and the archive is asked to keep only the others", async () => {
    const files: Record<string, string> = { "study-guide/a.md": "a", "private/files/huge.mp4": "x" };
    const f = fake(files);
    const kept: string[] = [];
    f.client.listTreeEntries = async () => ({ entries: Object.entries(files).map(([path, t]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(enc(t)), size: path.startsWith("private/files/") ? 900 * 1024 * 1024 : 1 })), truncated: false });
    (f.client as { getTreeArchive: unknown }).getTreeArchive = async (_c: unknown, _r: string, _max: number, keep?: (p: string) => boolean) => {
      f.calls.archive++;
      for (const p of Object.keys(files)) if (keep?.(p)) kept.push(p);
      return new Map([["study-guide/a.md", enc("a")]]);
    };
    const read = treeReader(f.client as never, { owner: "o", repo: "r" }, { archiveMaxBytes: 10 * 1024 * 1024, skip: (p) => p.startsWith("private/files/") });
    expect(new TextDecoder().decode((await read("W", "study-guide/a.md"))!)).toBe("a");
    expect(f.calls.archive).toBe(1);
    expect(kept).toEqual(["study-guide/a.md"]);
  });
});

describe("when the archive can't be had (audit r3 MEDIUM-5)", () => {
  it("[RC.18] a failed archive (too big unpacked, LFS, outage) falls back to blob reads, without asking for the archive again", async () => {
    const f = fake({ "study-guide/a.md": "a", "study-guide/b.md": "b" });
    f.client.getTreeArchive = async () => { f.calls.archive++; throw new RangeError("Cannot create a Buffer larger than maxOutputLength"); };
    const read = treeReader(f.client as never, { owner: "o", repo: "r" });
    expect(new TextDecoder().decode((await read("W", "study-guide/a.md"))!)).toBe("a");
    expect(new TextDecoder().decode((await read("W", "study-guide/b.md"))!)).toBe("b");
    expect(f.calls).toEqual({ list: 1, archive: 1, blob: 2 });
  });

  it("[RC.11] a rate-limited archive is reported as busy, not worked around with one request per file", async () => {
    const f = fake({ "study-guide/a.md": "a", "study-guide/b.md": "b" });
    f.client.getTreeArchive = async () => { f.calls.archive++; throw new GitHubError("rate limited", 403, undefined, { rateLimited: true }); };
    const read = treeReader(f.client as never, { owner: "o", repo: "r" });
    await expect(read("W", "study-guide/a.md")).rejects.toMatchObject({ rateLimited: true });
    expect(f.calls.blob).toBe(0);
  });

  it("[RC.11] without the archive, a tree past the caller's bound is refused, not read one request per file (2026-11-07)", async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`private/coursewerk/verification/r${k}.json`, `{}${k}`]));
    const f = fake(files);
    f.client.getTreeArchive = async () => { f.calls.archive++; throw new Error("timed out"); };
    const read = treeReader(f.client as never, { owner: "o", repo: "r" }, { blobReadsMax: 20 });
    await expect(read("W", "private/coursewerk/verification/r0.json")).rejects.toBeInstanceOf(TreeTooManyFilesError);
    expect(f.calls.blob).toBe(0);
    // within the bound, the fallback stands
    const g = fake(files);
    g.client.getTreeArchive = async () => { g.calls.archive++; throw new Error("timed out"); };
    const ok = treeReader(g.client as never, { owner: "o", repo: "r" }, { blobReadsMax: 30 });
    expect(new TextDecoder().decode((await ok("W", "private/coursewerk/verification/r1.json"))!)).toBe("{}1");
  });
});
