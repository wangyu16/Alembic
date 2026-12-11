/**
 * [2026-12-10 browser check, item 4] An upload said "Added as “alpha (2).txt”" when no file in the folder had the name:
 * the name check counted every path the upload ledger had seen in the last hour, and "alpha.txt" had been moved to
 * Readings/Week 1/Day 1 since. The check reads the course as it is now, with the changes still on their way.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = {
  tree: [] as string[],
  queued: [] as Array<Array<Record<string, unknown>>>,
  /** What the ledger has seen in the last hour (never read for the name any more). */
  ledgerRecent: [] as string[],
  inserted: [] as Array<{ files: Array<{ path: string }> }>,
};
const fakeSql = {
  async query<T>(text: string, args?: unknown[]): Promise<{ rows: T[] }> {
    if (text.includes("sum(size)")) return { rows: [{ bytes: "0" }] as T[] };
    if (text.includes("payload->'files' as files from public.write_queue")) return { rows: state.queued.map((files) => ({ files })) as T[] };
    if (text.includes("select path from public.course_blobs")) return { rows: state.ledgerRecent.map((path) => ({ path })) as T[] };
    if (text.includes("count(*)::int as n from public.course_blobs")) return { rows: [{ n: 1 }] as T[] };
    if (text.includes("queue_insert")) { state.inserted.push(JSON.parse(String(args![3]))); return { rows: [{ id: "w" }] as T[] }; }
    return { rows: [] };
  },
};
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({ owner: "o", name: "r", client: { listTree: async () => ({ paths: state.tree, truncated: false }), uploadBlob: async () => "x" } }),
  freshHead: async () => "head",
}));
vi.mock("@/lib/rate-limit-server", () => ({ checkUserRateLimit: async () => ({ ok: true }), checkPackageRateLimit: async () => ({ ok: true }) }));

const { storePrivateFile } = await import("./private-file-store");
const add = (name: string, folder = "") =>
  storePrivateFile({ sql: fakeSql as never, packageId: "p", uploader: "u", role: "owner", name, folder, replace: null, baseBlob: null, bytes: new TextEncoder().encode(`${name} ${createHash("sha1").update(name).digest("hex")}`), limitBytes: 1e6 });

beforeEach(() => {
  state.tree = ["private/files/Readings/Week 1/Day 1/alpha.txt", "private/files/beta.txt", "alembic.json"];
  state.queued = [];
  state.ledgerRecent = ["private/files/alpha.txt", "private/files/beta.txt"];
  state.inserted = [];
});

describe("an upload's name: the folder as it is now", () => {
  it("a name whose file was moved away is free (no “(2)”), whatever the ledger saw an hour ago", async () => {
    expect(await add("alpha.txt")).toMatchObject({ ok: true, path: "private/files/alpha.txt" });
  });
  it("a file there now, or one being added and not landed yet, takes its name: “(2)”", async () => {
    expect(await add("beta.txt")).toMatchObject({ ok: true, path: "private/files/beta (2).txt" });
    state.queued = [[{ path: "private/files/gamma.txt", baseVersion: null, text: null, blob: { sha: "a".repeat(40), size: 3 } }]];
    expect(await add("gamma.txt")).toMatchObject({ ok: true, path: "private/files/gamma (2).txt" });
  });
  it("a move still on its way frees the old name and takes the new one; a delete on its way frees its name", async () => {
    state.queued = [[{ path: "private/files/X/beta.txt", baseVersion: null, text: null, movedFrom: "private/files/beta.txt", baseBlob: "b".repeat(40) }]];
    expect(await add("beta.txt")).toMatchObject({ ok: true, path: "private/files/beta.txt" });
    expect(await add("beta.txt", "X")).toMatchObject({ ok: true, path: "private/files/X/beta (2).txt" });
    state.queued = [[{ path: "private/files/beta.txt", baseVersion: null, text: null, baseBlob: "b".repeat(40) }]];
    expect(await add("beta.txt")).toMatchObject({ ok: true, path: "private/files/beta.txt" });
  });
});
