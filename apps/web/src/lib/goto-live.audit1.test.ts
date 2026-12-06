/**
 * Audit 1 of 959f55f, LOW-2 — goto-live.ts:20/37. Pages saved "since the index" are kept in the tab's sessionStorage
 * under `alembic.goto.saved.<packageId>`: per course, not per person, and nothing clears it on sign-out. An instructor
 * saves private/answer-key.md, signs out; a co-author signs in in the same tab within 30 minutes: Go to lists the
 * private page and its headings, which the course's own index (filtered by role) never shows them.
 */
import { describe, expect, it } from "vitest";
import { noteSavedPage, withNewest } from "./goto-live";

class Mem { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } }

describe("LOW-2: Go to's saved headings follow the tab, not the person", () => {
  it("a page another person saved in this tab is not listed for the next person", () => {
    const tab = new Mem();
    const t = 1_000_000_000;
    // The instructor saves a private page, then signs out.
    noteSavedPage({ packageId: "pkg", person: "instructor" }, "private/answer-key.md", "# Answer key\n\n## Question 3: the answer is 42\n", t, tab);
    // A co-author signs in in the same tab; the course's index for them has no private pages.
    const index = [{ path: "study-guide/introduction.md", title: "Introduction", sections: ["Gases"] }];
    const out = withNewest({ packageId: "pkg", person: "co-author" }, index, t - 1000, t + 60_000, tab) ?? [];
    expect(out.map((p) => p.path)).not.toContain("private/answer-key.md"); // failed on 959f55f (keys per course only)
  });
});
