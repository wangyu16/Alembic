/** One meter, one rule (owner 2026-12-01): the ceiling, the limit a job may hold, and the line people read. */
import { describe, expect, it } from "vitest";
import { conversationDefaultBudget, DEFAULT_JOB_CEILING, jobCeiling, jobCostLine, jobLimit, MIN_JOB_CREDITS } from "./job-credit";

const sqlReturning = (c: unknown) => ({ query: async () => ({ rows: [{ c }] }) }) as never;

describe("[JC] one ceiling per job", () => {
  it("[OM.1] [JC-1] a job holds the ceiling, or the person's free credit when lower (whole credits, never above either)", () => {
    expect(jobLimit(300, 1000)).toBe(300);
    expect(jobLimit(300, 120.9)).toBe(120);
    expect(jobLimit(50, 49.99)).toBe(49);
    for (const [c, b] of [[300, 0], [300, MIN_JOB_CREDITS - 0.01], [300, -3], [300, Number.NaN], [2, 1000]] as const) expect(jobLimit(c, b)).toBeNull();
    for (let i = 0; i < 200; i++) {
      const c = 1 + Math.floor(Math.random() * 1000), b = Math.random() * 2000;
      const n = jobLimit(c, b);
      if (n !== null) { expect(n).toBeLessThanOrEqual(c); expect(n).toBeLessThanOrEqual(b); expect(n).toBeGreaterThanOrEqual(MIN_JOB_CREDITS); }
    }
  });
  it("[OM.1] [JC-2] a conversation's default is 200, or the ceiling when lower", () => {
    expect(conversationDefaultBudget(300)).toBe(200);
    expect(conversationDefaultBudget(120)).toBe(120);
  });
  it("[OM.1] [JC-3] the ceiling is the operator's; a database without it (or a bad value) reads the default", async () => {
    expect(await jobCeiling(sqlReturning("150.0000"))).toBe(150);
    expect(await jobCeiling(sqlReturning(null))).toBe(DEFAULT_JOB_CEILING);
    const logs: string[] = [];
    expect(await jobCeiling({ query: async () => { throw new Error("function public.max_job_credits() does not exist"); } } as never, (m) => logs.push(m))).toBe(DEFAULT_JOB_CEILING);
    expect(logs.join()).toMatch(/does not exist/);
  });
  it("[OM.1] [JC-4] one plain line: pay what it uses, up to N, stop any time", () => {
    expect(jobCostLine(300)).toBe("You pay only for what it uses, up to 300 credits; you can stop it at any time.");
  });
});
