// The guide's screenshots (apps/web/public/guide/*.webp), taken from the TESTING site in the light theme. Read-only:
// it opens pages and takes pictures, nothing else (no typing, no clicks that change anything). Run from the repo root:
//   lockf /tmp/orz-heavy.lock node apps/web/scripts/guide-screenshots.mjs [name,name,…]
// Uses the owner's saved testing session (~/.alembic-testing/sessions/owner.json) and Chrome. Pictures are 1100 px
// wide, encoded as WebP by Chrome itself (no image library needed). Names: new-course, course, doc-study, publish,
// history, try (try needs no session; pass TRY_ORIGIN to take it from another site, e.g. a local production server).
// Note (2026-12-11): course, publish, history and doc-study were retaken by hand from a demo course (course list
// pinned, the Publish dialog open with ticks, the owner's name swapped); rerunning them here gives the older, plainer views.
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.ORZ_PLAYWRIGHT_FROM ?? new URL("../../../../orz-paged/package.json", import.meta.url)) // Playwright from the sibling orz-paged checkout (orz-family layout);
const { chromium } = require("playwright-core");
const H = "https://alembic-test.orz.how";
const C = `${H}/workspace/pkg-general-chemistry-tneui2rv`;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "guide");
const W = 1100;

/** name → where, how tall, and (optionally) the one element to take. */
const SHOTS = {
  "new-course": { url: `${H}/workspace`, height: 900, element: "main section.panel" },
  course: { url: `${C}/course`, height: 700 },
  "doc-study": { url: `${C}/doc/study-guide/thermochemistry.md`, height: 600, wait: 7000 },
  publish: { url: `${C}/publish`, height: 800 },
  history: { url: `${C}/history/study-guide/gases.md`, height: 600 },
  try: { url: `${process.env.TRY_ORIGIN ?? H}/try`, height: 620, signedOut: true },
};
const wanted = (process.argv[2] ?? Object.keys(SHOTS).join(",")).split(",").filter(Boolean);

const b = await chromium.launch({ headless: true, channel: "chrome" });
const theme = (origin) => [{ name: "alembic-theme", value: "light", url: origin }];
const owner = await b.newContext({ storageState: `${process.env.HOME}/.alembic-testing/sessions/owner.json`, viewport: { width: W, height: 900 } });
await owner.addCookies(theme(H));
const visitor = await b.newContext({ viewport: { width: W, height: 900 } });

/** PNG bytes → WebP bytes, through a canvas in Chrome. */
async function toWebp(page, png) {
  const data = `data:image/png;base64,${png.toString("base64")}`;
  const out = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d").drawImage(img, 0, 0);
    return { url: c.toDataURL("image/webp", 0.86), w: c.width, h: c.height };
  }, data);
  return { bytes: Buffer.from(out.url.split(",")[1], "base64"), w: out.w, h: out.h };
}

for (const name of wanted) {
  const s = SHOTS[name];
  if (!s) { console.log(`unknown: ${name}`); continue; }
  const ctx = s.signedOut ? visitor : owner;
  if (s.signedOut) await visitor.addCookies(theme(new URL(s.url).origin));
  const page = await ctx.newPage();
  await page.setViewportSize({ width: W, height: s.height });
  await page.goto(s.url, { waitUntil: "load", timeout: 60000 });
  await page.waitForTimeout(s.wait ?? 3000);
  const png = s.element ? await page.locator(s.element).first().screenshot() : await page.screenshot({ fullPage: false });
  const { bytes, w, h } = await toWebp(page, png);
  writeFileSync(join(OUT, `${name}.webp`), bytes);
  console.log(`${name}.webp ${w}×${h} ${Math.round(bytes.length / 1024)} KB`);
  await page.close();
}
await b.close();
