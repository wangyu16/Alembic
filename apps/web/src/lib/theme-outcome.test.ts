import { describe, expect, it } from "vitest";
import { themeOutcomeLine } from "./theme-outcome";

const at = Date.parse("2026-11-26T12:00:00Z");
const row = (status: string, result: unknown, minutesAgo = 1) => ({ status, result, last_error: null, finished_at: new Date(at - minutesAgo * 60_000).toISOString() });

describe("what the last theme change did, in words (TH.7)", () => {
  it("[TH.7] the change's own line after it lands, why nothing changed when refused, a calm line while on its way; nothing after ten minutes", () => {
    expect(themeOutcomeLine(row("done", { summary: "Theme “Orchard” for every study guide page: 17 pages now use it; 2 were already on it" }), at))
      .toEqual({ text: "Theme “Orchard” for every study guide page: 17 pages now use it; 2 were already on it.", tone: "text-ok" });
    expect(themeOutcomeLine(row("done", { files: [{ path: "alembic.json" }, { path: "study-guide/a.md" }, { path: "study-guide/b.md" }] }), at)!.text).toBe("The theme was applied: 2 pages changed.");
    expect(themeOutcomeLine(row("refused", { reason: "every page of that kind already uses “Orchard”" }), at)!.text).toBe("Nothing was changed: every page of that kind already uses “Orchard”.");
    expect(themeOutcomeLine({ status: "queued", result: null, last_error: null, finished_at: null }, at)!.text).toBe("Applying the theme…");
    expect(themeOutcomeLine(row("failed", null), at)!.tone).toBe("text-danger");
    expect(themeOutcomeLine(row("done", { summary: "x" }, 11), at)).toBeNull();
    expect(themeOutcomeLine(null, at)).toBeNull();
  });
});
