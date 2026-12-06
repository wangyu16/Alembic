import { describe, expect, it, vi } from "vitest";
import { ThemeKeySchema } from "@alembic/package-contract";

vi.mock("server-only", () => ({}));

describe("the themes offered per kind of page come from the installed editors (TH.5)", () => {
  it("[TH.5] each kind lists its carrier's own themes (orz-mdhtml, orz-slides, orz-paged), with each carrier's default among them and a swatch where the kit gives colours", async () => {
    const { carrierThemes } = await import("./carrier-themes");
    const t = await carrierThemes();
    const md = (await import("orz-mdhtml-browser")) as unknown as { THEMES: Array<{ id: string }>; DEFAULT_THEME: string };
    const slides = (await import("orz-slides-browser")) as unknown as { THEMES: Array<{ id: string }>; themeSwatch: (id: string) => string };
    const paged = (await import("orz-paged-browser")) as unknown as { THEMES: string[] };
    expect(t.md.themes.map((x) => x.id)).toEqual(md.THEMES.map((x) => x.id));
    expect(t.slides.themes.map((x) => x.id)).toEqual(slides.THEMES.map((x) => x.id));
    expect(t.paged.themes.map((x) => x.id)).toEqual(paged.THEMES);
    for (const k of ["md", "slides", "paged"] as const) {
      expect(t[k].themes.some((x) => x.id === t[k].fallback)).toBe(true);
      // Every theme a carrier offers can be applied (the course operation's id form, ThemeKeySchema).
      for (const x of t[k].themes) expect(ThemeKeySchema.safeParse(x.id).success).toBe(true);
    }
    expect(t.slides.themes[0]!.swatch).toBe(slides.themeSwatch(slides.THEMES[0]!.id));
    expect(t.md.themes.every((x) => x.swatch === null || /^linear-gradient\(135deg, #[0-9a-f]+ 50%, #[0-9a-f]+ 50%\)$/i.test(x.swatch))).toBe(true);
  }, 60_000);
});
