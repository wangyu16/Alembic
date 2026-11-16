# Alembic's icon: the drop

The mark is one copper drop (`#d99a6c`, DESIGN.md's decoration colour) with a highlight cut in the canvas colour,
resting on a line, on the dark canvas (`#0c0e16`). Chosen by the owner on 2026-11-13 from the round-2 comparison.

| Source | Becomes | Mark size |
|---|---|---|
| `favicon.svg` | `src/app/icon.svg` (copied as is) | 80%, so it reads at 16 px |
| `icon.svg` | `public/icons/icon-192.png`, `icon-512.png` (purpose any) | 72% on a rounded tile |
| `maskable.svg` | `public/icons/maskable-192.png`, `maskable-512.png` | 56%, inside the 80% safe circle |
| `favicon.svg` | `public/favicon.ico` (16, 32 and 48 px in one file) | 80% |
| `apple-touch.svg` | `public/icons/apple-touch-icon.png` (180 px; iOS rounds the corners) | 66% |

To remake the PNGs after changing a source, render each SVG at the size above with any SVG renderer (Chrome, rsvg,
Inkscape) to a PNG of exactly that size; `src/app/manifest.test.ts` checks the sizes.

The page head names both favicons (`src/app/layout.tsx`, `metadata.icons`): listing `icons` there replaces Next's
automatic link for `src/app/icon.svg`, so it must name `/icon.svg` and `/favicon.ico` itself.
