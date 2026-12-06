/**
 * Audit 1 of 959f55f, LOW-3 — history/[...path]/page.tsx:36. History's `?w=<queue row id>` reads a row's status and
 * RESULT (outcomes, commits) with the service role, limited to the course but not to the person. Members can list every
 * row id of their course (migration 0060 grants `id`), but not `result`: with `w=<a co-author's sync id>` on any page's
 * History they learn that row's per-page outcome (Both changed or not) and, via "Restoring…" staying on, whether its
 * commit touched that page. Source probe (a server component): the query must be the signed-in person's own row.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const page = readFileSync(fileURLToPath(new URL("../app/workspace/[packageId]/(studio)/history/[...path]/page.tsx", import.meta.url)), "utf8");

describe("LOW-3: History's waiting row is the person's own", () => {
  it("the w= query is limited to actor_id = the signed-in user", () => {
    const q = /select status, result from public\.write_queue where[^`]*/.exec(page)?.[0] ?? "";
    expect(q).not.toBe("");
    expect(q).toMatch(/actor_id\s*=/); // FAILS
  });
});
