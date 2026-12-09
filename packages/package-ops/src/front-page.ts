/**
 * The course website's front page (owner decisions 2026-11-28; orz-site 0.4 `index.template`, `index.blocks`,
 * `index.data`, `credit`, FC-20). Course options → Front page stores the person's choice in alembic.json
 * (`options.frontPage = { template, blocks }`, the `setFrontPage` course operation); Publish records it with the run;
 * the website build and the live preview turn it, with the course's facts, into orz-site's config — the same function
 * for both, so the preview is what Publish builds.
 *
 * Mechanism only (FD-10): the page kinds, their folders and labels, the details and the licence words come from the
 * course's site type definition; the facts from the course (its settings, its published files) and the owner's own
 * About you. Nothing here judges content. Every text handed to orz-site is made to fit its rules (plain text, no
 * control or format character, bounded) here, so the front page never stops a build.
 *
 * Pure and client-safe: type imports only (the Front page panel runs it in the browser).
 */
import { termArchiveLinked, websiteTermItems, websiteTheme, TERM_ARCHIVE_PAGE, TERM_ARCHIVE_TITLE, type FrontPageOption, type SiteType } from "@alembic/package-contract";

/** orz-site 0.4's templates, as Course options offers them (the concept's words, owner 2026-11-28). */
export const FRONT_TEMPLATES = [
  { id: "classic", label: "Classic", blurb: "One centred column, like a syllabus. Prints as a two-column handout." },
  { id: "cards", label: "Cards", blurb: "This semester as large buttons, each chapter a card." },
  { id: "sidebar", label: "Sidebar", blurb: "The chapters in a side column that stays in view." },
  { id: "compact", label: "Compact", blurb: "A dense table: a whole course fits on one printed page." },
] as const;
export type FrontTemplateId = (typeof FRONT_TEMPLATES)[number]["id"];
export const isFrontTemplate = (t: unknown): t is FrontTemplateId => FRONT_TEMPLATES.some((x) => x.id === t);

/** The blocks orz-site 0.4 draws, in its default order (the announcement off by default). */
export const FRONT_BLOCKS = [
  { id: "header", label: "Title", hint: "The course title with its course number, level and term. Always first." },
  { id: "semester", label: "This semester", hint: "Links to this semester’s pages, when semester pages are on." },
  { id: "chapters", label: "Chapters", hint: "Each chapter’s title opens the first kind of page listed; the others follow as links." },
  { id: "description", label: "Description", hint: "The description from Course details." },
  { id: "about", label: "About", hint: "The opening of the About page, with a link to it. A description, when there is one, is shown instead." },
  { id: "instructor", label: "Instructor", hint: "From your About you: name, title, affiliation and bio." },
  { id: "licence", label: "Licence and how to cite", hint: "The licence, a citation and, for an open licence, a link to adapt the course." },
  { id: "updated", label: "Last updated", hint: "The date of your latest Publish." },
  { id: "announcement", label: "Latest announcement", hint: "The newest entry of this semester’s announcements page.", off: true },
] as const;
export type FrontBlockId = (typeof FRONT_BLOCKS)[number]["id"];

/** The line at the end of every Alembic website (owner 2026-11-28: every website made by Alembic links back to it). */
export const ALEMBIC_URL = "https://alembic.orz.how";
export const ALEMBIC_CREDIT = { text: "Made with Alembic", href: ALEMBIC_URL, logo: "orz" } as const;

export interface FrontBlock { id: string; on?: boolean; kinds?: string[]; [k: string]: unknown }

/** A page kind a chapter can list: one of the type's unit documents the website links (its `unitLinks`), by folder. */
export interface ChapterKind { id: string; label: string; folder: string; path: string }

/**
 * The page kinds the Chapters block can list, from the definition (its `unitLinks`, else every unit document on the
 * website), each with the folder its pages sit in (orz-site's page kind). A document whose folder depends on the
 * unit can't be a kind.
 */
export function chapterKinds(def: SiteType | undefined): ChapterKind[] {
  if (!def) return [];
  const docs = def.documents.filter((d) => d.scope === "unit" && d.website !== false);
  const ids = def.website?.unitLinks ?? docs.map((d) => d.id);
  const out: ChapterKind[] = [];
  for (const id of ids) {
    const d = docs.find((x) => x.id === id);
    if (!d) continue;
    const slash = d.path.lastIndexOf("/");
    const folder = slash > 0 ? d.path.slice(0, slash) : "";
    if (!folder || folder.includes("{unit}") || out.some((k) => k.folder === folder)) continue;
    out.push({ id: d.id, label: d.label, folder, path: d.path });
  }
  return out;
}

