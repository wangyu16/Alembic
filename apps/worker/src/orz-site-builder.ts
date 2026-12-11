/**
 * orz-site on the worker (A12). The build runs in a CHILD process with its
 * own memory limit and a time limit (review round 2, H-A): one course's
 * build can't exhaust the worker that commits every course's work. The child
 * loads orz-site and the installed carriers from the worker's own
 * node_modules (they read their shells from disk, so they aren't bundled).
 */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { SiteBuilder } from "./site-build-loop";
import { ALEMBIC_CREDIT, cleanRawHtml, frontPageSiteConfig, pathHref, plainLine, type FrontPageSiteConfig, type MdToken, type OwnerProfile } from "@alembic/package-ops";
import { ADDONS, breakBraces, coursePageNameTitle, definitionOf, MAX_COURSE_PAGES, publicCoursePages, TERM_ARCHIVE_PAGE, TERM_ARCHIVE_TITLE, websiteEarlierTerms, websiteTermItems, type AddonManifest, type FrontPageOption, type SiteType } from "@alembic/package-contract";
import { md } from "orz-markdown";

/** The generated front page as Publish would write any page: raw HTML outside the safe list turned into text (round 2 H-A). */
const cleanIndex = (text: string): string | null => {
  const r = cleanRawHtml(text, (src) => md.parse(src, {}) as unknown as MdToken[], (src) => md.render(src));
  return r.ok ? r.text : null;
};

/** Output limits (checked in the child before anything is written). */
export const SITE_OUT = { maxFiles: 4000, maxFileBytes: 15 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024 };
const CHILD_HEAP_MB = 256;
const CHILD_TIMEOUT_MS = 120_000;
/** Rebuilds after leaving out failing pages (each round leaves out at least one page or the settings). */
const MAX_BUILD_ROUNDS = 4; // each round is a whole build inside the child's time limit (round 1 audit L2)

/**
 * What a reader sees when they open a published page's editor (the pencil, "Edit and more"; owner 2026-11-17): the
 * page's edits stay on their device, and Save reads "Download a copy". Students are the readers: plain words.
 */
export const READER_NOTICE = "You’re editing your own copy. Changes can’t be saved to this website — use “Download a copy” to keep them.";

/**
 * The config a course's website is built with: the course's own
 * `orz-site.json` or orz-site's defaults (titled with the course), with what
 * the worker never allows forced: no network includes, pages that load the
 * engine from the CDN (never inlined into every page), and — when the
 * installed orz-site knows it (`readerCopy` in its defaults, orz-site 0.2) —
 * every page a reader copy (its editor says edits can't be saved to the
 * website; FC-18 §8.2 `readerCopy`).
 */
/**
 * The website's navigation bar (orz-site 0.3 `nav`, FC-18 §8.2 `siteNav`; family notes/REQUEST-orz-site-nav.md):
 * the course title linking the front page, and each page's previous / next page in the course's order. Mechanism
 * only: the order and the words come from the site type's definition (its units and `unitLinks`, its front page's
 * site documents) and the course's own titles, never from Alembic.
 */
export interface SiteNav { title: string; home: string | null; pages: string[]; labels: Record<string, string> }

/**
 * The config a course's website is built with: the course's own
 * `orz-site.json` or orz-site's defaults (titled with the course), with what
 * the worker never allows forced (see below) and — when the installed
 * orz-site knows `nav` (orz-site 0.3) and the course's settings set none —
 * the course's navigation bar.
 */
export function siteConfig(own: unknown, title: string | null, defaults: Record<string, unknown>, o: { courseIndex?: boolean; readerCopy?: boolean; nav?: SiteNav | null; front?: FrontPageSiteConfig | null } = {}): Record<string, unknown> {
  return withFront(withNav(forcedConfig(own, title, defaults, o), own, defaults, o.nav ?? null), defaults, o.front ?? null);
}

