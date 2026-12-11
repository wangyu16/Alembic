/**
 * The Front page panel's live preview (owner 2026-11-28), drawn in the browser by orz-site itself (its main entry is
 * the browser-safe core): the config comes from `frontPageSiteConfig` — the same function the website build uses —
 * over the course's facts as the next Publish would put them up, so the page is what Publish builds.
 *
 * Only the pages behind the links are stand-ins: the front page reads nothing of a page but its path, its title and
 * its theme, so each page is given to orz-site as a header-only text, read by stand-in carriers (the real ones are
 * ~1.3 MB each and would only assemble pages nobody sees here). The front page's own fonts are inlined as data
 * addresses (the preview has no site folder), and its links don't navigate inside the preview.
 */
import { breakBraces } from "@alembic/package-contract";
import { frontPageSiteConfig, type FrontBlock } from "@alembic/package-ops/front-page";
import type { FrontPagePreviewFacts } from "./front-page-facts";

type Kind = "md" | "slides" | "paged";
const kindOf = (p: string): Kind | null => (/\.slides\.md$/i.test(p) ? "slides" : /\.paged\.md$/i.test(p) ? "paged" : /\.md$/i.test(p) ? "md" : null);
/** One line of header text (no line break, no closing braces). */
const line = (t: string) => breakBraces(t.replace(/[\r\n]+/g, " ")).trim();

/** A page as the front page sees it: a header with its title and theme, and a body. */
export function standInText(title: string, theme?: string): string {
  return `{{nyml\nkind: document\nformat: 1\ntitle: ${line(title) || "Page"}\n${theme ? `theme: ${line(theme)}\n` : ""}}}\n\n.\n`;
}

/** Carriers that read a stand-in's header and assemble nothing worth showing (only the front page is shown). */
export function standInCarriers(): Record<Kind, unknown> {
  const make = (kind: Kind) => ({
    kind, version: "0.0.0-preview", formats: [1],
    assemble: () => "<!doctype html><title>page</title>",
    extract: () => null,
    readDocument: (text: string) => {
      const field = (k: string) => new RegExp(`^${k}: (.*)$`, "m").exec(text)?.[1]?.trim();
      const title = field("title") ?? "Page";
      const theme = field("theme");
      return { kind, format: 1, header: { fields: { kind: "document", title, ...(theme ? { theme } : {}) } }, meta: { title }, title, lint: [] };
    },
  });
  return { md: make("md"), slides: make("slides"), paged: make("paged") };
}

const pageLabel = (p: string) => (p.split("/").pop() ?? p).replace(/\.(slides|paged)?\.?md$/i, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(s);
}

export type PreviewResult = { kind: "page"; html: string } | { kind: "simple" } | { kind: "failed"; message: string };

/** The front page for this choice, drawn by orz-site (`site`: its main entry, imported by the caller). */
export async function renderFrontPagePreview(
  site: { buildSite: (files: Map<string, Uint8Array>, config: unknown, env: unknown) => Promise<{ ok: boolean; files: Map<string, Uint8Array>; report: { errors: Array<{ message: string }> } }> },
  facts: FrontPagePreviewFacts,
  choice: { template: string | null; blocks: FrontBlock[] },
): Promise<PreviewResult> {
  const cfg = frontPageSiteConfig(facts.def, choice, { ...facts, read: (p) => facts.texts[p] ?? null });
  if (!cfg.index) return { kind: "simple" };
  const enc = new TextEncoder();
  const titleOf = new Map<string, string>();
  for (const ch of (cfg.index.data.chapters ?? []) as Array<{ title: string; pages: string[] }>) for (const p of ch.pages) titleOf.set(p, ch.title);
  const files = new Map<string, Uint8Array>();
  for (const p of facts.paths) {
    if (kindOf(p)) files.set(p, enc.encode(standInText(facts.pages[p]?.title ?? titleOf.get(p) ?? pageLabel(p), facts.pages[p]?.theme)));
    else if (!p.includes("/")) files.set(p, new Uint8Array(0)); // a root file the front page may link (the licence)
  }
  const config = {
    format: 1, delivery: "cdn", texts: false, sitemap: false,
    links: { missing: "warn" }, includes: { allowedHosts: [], network: false, missing: "warn" },
    index: { mode: "auto", title: facts.manifest.title.slice(0, 200), ...cfg.index,
      // The teacher's own course pages (orz-site 0.5), as the website's front page lists them.
      ...(facts.coursePages?.length ? { data: { ...cfg.index.data, pages: facts.coursePages } } : {}) },
    credit: cfg.credit,
  };
  let r: Awaited<ReturnType<typeof site.buildSite>>;
  try {
    r = await site.buildSite(files, config, { carriers: standInCarriers(), offline: true });
  } catch (e) {
    return { kind: "failed", message: (e as Error).message.slice(0, 200) };
  }
  const page = r.ok ? r.files.get("index.html") : undefined;
  if (!page) return { kind: "failed", message: r.report.errors[0]?.message.slice(0, 200) ?? "the front page couldn't be drawn" };
  let html = new TextDecoder().decode(page);
  // Its fonts, inline (the site's font folder isn't there in a preview).
  html = html.replace(/url\(orz-site-fonts\/([A-Za-z0-9._-]+)\)/g, (m, name: string) => {
    const b = r.files.get(`orz-site-fonts/${name}`);
    return b ? `url(data:font/woff2;base64,${base64(b)})` : m;
  });
  // Links stay put in the preview (they open the course's pages on the website).
  html = html.replace(/<\/head>/i, "<style>a{pointer-events:none;cursor:default}</style></head>");
  return { kind: "page", html };
}