/** The default: no template (the simple list, as before), the default blocks, chapters listing the first two kinds. */
export function defaultFrontPage(def: SiteType | undefined): { template: null; blocks: FrontBlock[] } {
  const kinds = chapterKinds(def).slice(0, 2).map((k) => k.id);
  return {
    template: null,
    blocks: FRONT_BLOCKS.map((b) => ({ id: b.id, on: !("off" in b && b.off), ...(b.id === "chapters" && kinds.length ? { kinds } : {}) })),
  };
}

/**
 * The stored choice as the panel shows it: the stored blocks in their order (unknown ids kept where they are), every
 * known block not listed added at the end, switched off (orz-site draws only what is listed); the header first and on;
 * chapter kinds that the type no longer has dropped (none left: the first two).
 */
export function frontPageChoice(def: SiteType | undefined, stored: FrontPageOption | undefined | null): { template: string | null; blocks: FrontBlock[] } {
  const base = defaultFrontPage(def);
  if (!stored) return base;
  const kinds = chapterKinds(def);
  const seen = new Set<string>();
  const blocks: FrontBlock[] = [];
  for (const b of stored.blocks ?? []) {
    if (!b || typeof b.id !== "string" || seen.has(b.id)) continue;
    seen.add(b.id);
    const out: FrontBlock = { ...b, on: b.on !== false };
    if (b.id === "chapters") {
      const k = (b.kinds ?? []).filter((id) => kinds.some((x) => x.id === id));
      out.kinds = k.length ? k : kinds.slice(0, 2).map((x) => x.id);
      if (!out.kinds.length) delete out.kinds;
    }
    blocks.push(out);
  }
  for (const b of base.blocks) if (!seen.has(b.id)) blocks.push({ ...b, on: false });
  const header = blocks.findIndex((b) => b.id === "header");
  const head = { ...blocks[header]!, on: true };
  return { template: stored.template ?? null, blocks: [head, ...blocks.filter((_, k) => k !== header)] };
}

/**
 * Check a front page choice as it arrives from a client (`setFrontPage`): a template orz-site has (or null), at most
 * 50 blocks with distinct ids, `on` a boolean, `kinds` 1–10 distinct document ids. Other properties are dropped here
 * (a stored block's own are kept when it applies). Null when it isn't one.
 */
export function parseFrontPage(raw: unknown): { template: FrontTemplateId | null; blocks: FrontBlock[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { template?: unknown; blocks?: unknown };
  if (r.template !== null && !isFrontTemplate(r.template)) return null;
  if (!Array.isArray(r.blocks) || r.blocks.length > 50) return null;
  const blocks: FrontBlock[] = [];
  const ids = new Set<string>();
  for (const b of r.blocks) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return null;
    const { id, on, kinds } = b as { id?: unknown; on?: unknown; kinds?: unknown };
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || ids.has(id)) return null;
    if (on !== undefined && typeof on !== "boolean") return null;
    ids.add(id);
    const out: FrontBlock = { id, on: on !== false };
    if (kinds !== undefined) {
      if (!Array.isArray(kinds) || kinds.length < 1 || kinds.length > 10 || new Set(kinds).size !== kinds.length) return null;
      if (!kinds.every((k) => typeof k === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(k) && k.length <= 60)) return null;
      out.kinds = kinds as string[];
    }
    blocks.push(out);
  }
  if (!ids.has("header")) return null;
  return { template: r.template as FrontTemplateId | null, blocks };
}