/** Whether the installed orz-site draws front pages and the credit (0.4: `credit` and `index.template` in its defaults). */
export const knowsFrontPage = (defaults: Record<string, unknown>): boolean =>
  "credit" in defaults && !!defaults["index"] && typeof defaults["index"] === "object" && "template" in (defaults["index"] as object);

/**
 * Whether the installed orz-site draws the front page's course pages (`index.data.pages`, orz-site 0.5, owner
 * 2026-12-06). An older one refuses the key (`unknown-key`, which would drop the whole template), so it never gets it.
 */
export const knowsFrontPagePages = (version: unknown): boolean => {
  const m = typeof version === "string" ? /^(\d+)\.(\d+)\.\d+/.exec(version) : null;
  return !!m && (Number(m[1]) > 0 || Number(m[2]) >= 5);
};

/** The front page's config without its course pages (for an orz-site before 0.5). */
export function withoutFrontPages(front: FrontPageSiteConfig | null): FrontPageSiteConfig | null {
  if (!front?.index || !("pages" in front.index.data)) return front;
  const { pages: _pages, ...data } = front.index.data;
  return { ...front, index: { ...front.index, data } };
}

/**
 * The course's own pages as the front page lists them (orz-site 0.5 `index.data.pages`): the public manifest's list
 * (published own pages, in their order, each with its title) whose page is in the website, as text paths orz-site
 * maps to their pages. Empty when none.
 */
export function frontCoursePages(manifest: { pages?: unknown }, paths: Iterable<string>): Array<{ title: string; href: string }> {
  const has = new Set(paths);
  return publicCoursePages(manifest.pages).filter((p) => has.has(p.path)).slice(0, MAX_COURSE_PAGES)
    .map((p) => ({ title: plainLine(p.title, 200) ?? coursePageNameTitle(p.path), href: pathHref(p.path) }));
}

/**
 * The front page (orz-site 0.4, owner 2026-11-28): the credit on EVERY Alembic website (all websites made by Alembic
 * link back to it), the course's own settings' credit replaced; with a template, orz-site writes the front page
 * (`index.template`, `blocks`, `data`; the generated index on). An orz-site that doesn't know the keys never gets
 * them (an unknown key would stop the build).
 */
function withFront(config: Record<string, unknown>, defaults: Record<string, unknown>, front: FrontPageSiteConfig | null): Record<string, unknown> {
  if (!knowsFrontPage(defaults)) return config;
  if (!front) return config;
  const out: Record<string, unknown> = { ...config, credit: front.credit };
  if (front?.index) {
    const index = (config["index"] && typeof config["index"] === "object" ? config["index"] : {}) as Record<string, unknown>;
    out["index"] = { ...index, mode: "auto", template: front.index.template, blocks: front.index.blocks, data: front.index.data };
  }
  // The website's theme (contract draft 17): the front page (or the contents page) wears it, unless the course's own
  // orz-site.json names one.
  if (front.theme) {
    const index = (out["index"] && typeof out["index"] === "object" ? out["index"] : {}) as Record<string, unknown>;
    if (index["theme"] === undefined || index["theme"] === null) out["index"] = { ...index, theme: front.theme };
  }
  return out;
}

/**
 * The course's own `nav` wins, including `"nav": null` (the course opts out of navigation); an orz-site that doesn't
 * know the key never gets it (an unknown key would stop the build).
 */
function withNav(config: Record<string, unknown>, own: unknown, defaults: Record<string, unknown>, nav: SiteNav | null): Record<string, unknown> {
  const ownSetsNav = !!own && typeof own === "object" && !Array.isArray(own) && "nav" in own;
  if (!("nav" in defaults) || ownSetsNav || !nav) return config;
  return { ...config, nav };
}

