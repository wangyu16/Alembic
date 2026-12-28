// Layout audit (owner, 2026-11-03: "make sure to test and correct all these small issues"). Run on the TESTING site:
//   lockf /tmp/orz-heavy.lock node docs/blind-critique/tools/layout-audit.mjs [comma-separated URLs]
// Checks each page at 1440, 1024 and 390 px (fold-outs closed, then opened): elements wider than their container,
// past the screen edge, clipped text, tap targets under 24 px on a phone. Screenshots go to /tmp/ui-audit/.

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(process.env.ORZ_PLAYWRIGHT_FROM ?? new URL("../../../../orz-paged/package.json", import.meta.url)) // Playwright from the sibling orz-paged checkout (orz-family layout);
const { chromium } = require("playwright-core");
// AUDIT_BASE: another site (e.g. a local production server); AUDIT_WIDTHS: "390,768,1280" instead of the three below.
const H = process.env.AUDIT_BASE ?? "https://alembic-test.orz.how", id = "pkg-general-chemistry-tneui2rv", W = `${H}/workspace/${id}`;
const pages = (process.argv[2] ?? "").split(",").filter(Boolean);
const urls = pages.length ? pages : [
  "/workspace", `${W}/course`, `${W}/publish`, `${W}/needs-you`, `${W}/people`, `${W}/assistant`,
  `${W}/history/study-guide/gases.md`, `${W}/doc/study-guide/gases.md`, `${W}/doc/slides/gases.slides.md`, `${W}/doc/practice/gases.md`, `${W}/doc/ATTRIBUTION.md`,
  "/workspace/credit", "/workspace/settings", "/portal", "/guide", "/guide/start", "/guide/writing", "/guide/publish", "/guide/together", "/guide/help", `/p/${id}`, "/try", "/contact",
].map((u) => (u.startsWith("http") ? u : H + u));
const role = process.env.ROLE ?? "owner";
const b = await chromium.launch({ headless: true, channel: "chrome" });
const out = [];
const sizes = process.env.AUDIT_WIDTHS
  ? process.env.AUDIT_WIDTHS.split(",").map(Number).map((w) => [w, w < 640 ? 844 : 900, w < 640 ? "phone" : `w${w}`])
  : [[1440, 900, "desk"], [1024, 768, "tablet"], [390, 844, "phone"]];
for (const [w, h, tag] of sizes) {
  const ctx = await b.newContext({ storageState: `${process.env.HOME}/.alembic-testing/sessions/${role}.json`, viewport: { width: w, height: h }, ...(tag === "phone" ? { isMobile: true, hasTouch: true } : {}) });
  const page = await ctx.newPage();
  for (const url of urls) {
    try { await page.goto(url, { waitUntil: "load", timeout: 45000 }); await page.waitForTimeout(2500); } catch { out.push({ tag, url, issue: "load timeout" }); continue; }
    await page.waitForTimeout(url.includes("/doc/") ? 3500 : 800);
    const name = url.replace(H, "").replace(/[^a-z0-9]+/gi, "_").slice(0, 60);
    const passes = [["closed", false], ["open", true]];
    for (const [state, open] of passes) {
      if (open) await page.evaluate(() => document.querySelectorAll("details:not([data-popover])").forEach((d) => { d.open = true; }));
      await page.waitForTimeout(200);
      const found = await page.evaluate((phone) => {
        const res = []; const vw = document.documentElement.clientWidth;
        const scrolls = (el) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true; } return false; };
        const desc = (el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}.${String(el.className?.baseVal ?? el.className ?? "").split(/\s+/).slice(0, 4).join(".")} "${(el.innerText ?? el.value ?? "").trim().replace(/\s+/g, " ").slice(0, 50)}"`;
        const flagged = new Set();
        for (const el of document.body.querySelectorAll("*")) {
          if (el.closest("svg") && el.tagName !== "svg") continue;
          const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden") continue;
          const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
          if (el.closest(".sr-only")) continue;
          { const d = el.parentElement?.closest("details"); if (d && !d.open && !el.matches("summary") && !el.closest("summary")) continue; }
          if (r.right < -1000) continue;
          const pos = cs.position;
          if ((r.right > vw + 1 || r.left < -1) && !scrolls(el) && !flagged.has(el.parentElement)) { res.push(`past screen (${Math.round(r.left)}..${Math.round(r.right)} of ${vw}): ${desc(el)}`); flagged.add(el); continue; }
          const p = el.parentElement;
          if (p && pos !== "absolute" && pos !== "fixed" && !flagged.has(p)) {
            const pr = p.getBoundingClientRect(); const ps = getComputedStyle(p);
            const inner = pr.right - parseFloat(ps.borderRightWidth); const innerL = pr.left + parseFloat(ps.borderLeftWidth);
            if ((r.right > inner + 1.5 || r.left < innerL - 1.5) && ps.overflowX === "visible" && ps.display !== "inline" && cs.display !== "inline") { res.push(`wider than its container by ${Math.round(Math.max(r.right - inner, innerL - r.left))}px: ${desc(el)} in ${desc(p).slice(0, 60)}`); flagged.add(el); }
          }
          if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === "hidden" || cs.overflowX === "clip") && cs.textOverflow !== "ellipsis" && el.children.length === 0 && (el.innerText ?? "").trim()) res.push(`text clipped: ${desc(el)}`);
          if (phone && /^(A|BUTTON|SELECT|SUMMARY|INPUT)$/.test(el.tagName) && cs.display !== "inline" && (r.height < 24 || r.width < 24) && el.type !== "checkbox" && el.type !== "radio" && el.type !== "hidden") res.push(`small tap target ${Math.round(r.width)}×${Math.round(r.height)}: ${desc(el)}`);
        }
        return res;
      }, tag === "phone");
      for (const f of found) out.push({ tag, url: url.replace(H, ""), state, issue: f });
      await page.screenshot({ path: `/tmp/ui-audit/${tag}-${name}-${state}.png`, fullPage: true });
    }
  }
  await ctx.close();
}
await b.close();
writeFileSync(`/tmp/ui-audit/findings-${role}.json`, JSON.stringify(out, null, 1));
const uniq = new Map(); for (const o of out) { const k = `${o.tag} ${o.url} ${o.issue}`; uniq.set(k, o); }
console.log(`${uniq.size} findings`); for (const k of uniq.keys()) console.log(k);