const pluralLabel = (label: string) => {
  const l = label.toLowerCase();
  return /s$/.test(l) ? l : `${l}s`;
};
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** History's line: "Front page: Cards template; Chapters list study guides and slides". */
export function frontPageLine(def: SiteType | undefined, fp: { template: string | null; blocks: readonly FrontBlock[] }): string {
  const t = FRONT_TEMPLATES.find((x) => x.id === fp.template);
  if (!t) return "Front page: the simple list (no template)";
  const kinds = chapterKinds(def);
  const parts = [`${t.label} template`];
  const ch = fp.blocks.find((b) => b.id === "chapters");
  if (!ch || ch.on === false) parts.push("no chapter list");
  else {
    const names = (ch.kinds ?? kinds.slice(0, 2).map((k) => k.id)).map((id) => kinds.find((k) => k.id === id)?.label).filter((x): x is string => !!x).map(pluralLabel);
    if (names.length) parts.push(`Chapters list ${andList(names)}`);
  }
  const hidden = FRONT_BLOCKS.filter((b) => !("off" in b) && b.id !== "chapters" && b.id !== "header" && fp.blocks.find((x) => x.id === b.id)?.on === false).map((b) => b.label.toLowerCase());
  if (hidden.length) parts.push(`hidden: ${andList(hidden)}`);
  if (fp.blocks.find((b) => b.id === "announcement")?.on) parts.push("latest announcement shown");
  return `Front page: ${parts.join("; ")}`;
}

/** Whether the choice differs from what the last Publish recorded (`publish_runs.results.frontPage`; none = null). */
export function frontPageChangedSincePublish(working: FrontPageOption | undefined | null, lastResults: unknown): boolean {
  if (lastResults === undefined) return false;
  const last = lastResults && typeof lastResults === "object" && !Array.isArray(lastResults) ? (lastResults as { frontPage?: unknown }).frontPage ?? null : null;
  return canonical(working ?? null) !== canonical(last);
}

/** JSON with sorted keys (a choice saved in another key order is the same choice). */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/* -------------------------------------------------------------------------- *
 * The course's facts → orz-site's config
 * -------------------------------------------------------------------------- */

/** orz-site's limits (front-config FRONT_LIMITS, UTF-16 code units after collapsing). */
const LIMIT = { line: 200, short: 120, paragraphs: 3000, bio: 1500, announcement: 500, citation: 1000, semester: 24, chapters: 1000, chapterPages: 20 };
const BAD_CHAR = /[\p{Cc}\p{Cs}\u2028\u2029]|(?![\u200c\u200d])\p{Cf}/gu;
const VISIBLE = /[^\p{Z}\p{C}\p{M}]/u;

const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, /[\uD800-\uDBFF]/.test(s.charAt(max - 1)) ? max - 1 : max).trimEnd());

/** One line of plain text as orz-site takes it, or undefined (nothing visible). */
export function plainLine(t: unknown, max: number): string | undefined {
  if (typeof t !== "string") return undefined;
  const s = cut(t.replace(BAD_CHAR, " ").replace(/\s+/g, " ").trim(), max);
  return VISIBLE.test(s) ? s : undefined;
}

/** Paragraphs (a blank line between them) as orz-site takes them: each collapsed, at most 20, `max` in all. */
export function plainParagraphs(t: unknown, max: number): string | undefined {
  if (typeof t !== "string") return undefined;
  const out: string[] = [];
  let used = 0;
  for (const raw of t.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const p = raw.replace(BAD_CHAR, " ").replace(/\s+/g, " ").trim();
    if (!p || !VISIBLE.test(p)) continue;
    if (out.length === 20 || used >= max) break;
    const q = cut(p, max - used);
    if (!q) break;
    out.push(q);
    used += q.length;
  }
  return out.length ? out.join("\n\n") : undefined;
}

/** A site path as a front page href (each segment percent-encoded: orz-site refuses whitespace in an href). */
export const pathHref = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** A text's body: the header (`{{nyml … }}`) off. */
const body = (text: string) => text.replace(/^\uFEFF?\{\{nyml\r?\n[\s\S]*?\r?\n\}\}[ \t]*\r?\n?/, "");

/** Markdown inline markup off: a link's words kept, images, emphasis marks, code ticks, block ids and directives dropped. */
function inlineText(s: string): string {
  return s
    .replace(/\{\{attrs\[[^\]]*\]\}\}/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\{\{[a-z-]+(?:\[[^\]]*\])?\s*([^}]*)\}\}/gi, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/(\*\*|__|\*|_|`|~~|==)/g, "")
    .replace(/\\([\\`*_{}\[\]()#+\-.!|>~=])/g, "$1");
}

/**
 * The About page's opening (owner 2026-11-28): its first paragraph of prose — after the header and the title, not a
 * heading, list, table, quote, fence, directive or HTML — as plain text. Undefined when it has none.
 */