function forcedConfig(own: unknown, title: string | null, defaults: Record<string, unknown>, o: { courseIndex?: boolean; readerCopy?: boolean } = {}): Record<string, unknown> {
  const base = own && typeof own === "object" && !Array.isArray(own) ? { ...(own as Record<string, unknown>) } : { ...defaults };
  if (!own && title) base["index"] = { ...((defaults["index"] as Record<string, unknown> | undefined) ?? {}), title: title.slice(0, 200) };
  // Alembic wrote the course's own front page (index.md + index.html): orz-site's generated index stays off.
  if (!own && o.courseIndex) base["index"] = { ...((base["index"] as Record<string, unknown> | undefined) ?? {}), mode: "off" };
  const includes = base["includes"] && typeof base["includes"] === "object" ? (base["includes"] as Record<string, unknown>) : {};
  const links = base["links"] && typeof base["links"] === "object" ? (base["links"] as Record<string, unknown>) : {};
  // A link or include to a page that isn't published never stops the website (family SITE-TYPE-CONTRACT §8).
  // A course's own readerCopy is replaced too (a published course page is always a reader's copy); an orz-site that
  // doesn't know the key never gets it (an unknown key would stop the build).
  const reader = o.readerCopy !== false && "readerCopy" in defaults;
  const { readerCopy: _own, ...rest } = base;
  return { ...rest, delivery: "cdn", inline: [], links: { ...links, missing: "warn" }, includes: { ...includes, network: false, missing: "warn" }, ...(reader ? { readerCopy: { notice: READER_NOTICE } } : {}) };
}

/**
 * What of the public tree becomes website input: everything but the course's
 * own files that aren't pages (the public manifest, the site settings), which
 * are read here for the title and the course's own settings.
 */
