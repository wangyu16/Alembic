import { describe, expect, it, vi } from "vitest";
import { QUEUE_RETENTION } from "@alembic/package-ops";
import { queueCompactSchedule } from "./queue-compact-job";

describe("queue-compact schedule", () => {
  it("[QR.1] runs every 10 minutes, calls write_queue_compact, and logs the sizes only when it cleared something", async () => {
    const log = vi.fn();
    const s = queueCompactSchedule(log);
    expect([s.name, s.everyMs]).toEqual(["queue-compact", QUEUE_RETENTION.everyMs]);
    const rpc = vi.fn(async () => ({ rows: 2, bytes_before: 2_097_152, bytes_after: 1000, more: false }));
    expect(await s.run!(rpc)).toBeUndefined();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("queue-compact: 2 finished row(s) cleared, 2.0 MB -> 0.0 MB in 1 call(s)");
    log.mockClear();
    await s.run!(vi.fn(async () => ({ rows: 0, bytes_before: 0, bytes_after: 0, more: false })));
    expect(log).not.toHaveBeenCalled();
  });
});
