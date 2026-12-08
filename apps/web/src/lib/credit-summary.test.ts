import { describe, expect, it } from "vitest";
import { creditActivity, entrySign, finishedLine, formatCredits, summarizeCredit, summaryAvailable, taskWords, type CreditEntryRow } from "./credit-summary";

const e = (kind: string, amount: number, job_id: string | null = null): CreditEntryRow => ({ kind, amount: String(amount), job_id });

describe("summarizeCredit", () => {
  it("given is what was granted, not what is left of it (the blind-read bug: 906.54 available · 906.54 given)", () => {
    const s = summarizeCredit([
      e("grant", 1000),
      e("hold", 50, "j1"), e("capture", 40, "j1"), e("capture", 3.46, "j1"), e("release", 6.54, "j1"),
      e("hold", 60, "j2"), e("capture", 50, "j2"), e("release", 10, "j2"),
    ]);
    expect(s.given).toBe(1000);
    expect(s.used).toBeCloseTo(93.46, 4);
    expect(s.setAside).toBe(0);
    expect(summaryAvailable(s)).toBeCloseTo(906.54, 4);
  });

  it("a running task's unused hold is set aside; an overrun is part of what it used", () => {
    const s = summarizeCredit([
      e("top-up", 20),
      e("hold", 10, "a"), e("capture", 3, "a"),                       // running, 7 still set aside
      e("hold", 2, "b"), e("capture", 3, "b"), e("overrun", 1, "b"), // running, over its hold
    ]);
    expect(s.used).toBe(6);
    expect(s.setAside).toBe(7);
    // ledger: 20 − 10 − 2 − 1 (overrun to debt) = 7
    expect(summaryAvailable(s)).toBe(7);
  });

  it("refunds are returned; expiry, reversal and allowance moves add up like the ledger", () => {
    const rows = [
      e("grant", 10), e("top-up", 30), e("debt-paid", 2),
      e("hold", 5, "j"), e("capture", 4, "j"), e("refund", 4, "j"), e("release", 1, "j"),
      e("expiry", 3), e("reversal", 6), e("transfer-out", 8), e("transfer-in", 2), e("overrun", 1),
    ];
    const s = summarizeCredit(rows, 0.5);
    expect(s).toMatchObject({ given: 10, bought: 30, returned: 4, expired: 3.5, takenBack: 6, toAllowances: 8, fromAllowances: 2, used: 5 });
    const plus = ["grant", "top-up", "transfer-in", "release", "refund"];
    const minus = ["hold", "overrun", "transfer-out", "expiry", "reversal"];
    const ledger = rows.reduce((n, r) => n + (plus.includes(r.kind) ? Number(r.amount) : minus.includes(r.kind) ? -Number(r.amount) : 0), 0) - 0.5;
    expect(summaryAvailable(s)).toBeCloseTo(ledger, 6);
  });

  it("accepts rows already grouped per kind and task", () => {
    const s = summarizeCredit([e("hold", 9, "j"), e("capture", 4, "j"), e("release", 5, "j")]);
    expect(s.used).toBe(4);
    expect(s.setAside).toBe(0);
  });
});

describe("formatCredits and entrySign", () => {
  it("always two decimals, no negative zero", () => {
    expect(formatCredits(906.5432)).toBe("906.54");
    expect(formatCredits(1000)).toBe("1,000.00");
    expect(formatCredits(0.1)).toBe("0.10");
    expect(formatCredits(-0.001)).toBe("0.00");
  });
  it("signs follow the ledger", () => {
    expect(entrySign("grant")).toBe("+");
    expect(entrySign("hold")).toBe("−");
    expect(entrySign("capture")).toBe("");
  });
});

describe("creditActivity", () => {
  const at = (kind: string, amount: number, job: string | null, t: string) => ({ ...e(kind, amount, job), created_at: `2026-11-10T20:${t}:00Z` });
  it("a task's hold, captures and release are one row, newest first; given credit is listed", () => {
    const rows = creditActivity([
      at("grant", 1000, null, "00"),
      at("hold", 60, "j1", "01"), at("capture", 10, "j1", "02"), at("capture", 7.73, "j1", "03"), at("release", 42.27, "j1", "04"),
      at("hold", 45, "j2", "05"), at("capture", 1.27, "j2", "06"),
    ]);
    expect(rows.map((r) => r.type)).toEqual(["task", "task", "entry"]);
    expect(rows[0]).toMatchObject({ jobId: "j2", setAside: 45, used: 1.27, returned: 0, running: true, net: 45 });
    expect(rows[1]).toMatchObject({ jobId: "j1", setAside: 60, returned: 42.27, running: false, startedAt: "2026-11-10T20:01:00Z" });
    expect((rows[1] as { used: number }).used).toBeCloseTo(17.73, 4);
    expect((rows[1] as { net: number }).net).toBeCloseTo(17.73, 4);
    expect(rows[2]).toMatchObject({ kind: "grant", amount: 1000 });
  });
  it("a failed task's refund and an overrun count in what it took", () => {
    const [r] = creditActivity([
      at("hold", 5, "j", "01"), at("capture", 4, "j", "02"), at("overrun", 1, "j", "03"), at("refund", 4, "j", "04"), at("release", 0, "j", "05"),
    ]);
    expect(r).toMatchObject({ type: "task", setAside: 5, used: 4, refunded: 4, running: false, net: 2 });
  });
});