export function aboutOpening(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  let fenced = false;
  for (const block of body(text).replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const b = block.trim();
    if (!b) continue;
    if (fenced) { if (/(^|\n)(```|~~~)/.test(b)) fenced = false; continue; }
    if (/^(```|~~~)/.test(b)) { if (!/\n(```|~~~)\s*$/.test(b)) fenced = true; continue; }
    if (/^(#|[-*+] |\d+[.)] |>|\||<|:::|\{\{|\$\$|---|\*\*\*|!\[)/.test(b)) continue;
    const t = plainParagraphs(inlineText(b), LIMIT.paragraphs);
    if (t) return t;
  }
  return undefined;
}

/** The newest announcement (the add-on's announcements page, newest first): its first heading and the words under it. */
export function latestAnnouncement(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const m = /^##[ \t]+(.+)$/m.exec(body(text));
  if (!m) return undefined;
  const heading = inlineText(m[1]!.replace(/\{\{attrs\[[^\]]*\]\}\}/g, "")).trim();
  const after = body(text).slice(m.index + m[0].length).split(/\n##[ \t]/)[0]!;
  // The form's date line (`*YYYY-MM-DD*`, term-forms.ts) is the entry's date, not its words.
  const first = after.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/).map((p) => p.trim()).find((p) => p && !/^(#|\||<|:::|\{\{)/.test(p) && !/^\*\d{4}-\d{2}-\d{2}\*$/.test(p));
  const words = first ? plainLine(inlineText(first), LIMIT.announcement) : undefined;
  return plainLine(words ? `${heading}: ${words}` : heading, LIMIT.announcement);
}

/** A few fields of a Citation File Format text (title, authors' names, url, date-released). */
export function readCitation(text: string | null | undefined): { title?: string; authors: string[]; url?: string; year?: string } {
  const out: { title?: string; authors: string[]; url?: string; year?: string } = { authors: [] };
  if (!text) return out;
  const val = (v: string) => {
    const s = v.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1").replace(/\\"/g, "\"").trim();
    return s && !/\{\{/.test(s) ? s : undefined;
  };
  let inAuthors = false;
  let person: { name?: string; given?: string; family?: string } | null = null;
  const flush = () => {
    if (person) { const n = person.name ?? [person.given, person.family].filter(Boolean).join(" "); if (n) out.authors.push(n); }
    person = null;
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const top = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (top) {
      flush();
      inAuthors = top[1] === "authors";
      if (top[1] === "title") out.title = val(top[2]!);
      else if (top[1] === "url") out.url = val(top[2]!);
      else if (top[1] === "date-released") out.year = /^\D*(\d{4})/.exec(top[2]!)?.[1];
      continue;
    }
    if (!inAuthors) continue;
    const item = /^\s*-\s+([a-z-]+):\s*(.*)$/.exec(line);
    const field = item ?? /^\s+([a-z-]+):\s*(.*)$/.exec(line);
    if (!field) continue;
    if (item) flush();
    person ??= {};
    const v = val(field[2]!);
    if (field[1] === "name") person.name = v;
    else if (field[1] === "given-names") person.given = v;
    else if (field[1] === "family-names") person.family = v;
  }
  flush();
  return out;
}

/** The owner's About you (profiles: display name, else GitHub name; title, affiliation, bio). */
export interface OwnerProfile { displayName?: string | null; githubName?: string | null; title?: string | null; affiliation?: string | null; bio?: string | null }

/** What the website build (and the preview) knows about the course. */
export interface FrontPageFacts {
  /** The public settings' title, details, units, licence and terms (what Publish put up). */
  manifest: { title?: unknown; details?: unknown; units?: unknown; chapters?: unknown; license?: unknown; terms?: unknown; currentTerm?: unknown; options?: unknown };
  /** The site's input paths (the published files). */
  paths: readonly string[];
  /** A published text (the About page, the citation file, the announcements page), or null. */
  read: (path: string) => string | null;
  owner: OwnerProfile | null;
  packageId: string;
  /** The publish date, YYYY-MM-DD. */
  updated: string | null;
  /** The website's address (for a citation built from the facts). */
  siteUrl: string | null;
}

/** orz-site's front page keys: `index` fields only with a template; the credit always. */
export interface FrontPageSiteConfig {
  index?: { template: FrontTemplateId; blocks: Array<Record<string, unknown>>; data: Record<string, unknown> };
  credit: { text: string; href: string; logo: "orz" };
  /** The website's theme (contract draft 17): the course's theme of `website.theme`, for the front page (`index.theme`). */
  theme?: string;
}

/** The add-on's current term on the website: its title and its items that are on, in their order (course-map-v3 §5). */
function termPages(facts: FrontPageFacts): { title?: string; items: Array<{ title: string; path: string }> } {
  const term = typeof facts.manifest.currentTerm === "string" ? facts.manifest.currentTerm : null;
  if (!term) return { items: [] };
  const terms = Array.isArray(facts.manifest.terms) ? (facts.manifest.terms as Array<{ slug?: unknown; title?: unknown }>) : [];
  const t = terms.find((x) => x.slug === term)?.title;
  return { ...(typeof t === "string" ? { title: t } : {}), items: websiteTermItems(facts.manifest, facts.paths) };
}


/**
 * The front page's config from the person's choice and the course's facts (the website build and the preview).
 * Without a template only the credit (the simple list shows it as its last line).
 */
export function frontPageSiteConfig(def: SiteType | undefined, stored: FrontPageOption | undefined | null, facts: FrontPageFacts): FrontPageSiteConfig {
  const credit = { ...ALEMBIC_CREDIT };
  // The website's theme (draft 17, owner 2026-12-05): the front page wears the theme of the type's website.theme kind.
  const themes = facts.manifest.options && typeof facts.manifest.options === "object" ? (facts.manifest.options as { themes?: Record<string, unknown> }).themes : undefined;
  const theme = websiteTheme(def, themes);
  const choice = frontPageChoice(def, stored);
  if (!isFrontTemplate(choice.template)) return { credit, ...(theme ? { theme } : {}) };
  const kinds = chapterKinds(def);
  const has = new Set(facts.paths);
  const on = (id: string) => choice.blocks.some((b) => b.id === id && b.on !== false);

  // Blocks: orz-site's shape (`kinds` as folders, `labels` from the type); an id it doesn't know passes as { id, on }.
  const blocks = choice.blocks.map((b): Record<string, unknown> => {
    if (b.id === "chapters") {
      const folders = (b.kinds ?? []).map((id) => kinds.find((k) => k.id === id)?.folder).filter((f): f is string => !!f);
      const labels = Object.fromEntries(kinds.map((k) => [k.folder, plainLine(k.label, LIMIT.short) ?? k.folder]));
      return { id: b.id, on: b.on !== false, ...(folders.length ? { kinds: folders } : {}), ...(kinds.length ? { labels } : {}) };
    }
    return { id: b.id, on: b.id === "header" ? true : b.on !== false };
  });

  const data: Record<string, unknown> = {};
  const m = facts.manifest;
  const details = m.details && typeof m.details === "object" && !Array.isArray(m.details) ? (m.details as Record<string, unknown>) : {};
  const detail = (id: string) => (typeof details[id] === "string" ? (details[id] as string) : typeof (m as Record<string, unknown>)[id] === "string" ? ((m as Record<string, unknown>)[id] as string) : undefined);
  const title = plainLine(m.title, LIMIT.line);
  if (title) data.title = title;
  // Details only by the ids orz-site names; the type decides which a course has (FD-10: a type without them gives none).
  for (const id of ["subtitle", "level"] as const) { const v = plainLine(detail(id), LIMIT.short); if (v) data[id] = v; }
  const term = termPages(facts);
  const termName = plainLine(detail("term"), LIMIT.short) ?? plainLine(term.title, LIMIT.short);
  if (termName) data.term = termName;
  const description = plainParagraphs(detail("description"), LIMIT.paragraphs);
  if (description) data.description = description;

  // About: the first site document the type's front page links (its About page), while it is published.
  const aboutDoc = (def?.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? def!.documents.find((d) => d.id === (e as { doc?: string }).doc) : undefined))
    .find((d) => d && d.scope === "site" && d.website !== false);
  if (aboutDoc && has.has(aboutDoc.path)) {
    const opening = on("about") ? aboutOpening(facts.read(aboutDoc.path)) : undefined;
    data.about = { href: pathHref(aboutDoc.path), ...(opening ? { opening } : {}) };
  }

  // The instructor: the owner's About you; no name there, their GitHub name.
  const o = facts.owner;
  const name = plainLine(o?.displayName, LIMIT.line) ?? plainLine(o?.githubName, LIMIT.line);
  if (name) {
    const t = plainLine(o?.title, LIMIT.line);
    const a = plainLine(o?.affiliation, LIMIT.line);
    const bio = plainParagraphs(o?.bio, LIMIT.bio);
    data.instructor = { name, ...(t ? { title: t } : {}), ...(a ? { affiliation: a } : {}), ...(bio ? { bio } : {}) };
  }

  // This semester: the current term's items that are on, in their order (only what is published; the add-on's old home
  // page is retired), and last the link to the earlier terms' archive when there is one (course-map-v3 §5).
  const semester: Array<{ label: string; href: string }> = [];
  for (const it of term.items) semester.push({ label: plainLine(it.title, LIMIT.short) ?? "Page", href: pathHref(it.path) });
  // Only the archive Alembic generates (P-L6): a course file at that place is never linked under its name.
  const archive = termArchiveLinked(facts.manifest, facts.paths) ? [{ label: TERM_ARCHIVE_TITLE, href: pathHref(TERM_ARCHIVE_PAGE) }] : [];
  if (semester.length || archive.length) data.semester = [...semester.slice(0, LIMIT.semester - archive.length), ...archive];
  const announcements = term.items.map((it) => it.path).find((p) => /(^|\/)announcements\.md$/i.test(p));
  if (announcements && on("announcement")) {
    const text = latestAnnouncement(facts.read(announcements));
    if (text) data.announcement = { text, href: pathHref(announcements) };
  }

  // The licence, by the type's words; its file when published. A citation: the course's citation file, else built.
  const license = typeof m.license === "string" ? m.license : undefined;
  const choiceOf = def?.licences?.choices.find((c) => c.id === license);
  if (license) {
    const file = Object.keys(choiceOf?.files ?? {}).find((f) => has.has(f));
    data.licence = { ...(plainLine(license, 64) ? { id: plainLine(license, 64) } : {}), label: plainLine(choiceOf?.label ?? license, LIMIT.short) ?? license, ...(file ? { href: pathHref(file) } : {}) };
  }
  const year = (facts.updated ?? "").slice(0, 4) || undefined;
  const cffPath = def?.licences?.citation?.file;
  const cff = cffPath && has.has(cffPath) ? readCitation(facts.read(cffPath)) : { authors: [] as string[] };
  const who = cff.authors.length ? andList(cff.authors) : name;
  const citeTitle = cff.title ?? title;
  const citeUrl = cff.url && /^https:\/\//.test(cff.url) ? cff.url : facts.siteUrl ?? undefined;
  const citeYear = cff.year ?? year;
  if (citeTitle) {
    const c = plainLine(`${who ? `${who}${citeYear ? ` (${citeYear})` : ""}. ` : ""}${citeTitle}${!who && citeYear ? ` (${citeYear})` : ""}.${citeUrl ? ` ${citeUrl}` : ""}`, LIMIT.citation);
    if (c) data.citation = c;
  }
  // Adapt: the course's page on Alembic (Discover lists a course with an open licence only).
  if (choiceOf?.open && /^[A-Za-z0-9_-]{1,100}$/.test(facts.packageId)) data.adapt = { href: `${ALEMBIC_URL}/p/${facts.packageId}` };
  if (facts.updated && /^\d{4}-\d{2}-\d{2}$/.test(facts.updated)) data.updated = facts.updated;

  // Chapters: the course's units in order with their published pages (the type's kinds, in its order).
  const list = Array.isArray(m.units) ? m.units : Array.isArray(m.chapters) ? m.chapters : [];
  const chapters: Array<{ title: string; pages: string[] }> = [];
  for (const u of list as Array<{ slug?: unknown; title?: unknown }>) {
    if (typeof u?.slug !== "string" || chapters.length >= LIMIT.chapters) continue;
    const pages = kinds.map((k) => k.path.split("{unit}").join(u.slug as string)).filter((p) => has.has(p)).slice(0, LIMIT.chapterPages);
    const t = plainLine(u.title, LIMIT.line) ?? plainLine(u.slug, LIMIT.line);
    if (pages.length && t) chapters.push({ title: t, pages });
  }
  data.chapters = chapters;

  return { index: { template: choice.template, blocks, data }, credit, ...(theme ? { theme } : {}) };
}
