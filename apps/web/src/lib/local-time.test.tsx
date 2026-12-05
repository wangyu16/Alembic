/** Dates on public pages use the same basis as the workspace's (the course's zone first, then the reader's own). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalDate } from "./local-time";

describe("LocalDate", () => {
  it("renders the day in the course's zone on the server, not the UTC day", () => {
    // 03:30 UTC on Nov 15 is still Nov 14 in the course's zone (America/Chicago).
    const html = renderToStaticMarkup(<LocalDate at="2026-11-15T03:30:00Z" />);
    expect(html).toContain("Nov 14, 2026");
    expect(html).toContain('dateTime="2026-11-15T03:30:00.000Z"');
  });

  it("the public course page's Updated date uses it, not a UTC slice", () => {
    const src = readFileSync(join(__dirname, "../app/p/[packageId]/page.tsx"), "utf8");
    expect(src).toMatch(/Updated <LocalDate at=\{course\.updated_at\} \/>/);
    expect(src).not.toMatch(/toISOString\(\)\.slice\(0, 10\)/);
  });
});
