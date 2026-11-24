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
