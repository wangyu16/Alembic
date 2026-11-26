import "server-only";
/**
 * The themes a page's header may name, per kind of page, from the installed orz editors themselves (FC-19 kits:
 * `THEMES`, `DEFAULT_THEME`, slides' `themeSwatch`), as their own theme pickers list them. Never a list of our own:
 * a new carrier release brings its themes here by itself. Each with a small swatch (page colour and signature colour,
 * split diagonally, as orz-slides draws its picker's dot) when the kit gives the colours.
 */
import type { OrzKind } from "@/lib/orz-editor/kit";

export interface CarrierTheme { id: string; name: string; swatch: string | null }
export type CarrierThemes = Readonly<Record<OrzKind, { themes: readonly CarrierTheme[]; fallback: string }>>;

type MdTheme = { id: string; name: string; paper?: string; accent?: string };
type SlidesKit = { THEMES: ReadonlyArray<{ id: string; name: string }>; DEFAULT_THEME: string; themeSwatch?: (id: string) => string };

const colour = (c: unknown) => (typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c) ? c : null);
const swatchOf = (t: MdTheme | undefined) => {
  const paper = colour(t?.paper);
  const accent = colour(t?.accent);
  return paper && accent ? `linear-gradient(135deg, ${paper} 50%, ${accent} 50%)` : null;
};

let cached: Promise<CarrierThemes> | null = null;

export function carrierThemes(): Promise<CarrierThemes> {
  cached ??= (async () => {
    const [md, slides, paged] = await Promise.all([
      import("orz-mdhtml-browser") as unknown as Promise<{ THEMES: readonly MdTheme[]; DEFAULT_THEME: string }>,
      import("orz-slides-browser") as unknown as Promise<SlidesKit>,
      import("orz-paged-browser") as unknown as Promise<{ THEMES: readonly string[]; DEFAULT_THEME: string }>,
    ]);
    const byId = new Map(md.THEMES.map((t) => [t.id, t]));
    return {
      md: { themes: md.THEMES.map((t) => ({ id: t.id, name: t.name, swatch: swatchOf(t) })), fallback: md.DEFAULT_THEME },
      slides: { themes: slides.THEMES.map((t) => ({ id: t.id, name: t.name, swatch: slides.themeSwatch?.(t.id) ?? null })), fallback: slides.DEFAULT_THEME },
      // Print themes are named by id only; they are orz-markdown's light themes, so their names and colours are the page themes'.
      paged: { themes: paged.THEMES.map((id) => ({ id, name: byId.get(id)?.name ?? id, swatch: swatchOf(byId.get(id)) })), fallback: paged.DEFAULT_THEME },
    };
  })().catch((e) => {
    cached = null; // a failed load is tried again next time
    throw e;
  });
  return cached;
}
