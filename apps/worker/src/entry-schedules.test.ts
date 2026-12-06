import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The worker has two entry points: index.ts (the HTTP worker) and background.ts (what the VM deploys run).
// A schedule wired into one must be wired into the other (queue-compact once reached only index.ts).
const src = (f: string) => readFileSync(join(__dirname, f), "utf8");

describe("worker entry points", () => {
  it("both start the write-queue retention schedule", () => {
    for (const f of ["index.ts", "background.ts"]) expect(src(f), f).toMatch(/schedules\.push\(queueCompactSchedule\(/);
  });
  it("both start the shared SCHEDULES, the Needs-you email, push and contact triage", () => {
    for (const f of ["index.ts", "background.ts"]) {
      const s = src(f);
      expect(s, f).toContain("[...SCHEDULES]");
      expect(s, f).toContain('name: "needs-you-email"');
      expect(s, f).toContain("pushSchedule(process.env)");
      expect(s, f).toContain('name: "contact-triage"');
    }
  });
});

import { startSchedules } from "./schedules";

describe("a tick that never returns is logged, not silent", () => {
  it("logs 'still running' once it passes 2 minutes, and runs again once it ends", async () => {
    let now = 0;
    const realNow = Date.now;
    Date.now = () => now;
    const fns: Array<() => void> = [];
    const lines: string[] = [];
    let release!: () => void;
    let runs = 0;
    const s = startSchedules(async () => null, {
      schedules: [{ name: "agent", everyMs: 15_000, run: () => { runs++; return new Promise<null>((r) => { release = () => r(null); }); } }],
      timers: { setInterval: (fn) => { fns.push(fn); return fns.length; }, clearInterval: () => {} },
      log: (m) => lines.push(m),
    });
    try {
      void s.tick("agent");
      for (now = 15_000; now <= 180_000; now += 15_000) await s.tick("agent");
      expect(runs).toBe(1);
      expect(lines.filter((l) => /agent: still running after \d+ s/.test(l)).length).toBeGreaterThanOrEqual(1);
      expect(lines.filter((l) => /still running/.test(l)).length).toBeLessThanOrEqual(2);
      release();
      await new Promise((r) => setTimeout(r, 0));
      void s.tick("agent");
      expect(runs).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });
});
