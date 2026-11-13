/** Monitoring evaluation and operator emails (C9.1; monitoring-v3 §2–3). */
import { describe, expect, it } from "vitest";
import { THRESHOLDS, WORKER_RED_S, age, buildAlertEmail, evaluateSignals, worst, type RawSignals, type SignalName } from "./monitor";

const calm: RawSignals = {
  worker_age_s: 20, write_queue_waiting: 0, write_queue_oldest_s: null, github_failed_1h: 0, gateway_pending: 0,
  gateway_oldest_s: null, publish_failed_24h: 0, agent_overdue: 0, agent_overdue_oldest_s: null, orphan_holds: 0, orphan_hold_oldest_s: null,
};
const stateOf = (over: Partial<RawSignals>, s: SignalName) => evaluateSignals({ ...calm, ...over }).find((r) => r.signal === s)!.state;

describe("[C9.1] evaluateSignals", () => {
  it("is all green on a calm system, one reading per signal", () => {
    const r = evaluateSignals(calm);
    expect(r.map((x) => x.signal)).toEqual(["worker", "save_queue", "github_pushes", "ai_charges", "publish", "assistant_jobs", "credit_holds"]);
    expect(worst(r.map((x) => x.state))).toBe("green");
  });

  it("turns amber and red exactly at each threshold", () => {
    const T = THRESHOLDS;
    const cases: Array<[SignalName, keyof RawSignals, { amber: number; red: number }, Partial<RawSignals>]> = [
      ["worker", "worker_age_s", T.workerAgeS, {}],
      ["save_queue", "write_queue_oldest_s", T.saveQueueOldestS, { write_queue_waiting: 2 }],
      ["github_pushes", "github_failed_1h", T.githubFailed1h, {}],
      ["ai_charges", "gateway_oldest_s", T.gatewayOldestS, { gateway_pending: 1 }],
      ["publish", "publish_failed_24h", T.publishFailed24h, {}],
    ];
    for (const [sig, key, t, extra] of cases) {
      expect(stateOf({ ...extra, [key]: t.amber - 1 }, sig)).toBe("green");
      expect(stateOf({ ...extra, [key]: t.amber }, sig)).toBe("amber");
      expect(stateOf({ ...extra, [key]: t.red - 1 }, sig)).toBe("amber");
      expect(stateOf({ ...extra, [key]: t.red }, sig)).toBe("red");
    }
    expect(stateOf({ agent_overdue: 1, agent_overdue_oldest_s: 3000 }, "assistant_jobs")).toBe("amber");
    expect(stateOf({ agent_overdue: 1, agent_overdue_oldest_s: T.agentOverdueOldestS.red }, "assistant_jobs")).toBe("red");
    expect(stateOf({ orphan_holds: 2, orphan_hold_oldest_s: 1200 }, "credit_holds")).toBe("amber");
    expect(stateOf({ orphan_holds: 2, orphan_hold_oldest_s: T.orphanHoldOldestS.red }, "credit_holds")).toBe("red");
  });

  it("counts a worker never seen as red, reads numbers sent as strings, and agrees with /api/health's line", () => {
    expect(stateOf({ worker_age_s: null }, "worker")).toBe("red");
    expect(stateOf({ github_failed_1h: "7" }, "github_pushes")).toBe("red");
    expect(WORKER_RED_S).toBe(THRESHOLDS.workerAgeS.red);
  });

  it("describes values in plain words, without developer terms", () => {
    const r = evaluateSignals({ ...calm, write_queue_waiting: 3, write_queue_oldest_s: 720, github_failed_1h: 2 });
    expect(r.find((x) => x.signal === "save_queue")!.value).toBe("3 waiting, oldest due for 12 min");
    for (const x of r) expect(`${x.label} ${x.value} ${x.rule}`).not.toMatch(/\b(commit|branch|merge|webhook|repo|queue row|hold)\b/i);
    expect(age(45)).toBe("45 s");
    expect(age(3 * 3600 + 300)).toBe("3 h 5 min");
    expect(age(3 * 86400)).toBe("3 days");
  });
});

describe("buildAlertEmail", () => {
  it("one email when an episode begins and one when it ends, each with its own idempotency key", () => {
    const opened = buildAlertEmail({ id: 7, signal: "save_queue", change: "opened", opened_at: "2026-11-13T10:00:00Z", closed_at: null, open_value: "4 waiting" }, "op@uni.edu", "https://a.example/admin/health");
    expect(opened.subject).toBe("Alembic: Saving to courses needs attention");
    expect(opened.text).toContain("Now: 4 waiting.");
    expect(opened.html).toContain('href="https://a.example/admin/health"');
    const closed = buildAlertEmail({ id: 7, signal: "save_queue", change: "closed", opened_at: "2026-11-13T10:00:00Z", closed_at: "2026-11-13T10:40:00Z", open_value: null }, "op@uni.edu", "https://a.example/admin/health");
    expect(closed.subject).toBe("Alembic: Saving to courses is back to normal");
    expect(closed.text).toContain("lasted 40 min");
    expect(new Set([opened.idempotencyKey, closed.idempotencyKey]).size).toBe(2);
  });

  it("[C9.13] names the health check's own signal in plain words", () => {
    const e = buildAlertEmail({ id: 9, signal: "monitor", change: "opened", opened_at: "2026-11-13T10:00:00Z", closed_at: null, open_value: null }, "op@uni.edu", "https://a.example/admin/health");
    expect(e.subject).toBe("Alembic: The health check itself needs attention");
  });
});