export function siteInputFiles(files: Map<string, Uint8Array>): { files: Map<string, Uint8Array>; ownConfig: unknown; title: string | null; ownIndex: boolean; indexFallback?: string; nav?: SiteNav; settingsIgnored?: true } {
  const decode = (b: Uint8Array | undefined) => (b ? (JSON.parse(new TextDecoder().decode(b)) as unknown) : null);
  // The course's own site settings: invalid ones are ignored and Alembic's defaults used (SITE-TYPE-CONTRACT §5).
  let ownConfig: unknown = null;
  let settingsIgnored = false;
  try { ownConfig = decode(files.get("orz-site.json")); } catch { settingsIgnored = true; }
  const manifest = decode(files.get("alembic.json")) as { title?: unknown; details?: unknown; units?: unknown; chapters?: unknown } | null;
  const title = typeof manifest?.title === "string" && manifest.title.trim() ? manifest.title.trim() : null;
  const out = new Map(files);
  out.delete("orz-site.json");
  out.delete("alembic.json");
  // The course's own index, from its chapters in order (RC.16), unless the course has its own site settings or index.
  const ownIndex = ownConfig !== null || out.has("index.md") || out.has("index.html");
  if (!ownIndex && manifest) {
    // The course website's old home page is retired (course-map-v3 §5): never read into the front page.
    const full = cleanIndex(courseIndexText(manifest, [...out.keys()]));
    const plain = cleanIndex(courseIndexText({ ...manifest, terms: undefined, currentTerm: undefined }, [...out.keys()]));
    out.set("index.md", new TextEncoder().encode(full ?? plain ?? `# ${title ?? "Course"}\n`));
    // The bare address opens the course's front page; the stub carries the course's own title (escaped).
    const t = (title ?? "Course").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    out.set("index.html", new TextEncoder().encode(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=index.md.html"><title>${t}</title><a href="index.md.html">Open ${t}</a>\n`));
  }
  // The earlier terms' archive (course-map-v3 §5, owner 2026-12-06: earlier semesters are a public archive): a page the
  // website generates, linked at the bottom of the menu, never over a course file at that place.
  let archived = false;
  if (manifest && !out.has(TERM_ARCHIVE_PAGE)) {
    const archive = termArchiveText(manifest, [...out.keys()]);
    const text = archive ? cleanIndex(archive) : null;
    if (text) { out.set(TERM_ARCHIVE_PAGE, new TextEncoder().encode(text)); archived = true; }
  }
  // A plain front page to fall back on if this term's lines can't be built (round 1 audit L1).
  const indexFallback = !ownIndex && manifest ? (cleanIndex(courseIndexText({ ...manifest, terms: undefined, currentTerm: undefined }, [...out.keys()])) ?? undefined) : undefined;
  // The menu links the archive only when Alembic generated it (P-L6), never a course file at that place.
  const nav = manifest ? courseNav(manifest, [...out.keys()], undefined, { archive: archived }) : null;
  return { files: out, ownConfig, title, ownIndex, ...(indexFallback ? { indexFallback } : {}), ...(nav ? { nav } : {}), ...(settingsIgnored ? { settingsIgnored: true as const } : {}) };
}

/**
 * The course website's front page (SITE-TYPE-CONTRACT §5 `website`), from the site type's own definition: its
 * `front` entries in order (the title, a detail, the units, links to site documents), each unit with the documents
 * `unitLinks` names (only those published), with the definition's labels and names. The course-website add-on's lines
 * (this term's pages) come before the units; its retired home page is never read (course-map-v3 §5). Alembic names no
 * document itself (FD-10).
 */
export function courseIndexText(m: { title?: unknown; details?: unknown; units?: unknown; chapters?: unknown; terms?: unknown; currentTerm?: unknown; type?: unknown; pages?: unknown }, paths: readonly string[], def: SiteType = definitionOf(m)): string {
  const has = new Set(paths);
  // Every value written into the generated page is text, never markup (round 1 audit H1: the page is made after
  // Publish's raw-HTML cleaning, so titles and file names must be escaped here).
  const clean = (t: string) => breakBraces(t.replace(/[\r\n]+/g, " ")).trim()
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/([\[\]\\`*_])/g, "\\$1");
  const target = (p: string) => `<${p.split("/").map(encodeURIComponent).join("/")}>`;
  const plainTitle = typeof m.title === "string" && m.title.trim() ? m.title : null;
  const headerTitle = plainTitle ? breakBraces(plainTitle.replace(/[\r\n]+/g, " ")).trim() : "Course";
  const lines = ["{{nyml", "kind: document", "format: 1", `title: ${headerTitle}`, "}}", ""];
  const doc = (id: string) => def.documents.find((d) => d.id === id);
  // Never a document the type doesn't list (`website: false`, draft 19: public, not listed).
  const unitDocs = (def.website?.unitLinks ?? def.documents.filter((d) => d.scope === "unit").map((d) => d.id))
    .map((id) => doc(id)).filter((d): d is NonNullable<typeof d> => !!d && d.scope === "unit" && d.website !== false)
    .map((d) => ({ label: d.label, path: (slug: string) => d.path.split("{unit}").join(slug) }));
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  // A paragraph of text that would start a heading, a list or a quote stays text.
  const asText = (t: string) => t.replace(/^([#>+-])/, "\\$1").replace(/^(\d+)([.)])/, "$1\\$2");
  const front = def.website?.front ?? [{ show: "title" }, { show: "units" }];
  for (const e of front as Array<{ show: string; id?: string; doc?: string }>) {
    if (e.show === "title") lines.push(`# ${plainTitle ? clean(plainTitle) : "Course"}`, "");
    else if (e.show === "detail" && e.id) {
      // The course's details (manifest `details`); older manifests kept them at the top level.
      const d = (m as { details?: unknown }).details;
      const v = d && typeof d === "object" && typeof (d as Record<string, unknown>)[e.id] === "string" ? (d as Record<string, unknown>)[e.id] : (m as Record<string, unknown>)[e.id];
      // A detail's paragraphs (a blank line between them, as typed in Course details) stay paragraphs; each is text.
      if (typeof v === "string" && v.trim()) for (const para of v.split(/\n[ \t]*\n/)) if (para.trim()) lines.push(asText(clean(para)), "");
    } else if (e.show === "units") {
      // The add-ons' lines (the registry: the course website's term pages).
      for (const a of ADDONS) lines.push(...a.front({ m: m as AddonManifest, paths, clean, target }));
      // The site's units (`chapters` in settings written before 2026-11-02, SITE-TYPE-CONTRACT §14).
      const list = Array.isArray(m.units) ? m.units : m.chapters;
      const chapters = Array.isArray(list) ? (list as Array<{ slug?: unknown; title?: unknown }>) : [];
      const listed = chapters.filter((c) => typeof c.slug === "string" && unitDocs.some((d) => has.has(d.path(c.slug as string))));
      if (listed.length) {
        lines.push(`## ${clean(cap(def.names.units ?? "units"))}`, "");
        listed.forEach((c, k) => {
          const links = unitDocs.filter((d) => has.has(d.path(c.slug as string))).map((d) => `[${clean(d.label)}](${target(d.path(c.slug as string))})`);
          lines.push(`${k + 1}. **${clean(typeof c.title === "string" ? c.title : (c.slug as string))}** — ${links.join(" · ")}`);
        });
        lines.push("");
      }
    } else if (e.show === "link" && e.doc) {
      const d = doc(e.doc);
      if (d && d.scope === "site" && d.website !== false && has.has(d.path)) lines.push(`[${clean(d.label)}](${target(d.path)})  `);
    }
  }
  // The course's own pages (owner 2026-12-06), in their order, after the course type's: only those published.
  const own = publicCoursePages((m as { pages?: unknown }).pages).filter((p) => has.has(p.path));
  if (own.length) {
    if (lines[lines.length - 1] !== "") lines.push("");
    for (const p of own) lines.push(`[${clean(p.title)}](${target(p.path)})  `);
  }
  // The last line of every Alembic website (owner 2026-11-28), as orz-site ends its own generated index.
  lines.push("", "---", "", `[${ALEMBIC_CREDIT.text}](${ALEMBIC_CREDIT.href})`);
  return lines.join("\n") + "\n";
}

/** Text for a generated page: never markup (titles and names escaped; the page is made after Publish's cleaning). */
const cleanText = (t: string) => breakBraces(t.replace(/[\r\n]+/g, " ")).trim()
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/([\[\]\\`*_])/g, "\\$1");

/**
 * The earlier terms' archive page (course-map-v3 §5): each earlier term with its published items (only those on and in
 * the public copy, from the public manifest), newest first. null when there is none. Links are relative to the page's
 * place (`current/`).
 */
export function termArchiveText(m: { title?: unknown; terms?: unknown; currentTerm?: unknown }, paths: readonly string[]): string | null {
  const earlier = websiteEarlierTerms(m, paths);
  if (!earlier.length) return null;
  const folder = TERM_ARCHIVE_PAGE.split("/").slice(0, -1).join("/") + "/";
  const target = (p: string) => `<${(p.startsWith(folder) ? p.slice(folder.length) : `../${p}`).split("/").map(encodeURIComponent).join("/").replace(/%2E%2E/g, "..")}>`;
  const lines = ["{{nyml", "kind: document", "format: 1", `title: ${TERM_ARCHIVE_TITLE}`, "}}", "", `# ${TERM_ARCHIVE_TITLE}`, ""];
  const course = typeof m.title === "string" && m.title.trim() ? m.title : null;
  if (course) lines.push(`Earlier terms of ${cleanText(course)}: their pages as they were published.`, "");
  for (const t of earlier) {
    lines.push(`## ${cleanText(t.title)}`, "");
    for (const i of t.items) lines.push(`- [${cleanText(i.title)}](${target(i.path)})`);
    lines.push("");
  }
  lines.push("---", "", `[${ALEMBIC_CREDIT.text}](${ALEMBIC_CREDIT.href})`);
  return lines.join("\n") + "\n";
}

/** A title or label as orz-site's `nav` takes it: one line, no control or format character, at most 200 code units. */
const navText = (t: string): string | null => {
  let s = t.replace(/[\p{Cc}\p{Cs}\u2028\u2029]|(?![\u200c\u200d])\p{Cf}/gu, " ").replace(/\s+/g, " ").trim();
  if (s.length > 200) s = s.slice(0, /[\uD800-\uDBFF]/.test(s.charAt(199)) ? 199 : 200).trim();
  return /[^\p{Z}\p{C}\p{M}]/u.test(s) ? s : null;
};

/**
 * The course's navigation (orz-site 0.3 `nav`): title = the course title; home = the front page (`index.md`);
 * pages = each unit's published documents in the site type's `unitLinks` order, unit by unit in the course's order,
 * then the site documents its front page links, then the course's own pages in their order; labels = "{unit title} ·
 * {document label}" (a site document: its label; an own page: its title). Null when nothing is published.
 */
export function courseNav(m: { title?: unknown; units?: unknown; chapters?: unknown; type?: unknown; pages?: unknown; terms?: unknown; currentTerm?: unknown }, paths: readonly string[], def: SiteType = definitionOf(m), opts: { archive?: boolean } = {}): SiteNav | null {
  const has = new Set(paths);
  const doc = (id: string) => def.documents.find((d) => d.id === id);
  // Never a document the type doesn't list (`website: false`, draft 19: public, not listed): reachable by its address only.
  const unitDocs = (def.website?.unitLinks ?? def.documents.filter((d) => d.scope === "unit").map((d) => d.id))
    .map((id) => doc(id)).filter((d): d is NonNullable<typeof d> => !!d && d.scope === "unit" && d.website !== false);
  const list = Array.isArray(m.units) ? m.units : m.chapters;
  const units = Array.isArray(list) ? (list as Array<{ slug?: unknown; title?: unknown }>) : [];
  const pages: string[] = [];
  const labels: Record<string, string> = {};
  const push = (path: string, label: string | null) => {
    if (!has.has(path) || pages.includes(path)) return;
    pages.push(path);
    if (label) labels[path] = label;
  };
  for (const u of units) {
    if (typeof u.slug !== "string") continue;
    const unitTitle = typeof u.title === "string" && u.title.trim() ? u.title : u.slug;
    for (const d of unitDocs) push(d.path.split("{unit}").join(u.slug), navText(`${unitTitle} · ${d.label}`));
  }
  for (const e of (def.website?.front ?? []) as Array<{ show: string; doc?: string }>) {
    const d = e.show === "link" && e.doc ? doc(e.doc) : undefined;
    if (d && d.scope === "site" && d.website !== false) push(d.path, navText(d.label));
  }
  // Then the course's own pages (owner 2026-12-06), in their order: only those published.
  for (const p of publicCoursePages((m as { pages?: unknown }).pages)) push(p.path, navText(p.title));
  // Then this term's items that are on, in their order, and last the earlier terms' archive (course-map-v3 §5).
  for (const it of websiteTermItems(m as { terms?: unknown; currentTerm?: unknown }, paths)) push(it.path, navText(it.title));
  if (opts.archive) push(TERM_ARCHIVE_PAGE, TERM_ARCHIVE_TITLE);
  if (pages.length === 0) return null;
  const title = (typeof m.title === "string" && navText(m.title)) || "Course";
  return { title, home: has.has("index.md") ? "index.md" : null, pages, labels };
}

/** The builder as run inside the child: orz-site in this process. */
export async function inProcessBuilder(): Promise<SiteBuilder> {
  const site = await import("orz-site/node");
  const { carriers } = await site.loadCarriers();
  const versions = await site.installedVersions();
  // The installed orz-site's own version (its main entry): what of the front page's data it takes.
  const pagesKnown = knowsFrontPagePages(await import("orz-site").then((m) => (m as { VERSION?: unknown }).VERSION, () => null));
  return {
    // The website never fails because of one page (family SITE-TYPE-CONTRACT §8): a page with errors is left out and
    // the site built again; an error tied to no page (the course's own site settings) means building with Alembic's
    // defaults instead. Only what no page explains stops the build.
    async build(files, o) {
      const defaults = { ...site.defaultConfig(), carriers: versions } as unknown as Record<string, unknown>;
      const input = new Map(files);
      const leftOut: string[] = [];
      let own = o.ownConfig;
      let settingsIgnored = false;
      // The reader notice never stops a website: carriers that can't carry it (before 1.3) build without it.
      let readerCopy = true;
      // Nor does the navigation bar: an orz-site or carriers that can't draw it (before 0.3 / 1.4) build without it.
      let nav = o.nav ?? null;
      // Nor does the front page: a template orz-site can't draw from these facts falls back to Alembic's simple list
      // (the credit stays); a credit it refuses is left out. The template replaces only the index Alembic wrote.
      // The course pages on it only when orz-site knows them (0.5); pages it refuses are left out, never the template.
      let front: FrontPageSiteConfig | null = o.front ?? { credit: { ...ALEMBIC_CREDIT } };
      if (!pagesKnown) front = withoutFrontPages(front);
      let template = !!front?.index && o.courseIndex === true && knowsFrontPage(defaults);
      const frontFault = (f: { target?: string; path?: string }) => /^(index\.(template|blocks|data)|credit)\b/.test(f.target ?? "") || (template && f.path === "index.html");
      const describe = (f: { path?: string; line?: number; message: string }) => `${f.path ? `${f.path}${f.line ? `:${f.line}` : ""}: ` : ""}${f.message}`;
      for (let round = 0; round < MAX_BUILD_ROUNDS; round++) {
        // With a template the front page is orz-site's: Alembic's own index (index.md and its index.html) stays out,
        // and the navigation bar's home is the generated front page.
        const files = template ? new Map([...input].filter(([p]) => p !== "index.md" && p !== "index.html")) : input;
        const config = siteConfig(own, o.title, defaults, {
          courseIndex: o.courseIndex === true && !template, readerCopy, nav: template && nav ? { ...nav, home: null } : nav,
          front: front ? { credit: front.credit, ...(template && front.index ? { index: front.index } : {}) } : null,
        });
        const r = await site.buildSite(files, config, { carriers, baseUrl: o.baseUrl, offline: true });
        if (r.ok) return { ok: true, files: r.files, errors: [], warnings: r.report.warnings.length, leftOut, settingsIgnored, ...(o.front?.index ? { frontPage: template ? "template" as const : "fallback" as const } : {}) };
        if (template && front?.index && "pages" in front.index.data && r.report.errors.some((f) => /^index\.data\.pages\b/.test(f.target ?? ""))) { front = withoutFrontPages(front); round--; continue; }
        if (template && r.report.errors.some(frontFault)) { template = false; round--; continue; }
        if (front && r.report.errors.some((f) => (f.target ?? "").startsWith("credit"))) { front = null; round--; continue; }
        if (readerCopy && r.report.errors.some((f) => f.code === "reader-copy-unsupported")) { readerCopy = false; round--; continue; }
        if (nav && r.report.errors.some((f) => f.code === "nav-unsupported" || (f.target ?? "").startsWith("nav"))) { nav = null; round--; continue; }
        const atFault = [...new Set(r.report.errors.map((f) => f.path).filter((p): p is string => !!p && input.has(p)))];
        // The generated front page at fault: fall back to the plain one (without the home page and term), never none.
        if (atFault.includes("index.md") && o.indexFallback && new TextDecoder().decode(input.get("index.md")) !== o.indexFallback) {
          input.set("index.md", new TextEncoder().encode(o.indexFallback));
          for (const p of atFault) if (p !== "index.md") { input.delete(p); leftOut.push(p); }
          continue;
        }
        if (atFault.length) { for (const p of atFault) { input.delete(p); leftOut.push(p); } continue; }
        if (own && !settingsIgnored) { own = null; settingsIgnored = true; continue; }
        return { ok: false, files: new Map(), errors: r.report.errors.map(describe), warnings: r.report.warnings.length, leftOut, settingsIgnored };
      }
      return { ok: false, files: new Map(), errors: ["Too many pages couldn't be built"], warnings: 0, leftOut, settingsIgnored };
    },
  };
}

/** The builder the worker uses: each build in a fresh child process (`script` = the bundled site-child.mjs). */
export function childProcessBuilder(script: string): SiteBuilder {
  return {
    async build(files, o) {
      const dir = await mkdtemp(join(tmpdir(), "alembic-site-"));
      try {
        for (const [path, bytes] of files) {
          const at = join(dir, "in", path);
          if (relative(join(dir, "in"), at).startsWith("..")) throw new Error(`bad path ${path}`);
          await mkdir(dirname(at), { recursive: true });
          await writeFile(at, bytes);
        }
        await writeFile(join(dir, "job.json"), JSON.stringify(o));
        const code = await new Promise<number | null>((resolve) => {
          // None of the worker's secrets (database, App key) reach the child (review r3 L2).
          const child = spawn(process.execPath, [`--max-old-space-size=${CHILD_HEAP_MB}`, script, dir], {
            stdio: ["ignore", "ignore", "pipe"], cwd: dir, env: { PATH: process.env["PATH"] ?? "", NODE_ENV: "production" },
          });
          let err = "";
          child.stderr.on("data", (d: Buffer) => { if (err.length < 2000) err += d.toString(); });
          const t = setTimeout(() => child.kill("SIGKILL"), CHILD_TIMEOUT_MS);
          // A child that can't start (too many processes or files) fails this build, never the worker (r3 L3).
          child.on("error", (e) => { clearTimeout(t); console.error(`[alembic-worker] site child didn't start: ${e.message}`); resolve(null); });
          child.on("close", (c) => { clearTimeout(t); if (c !== 0 && err) console.error(`[alembic-worker] site child: ${err.slice(0, 500)}`); resolve(c); });
        });
        // The child explains a failure it caught in result.json; no result means it was stopped (time, memory) (r3 L4).
        const result = await readFile(join(dir, "result.json"), "utf8").then((t) => JSON.parse(t) as { ok: boolean; errors: string[]; warnings: number; leftOut?: string[]; settingsIgnored?: boolean; frontPage?: "template" | "fallback" }).catch(() => null);
        if (!result || (code !== 0 && result.ok)) return { ok: false, files: new Map(), errors: ["The website build ran out of time or memory"], warnings: 0 };
        const out = new Map<string, Uint8Array>();
        if (result.ok) {
          const root = join(dir, "out");
          for (const rel of await listFiles(root)) out.set(rel, await readFile(join(root, rel)));
        }
        return { ...result, files: out };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/**
 * The front page's config for a build (owner 2026-11-28): the choice the run recorded, the course's facts from the
 * public tree (its public settings, the About page, the citation file, this term's pages), the owner's About you and
 * the publish date. The credit always. Pure over its inputs.
 */
export function siteFrontPage(files: ReadonlyMap<string, Uint8Array>, recorded: unknown, o: { owner: OwnerProfile | null; packageId: string; updated: string | null; siteUrl: string }): FrontPageSiteConfig {
  const text = (p: string): string | null => {
    const b = files.get(p);
    if (!b) return null;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return null; }
  };
  let manifest: Record<string, unknown> = {};
  try { const m = JSON.parse(text("alembic.json") ?? "{}") as unknown; if (m && typeof m === "object" && !Array.isArray(m)) manifest = m as Record<string, unknown>; } catch { /* no settings: no facts */ }
  let def: SiteType | undefined;
  try { def = definitionOf(manifest); } catch { def = undefined; }
  const stored = recorded && typeof recorded === "object" && !Array.isArray(recorded) ? (recorded as FrontPageOption) : null;
  const front = frontPageSiteConfig(def, stored, { manifest, paths: [...files.keys()], read: text, owner: o.owner, packageId: o.packageId, updated: o.updated, siteUrl: o.siteUrl });
  // The teacher's own course pages (owner 2026-12-06), published ones in their order: a template lists them (orz-site
  // 0.5 `index.data.pages`; the builder leaves them out for an older orz-site).
  const pages = front.index ? frontCoursePages(manifest, files.keys()) : [];
  return pages.length && front.index ? { ...front, index: { ...front.index, data: { ...front.index.data, pages } } } : front;
}
