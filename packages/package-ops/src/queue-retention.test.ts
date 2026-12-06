import { describe, expect, it, vi } from "vitest";
import { batchable, processRow, type QueueRow, type QueueStore, type WorkingRepo } from "./course-committer";
import { COMPACTED_REFUSAL, compactLogLine, compactQueue, isCompactedStub, QUEUE_RETENTION } from "./queue-retention";
import { ownLandedVersion } from "./sync-entry";

const stub = { files: [{ path: "units/u1/a.md", version: "a".repeat(64) }], compacted: { v: 1, at: "2026-11-24T00:00:00Z", bytes: 9000, whole: false, files: 1 } };

describe("queue retention (0104)", () => {
  it("[QR.1] a run makes at most maxCalls calls with the retention days, stops when nothing more is due, and logs only what it cleared", async () => {
    const rpc = vi.fn(async () => ({ rows: 25, bytes_before: 50 * 1_048_576, bytes_after: 10_000, more: true }));
    const r = await compactQueue(rpc);
    expect(rpc).toHaveBeenCalledTimes(QUEUE_RETENTION.maxCalls);
    expect(rpc).toHaveBeenCalledWith("write_queue_compact", { p_limit: QUEUE_RETENTION.batch, p_done_days: 3, p_ended_days: 14, p_failed_days: null });
    expect([r.rows, r.more]).toEqual([100, true]);
    expect(compactLogLine(r)).toMatch(/^queue-compact: 100 finished row\(s\) cleared, 200\.0 MB -> 0\.0 MB in 4 call\(s\); more due$/);
    const once = vi.fn(async () => ({ rows: "3", bytes_before: "100", bytes_after: "50", more: false }));
    expect(await compactQueue(once)).toMatchObject({ calls: 1, rows: 3, bytesBefore: 100, more: false });
    // Rows due but none cleared (all locked elsewhere): the run stops at once.
    const stuck = vi.fn(async () => ({ rows: 0, bytes_before: 0, bytes_after: 0, more: true }));
    expect((await compactQueue(stuck)).calls).toBe(1);
    expect(compactLogLine({ calls: 1, rows: 0, bytesBefore: 0, bytesAfter: 0, more: false })).toBeNull();
    await expect(compactQueue(async () => { throw new Error("db down"); })).rejects.toThrow("db down");
    // A call that fails (too much at once) is tried again with half the rows, within the call budget.
    const limits: unknown[] = [];
    const heavy = vi.fn(async (_fn: string, a?: Record<string, unknown>) => {
      limits.push(a!["p_limit"]);
      if ((a!["p_limit"] as number) > 6) throw new Error("statement timeout");
      return { rows: a!["p_limit"], bytes_before: 1, bytes_after: 1, more: false };
    });
    expect(await compactQueue(heavy)).toMatchObject({ calls: 3, rows: 6 });
    expect(limits).toEqual([25, 12, 6]);
    // A single row that fails ends the run with its error.
    await expect(compactQueue(async () => { throw new Error("timeout"); }, { batch: 1 })).rejects.toThrow("timeout");
  });

  it("[QR.2] the editor's own landed version comes from a stub's kept sha256, exactly as from the whole text", async () => {
    const result = { at: "b".repeat(40), files: [{ path: "units/u1/a.md", outcome: "landed" }] };
    expect(await ownLandedVersion({ status: "done", payload: stub, result }, "units/u1/a.md")).toEqual({ version: "a".repeat(64), commit: "b".repeat(40) });
    // A `version` on a whole payload (not compacted) is never taken for the text.
    expect(await ownLandedVersion({ status: "done", payload: { files: [{ path: "units/u1/a.md", text: null, version: "a".repeat(64) }] }, result }, "units/u1/a.md")).toBeNull();
    // A malformed kept version: nothing.
    expect(await ownLandedVersion({ status: "done", payload: { ...stub, files: [{ path: "units/u1/a.md", version: "nope" }] }, result }, "units/u1/a.md")).toBeNull();
  });

  it("[QR.3] a compacted row handed to the committer is refused without touching the store or the repo, and never batched", async () => {
    const row: QueueRow = { id: "r1", packageId: "p", kind: "sync", actorId: "u", invokerId: null, attempts: 1, payload: stub as never };
    const touch = () => { throw new Error("touched"); };
    const store = new Proxy({}, { get: touch }) as unknown as QueueStore;
    const repo = new Proxy({}, { get: touch }) as unknown as WorkingRepo;
    expect(await processRow(row, store, repo)).toEqual({ status: "refused", reason: COMPACTED_REFUSAL });
    expect(await processRow({ ...row, kind: "courseop", payload: { op: { op: "removeChapter", slug: "u" }, compacted: stub.compacted } as never }, store, repo))
      .toEqual({ status: "refused", reason: COMPACTED_REFUSAL });
    expect(batchable(row)).toBe(false);
    expect(isCompactedStub({ files: [], compacted: { ...stub.compacted, whole: true } })).toBe(false);
    expect(isCompactedStub({ files: [] })).toBe(false);
    expect(isCompactedStub(null)).toBe(false);
  });
});
