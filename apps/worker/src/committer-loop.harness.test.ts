import { describe, expect, it } from "vitest";
import { recordHarness } from "./committer-loop";

const manifest = (extra: object = {}) => JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "X", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], ...extra });
const h = { name: "oer-course", version: "coursewerk-1.0.2" };

function fake(pending = 0) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  const sql = { async query(text: string, params: unknown[] = []) {
    // The waiting check must read the queue's real column and key format (queue_insert stores `system:<idem>` in idem_key).
    if (text.includes("count(*)")) expect(text).toMatch(/idem_key like 'system:harness:%'/);
    calls.push({ text, params }); return { rows: text.includes("count(*)") ? [{ n: pending }] : [{ id: "q1" }] };
  } };
  return { cfg: { sql } as never, calls };
}
const repo = (text: string | null) => ({ async readFile() { return text; } });
const row = (kind: string, harness?: object) => ({ id: "r1", kind, payload: { files: [], ...(harness ? { harness } : {}) } }) as never;

describe("the course records the release its assistant change was made with (D5/D6)", () => {
  it("queues one settings change with compare-and-swap after an assistant change of another release", async () => {
    const { cfg, calls } = fake();
    await recordHarness(cfg, "pkg-x", row("changeset", h), "head1", repo(manifest()));
    const insert = calls.find((c) => c.text.includes("queue_insert"));
    expect(insert).toBeDefined();
    expect(insert!.params[1]).toBe("system");
    const payload = JSON.parse(String(insert!.params[3]));
    expect(payload.files[0].path).toBe("alembic.json");
    expect(payload.files[0].baseVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(payload.files[0].text).harness).toEqual(h);
  });
  it("queues nothing when the course already says so, for a person's change, or while one is waiting", async () => {
    for (const [r, text, pending] of [
      [row("changeset", h), manifest({ harness: h }), 0],
      [row("sync", h), manifest(), 0],
      [row("changeset"), manifest(), 0],
      [row("changeset", h), manifest(), 1],
    ] as const) {
      const { cfg, calls } = fake(pending);
      await recordHarness(cfg, "pkg-x", r, "head1", repo(text));
      expect(calls.some((c) => c.text.includes("queue_insert"))).toBe(false);
    }
  });
});