describe("G9 critic 4: a finished task whose unused credit is on its way back", () => {
  const ended = "2026-11-17T16:00:00Z";
  it("says finished and when the unused part comes back, counting down from the settle delay", () => {
    expect(finishedLine(ended, new Date("2026-11-17T16:00:00Z"), 11)).toBe("finished — the unused part comes back within about 11 minutes");
    expect(finishedLine(ended, new Date("2026-11-17T16:03:00Z"), 11)).toBe("finished — the unused part comes back within about 8 minutes");
    expect(finishedLine(ended, new Date("2026-11-17T16:10:30Z"), 11)).toBe("finished — the unused part comes back within about 1 minute");
    expect(finishedLine(ended, new Date("2026-11-17T16:12:00Z"), 11)).toBe("finished — the unused part comes back any minute now");
  });
  it("the credit page uses the orchestrator's own delay, not a number of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const page = readFileSync(join(__dirname, "../app/workspace/credit/page.tsx"), "utf8");
    expect(page).toMatch(/minutes: SETTLE_AFTER_MINUTES, conversationSeconds: CONVERSATION_SETTLE_SECONDS/);
    // Never the job's ledger id through the person's own client (0072 doesn't grant it: the read was refused, §22).
    expect(page).not.toMatch(/from\("agent_jobs"\)\.select\("ai_job_id/);
  });
});

describe("blind check 2026-12-08 (§22): an ended conversation reads as ended, its credit back within about 2 minutes", () => {
  const rule = { minutes: 11, conversationSeconds: 60 };
  const at = (s: string) => new Date(`2026-12-08T15:${s}Z`);
  it("[AS.47e] [AS.47] [AS.P12] a conversation: open while it is, ended with a short countdown once it ended", () => {
    expect(taskWords(true, { endedAt: null, conversation: true, cleanupPending: false }, at("00:00"), rule)).toEqual({ label: "Conversation with the assistant", state: "open", finished: false });
    expect(taskWords(true, { endedAt: "2026-12-08T15:00:00Z", conversation: true, cleanupPending: false }, at("00:10"), rule))
      .toEqual({ label: "Conversation with the assistant", state: "ended — the unused part comes back within about 2 minutes", finished: true });
    expect(taskWords(true, { endedAt: "2026-12-08T15:00:00Z", conversation: true, cleanupPending: false }, at("02:30"), rule).state).toBe("ended — the unused part comes back any minute now");
    expect(taskWords(false, { endedAt: "2026-12-08T15:00:00Z", conversation: true, cleanupPending: false }, at("03:00"), rule)).toEqual({ label: "Conversation with the assistant", state: null, finished: false, endedAt: "2026-12-08T15:00:00Z" });
  });
  it("[AS.47f] [AS.47] a conversation whose cleanup is pending keeps the 11 minutes; a task is as before; nothing known reads as running", () => {
    expect(taskWords(true, { endedAt: "2026-12-08T15:00:00Z", conversation: true, cleanupPending: true }, at("00:00"), rule).state).toBe("ended — the unused part comes back within about 11 minutes");
    expect(taskWords(true, { endedAt: "2026-12-08T15:00:00Z", conversation: false, cleanupPending: false }, at("03:00"), rule).state).toBe("finished — the unused part comes back within about 8 minutes");
    expect(taskWords(true, undefined, at("00:00"), rule)).toEqual({ label: "Assistant task", state: "still running", finished: false });
    // [AS.P12f] Every row names its course and kind; a finished conversation its end time (second blind check, §22.5).
    expect(taskWords(true, { endedAt: null, conversation: true, cleanupPending: false, course: "General  Chemistry I" }, at("00:00"), rule).label).toBe("Conversation with the assistant · General Chemistry I");
    expect(taskWords(false, { endedAt: "2026-12-08T15:00:00Z", conversation: false, cleanupPending: false, course: "Gases" }, at("03:00"), rule)).toEqual({ label: "Assistant task · Gases", state: null, finished: false, endedAt: "2026-12-08T15:00:00Z" });
  });
});
