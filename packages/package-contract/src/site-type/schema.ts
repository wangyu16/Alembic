/**
 * The site type definition, schema 1 (family docs/SITE-TYPE-CONTRACT.md §5):
 * what a type package (Coursewerk first) declares about one kind of website.
 * Alembic owns this schema; the type package owns the data. Pure.
 *
 * `SiteTypeSchema` checks the shape; `siteTypeProblems` adds the cross-field
 * rules of §5 "Validation". A definition must pass both before Alembic
 * applies it.
 */
import { z } from "zod";
import { AGENT_TOOL_IDS } from "../agent-tools";

export const SITE_TYPE_SCHEMA = "alembic.site-type/1";

const Id = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "an id is lowercase letters, digits and single hyphens").max(60);
const Label = z.string().min(1).max(80);
/** A path or path pattern inside a site: relative, no `..`, no leading or trailing slash unless a folder pattern. */
const SitePath = z.string().min(1).max(200).regex(/^(?!\/)(?!.*\/\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\u0000-\u001f]+$/, "a relative path");
/** A file inside the type package (starters, licence texts, templates). */
const PackageFile = SitePath;

export const Who = z.enum(["editor", "lead", "fixed"]);
export const Edits = z.enum(["sections", "blocks", "whole", "keep-both"]);
export const Format = z.enum(["md", "slides", "paged"]);

const DocumentDef = z.object({
  id: Id,
  scope: z.enum(["unit", "site"]),
  label: Label,
  path: SitePath,
  format: Format,
  required: z.boolean().optional(),
  starter: PackageFile.optional(),
  group: Id,
  edits: Edits.optional(),
  who: Who.optional(),
  // false: the course keeps it (not secret) but Publish never puts it on the website (contract draft 13).
  website: z.boolean().optional(),
  // "plain": a working document shown plain, never themed; no theme is offered for its kind (contract draft 16, owner
  // 2026-12-04). "front": no theme of its own; it takes the website's theme (`website.theme`), as the front page does
  // (draft 17, owner 2026-12-05). Absent or "themed": as before. Display only.
  look: z.enum(["themed", "plain", "front"]).optional(),
  /**
   * A block of this document Alembic writes (contract draft 21, course-map-v3 §4.2): the region between
   * `<!-- generated: chapters -->` and `<!-- /generated -->` in the section under `heading` (a level-2 heading's exact
   * text) holds one `line` per unit, in order (`{n}` its 1-based place, `{slug}`, `{title}`). Alembic rewrites only
   * that region, when the units change. One site md document at most.
   */
  generated: z.object({
    heading: z.string().min(1).max(120),
    line: z.string().min(1).max(200),
  }).strict().optional(),
}).strict();

/**
 * A detail derived from a document (contract draft 21, course-map-v3 §4.1): at each Publish, the text of the section
 * under `heading` (a level-2 heading's exact text) in the PUBLISHED version of the site document `doc`, as plain text,
 * cut at the detail's `max`. Used once the course chose it (`detailSources`); until then the typed value stays.
 */
const DetailFrom = z.object({ doc: Id, heading: z.string().min(1).max(120) }).strict();

const UnitFolderDef = z.object({
  path: SitePath,
  group: Id,
  edits: Edits.optional(),
}).strict();

const FrontEntry = z.discriminatedUnion("show", [
  z.object({ show: z.literal("title") }).strict(),
  z.object({ show: z.literal("detail"), id: Id }).strict(),
  z.object({ show: z.literal("units") }).strict(),
  z.object({ show: z.literal("link"), doc: Id }).strict(),
  z.object({ show: z.literal("doc"), doc: Id }).strict(),
  z.object({ show: z.literal("term") }).strict(),
]);

/**
 * Reserved for task regulations (contract draft 15, owner 2026-11-16): the name only. Alembic never ignores a
 * regulation it can't apply, so a definition that declares any rule is refused when loaded (`siteTypeProblems`).
 */
const Rules = z.array(z.record(z.string(), z.unknown())).max(50);

/**
 * A named task the type package's assistant release can do (contract draft 14): the person sees the title and the
 * summary; the job receives the instruction. `offer`: the one task offered when a course was last worked on by an
 * older release (an upgrade). Alembic never writes such instructions itself.
 */
const TaskDef = z.object({
  id: Id,
  title: Label,
  summary: z.string().min(1).max(200),
  instruction: z.string().min(1).max(4000),
  /**
   * Retired (owner 2026-12-01: credit is metered and regulated only by Alembic, one ceiling per job). A definition
   * written before may still name a size: accepted whatever it says, and ignored. Alembic never reads it.
   */
  size: z.unknown().optional(),
  /** Who may start it: any editor (the default) or the owner and deputy. */
  who: z.enum(["editor", "lead"]).optional(),
  offer: z.boolean().optional(),
  /**
   * Where the task may be started (owner 2026-12-01; content-neutral): `course` (the whole course) and/or `chapter`
   * (one of the course's units, picked by the person). Absent: the whole course only, as before. Forward-compatible:
   * a scope this Alembic doesn't know yet (a lowercase id) is accepted and not offered (`taskScopes`).
   */
  scopes: z.array(Id).min(1).max(10).optional(),
  /** Reserved (contract draft 15): the assistant commands the job is granted, by ids Alembic knows. No behaviour yet. */
  tools: z.array(z.enum(AGENT_TOOL_IDS)).max(20).optional(),
  /** Reserved for task regulations (contract draft 15): a definition declaring any is refused until their shape is defined. */
  rules: Rules.optional(),
}).strict();

export const SiteTypeSchema = z.object({
  schema: z.literal(SITE_TYPE_SCHEMA),
  type: Id,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "a semantic version"),
  names: z.object({ site: Label, unit: Label.optional(), units: Label.optional() }).strict(),
  units: z.object({ first: z.string().min(1).max(200) }).strict().optional(),
  documents: z.array(DocumentDef).min(1).max(100),
  unitFolders: z.array(UnitFolderDef).max(50).optional(),
  groups: z.array(z.object({ id: Id, label: Label }).strict()).min(1).max(20),
  relations: z.array(z.object({ from: Id, to: Id, kind: z.enum(["plans", "pairs"]) }).strict()).max(100).optional(),
  rootFiles: z.array(z.object({ name: z.string().regex(/^[^/]+$/), who: Who }).strict()).max(50).optional(),
  folders: z.array(z.object({ path: SitePath, who: Who }).strict()).max(50).optional(),
  // Where a page's assets live (contract draft 12). `figures` is its name before draft 12: read as `assets`.
  assets: z.object({ public: SitePath, private: SitePath }).strict().optional(),
  figures: z.object({ public: SitePath, private: SitePath }).strict().optional(),
  private: z.array(z.object({ path: SitePath, who: Who }).strict()).max(50).optional(),
  records: z.object({ private: SitePath, public: SitePath }).strict().optional(),
  details: z.array(z.object({ id: Id, label: Label, type: z.enum(["line", "text", "url"]), max: z.number().int().min(1).max(10_000), from: DetailFrom.optional() }).strict()).max(20).optional(),
  licences: z.object({
    choices: z.array(z.object({
      id: z.string().regex(/^[A-Za-z0-9.-]+$/).max(40),
      label: Label.max(120),
      open: z.boolean(),
      files: z.record(z.string().regex(/^[^/]+$/), PackageFile),
    }).strict()).min(1).max(30),
    default: z.string(),
    citation: z.object({ file: z.string().regex(/^[^/]+$/), template: PackageFile }).strict().optional(),
  }).strict().optional(),
  template: PackageFile.optional(),
  website: z.object({
    front: z.array(FrontEntry).max(30).optional(),
    unitLinks: z.array(Id).max(30).optional(),
    // The kind of page whose course theme (Course options) is the website's: the front page and every `look: "front"`
    // document take it (draft 17, owner 2026-12-05). A themed md document type's id.
    theme: Id.optional(),
  }).strict().optional(),
  tasks: z.array(TaskDef).max(20).optional(),
  /**
   * Sources the teacher registers (contract draft 18, owner 2026-12-05): where the type keeps its register of which
   * private files are sources. A JSON file under the type's own `records.private` (the type's record, never Alembic's:
   * Alembic only reads it, to mark what it names, and never writes it).
   */
  sources: z.object({ registry: SitePath }).strict().optional(),
  rules: Rules.optional(),
}).strict();

export type SiteType = z.infer<typeof SiteTypeSchema>;
export type DocumentDefinition = z.infer<typeof DocumentDef>;
export type TaskDefinition = z.infer<typeof TaskDef>;
export type DetailDefinition = NonNullable<SiteType["details"]>[number];

/**
 * Alembic's own paths (§4): in every site, never placed by a definition. `pages/`: the course's own pages (owner
 * 2026-12-06, `course-pages.ts`), a public place Alembic owns in every course.
 */
export const ALEMBIC_PATHS = ["alembic.json", ".alembic/", ".github/", ".gitignore", "private/sources/", "private/files/", "pages/"] as const;
/** Reserved at the root for the website's front page (§5 website.front). */
const RESERVED_ROOT = ["index.md", "index.html"];

const placeholders = (p: string) => [...p.matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]!);
const under = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
const touchesAlembic = (path: string) => ALEMBIC_PATHS.some((a) => (a.endsWith("/") ? under(path, a.slice(0, -1)) || path.startsWith(a) : path === a));

/** The cross-field rules (§5 "Validation"); empty when the definition can be applied. */
export function siteTypeProblems(def: SiteType): string[] {
  const out: string[] = [];
  const hasUnits = def.names.unit !== undefined;
  const docIds = new Set<string>();
  for (const d of def.documents) {
    if (docIds.has(d.id)) out.push(`document id "${d.id}" is used twice`);
    docIds.add(d.id);
  }
  const groupIds = new Set(def.groups.map((g) => g.id));
  if (groupIds.size !== def.groups.length) out.push("a group id is used twice");
  // The website's theme kind (draft 17): a themed md document type.
  const themeKind = def.website?.theme;
  if (themeKind !== undefined) {
    const d = def.documents.find((x) => x.id === themeKind);
    if (!d) out.push(`website.theme names "${themeKind}", which is not a document type`);
    else if (d.format !== "md" || (d.look ?? "themed") !== "themed") out.push(`website.theme names "${themeKind}": it must be a themed md document type`);
  }
  if (def.documents.some((d) => d.look === "front") && themeKind === undefined) out.push(`a document type says look "front": website.theme must say which kind's theme the website takes`);

  // Units: only with a unit name.
  if (!hasUnits) {
    if (def.documents.some((d) => d.scope === "unit")) out.push("unit documents need names.unit");
    if (def.units) out.push("units needs names.unit");
    if (def.unitFolders?.length) out.push("unitFolders need names.unit");
    if (def.website?.unitLinks?.length) out.push("unitLinks need names.unit");
    if (def.website?.front?.some((e) => e.show === "units")) out.push('front entry "units" needs names.unit');
  }

  // Patterns: {unit} only in unit documents and unit folders (exactly once), {doc} only in assets; {term} only in add-ons.
  for (const d of def.documents) {
    const ph = placeholders(d.path);
    if (d.scope === "unit" && (ph.length !== 1 || ph[0] !== "unit")) out.push(`unit document "${d.id}": its path needs {unit} once`);
    if (d.scope === "site" && ph.length) out.push(`site document "${d.id}": its path may not use placeholders`);
    const ending = d.format === "slides" ? ".slides.md" : d.format === "paged" ? ".paged.md" : ".md";
    if (!d.path.endsWith(ending)) out.push(`document "${d.id}": a ${d.format} path ends with ${ending}`);
    if (d.format === "md" && /\.(slides|paged)\.md$/.test(d.path)) out.push(`document "${d.id}": an md path can't end with .slides.md or .paged.md`);
    if (!groupIds.has(d.group)) out.push(`document "${d.id}": unknown group "${d.group}"`);
    if (d.scope === "site" && !d.path.includes("/") && RESERVED_ROOT.includes(d.path)) out.push(`document "${d.id}": ${d.path} is reserved for the front page`);
  }
  for (const f of def.unitFolders ?? []) {
    const ph = placeholders(f.path);
    if (ph.length !== 1 || ph[0] !== "unit" || !f.path.endsWith("{unit}/")) out.push(`unit folder ${f.path}: it ends with {unit}/`);
    if (!groupIds.has(f.group)) out.push(`unit folder ${f.path}: unknown group "${f.group}"`);
  }
  if (def.figures && def.assets) out.push("assets and figures: name one (figures is assets' old name)");
  if (def.assets) for (const [k, p] of Object.entries(def.assets)) {
    const ph = placeholders(p);
    if (ph.length !== 1 || ph[0] !== "doc" || !p.endsWith("{doc}")) out.push(`assets.${k}: it ends with {doc}`);
  }
  if (def.assets && !def.assets.private.startsWith("private/")) out.push("assets.private must be under private/");
  if (def.assets && def.assets.public.startsWith("private/")) out.push("assets.public can't be under private/");
  const others = [...(def.folders ?? []).map((f) => f.path), ...(def.private ?? []).map((p) => p.path), ...(def.rootFiles ?? []).map((r) => r.name)];
  if (def.records) others.push(def.records.private, def.records.public);
  if (def.sources) others.push(def.sources.registry);
  for (const p of others) if (placeholders(p).length) out.push(`${p}: only documents, unit folders and assets use placeholders`);

  // Privacy by place.
  for (const p of def.private ?? []) if (!under(p.path, "private")) out.push(`private entry ${p.path} must be under private/`);
  for (const f of def.folders ?? []) if (under(f.path, "private")) out.push(`folder ${f.path} is under private/: declare it in private`);
  if (def.records) {
    if (!under(def.records.private, "private")) out.push("records.private must be under private/");
    if (under(def.records.public, "private")) out.push("records.public can't be under private/");
  }
  // The sources register (draft 18): a JSON file in the type's own private records, which only its tools write.
  if (def.sources) {
    const reg = def.sources.registry;
    if (!def.records) out.push("sources.registry needs records: the register is one of the type's records");
    else if (reg === def.records.private || !under(reg, def.records.private)) out.push(`sources.registry must be a file under records.private (${def.records.private}/)`);
    if (!reg.endsWith(".json") || reg.endsWith("/")) out.push("sources.registry: the register is a .json file");
  }

  // Alembic's paths and the front page are off limits.
  const allPaths = [...def.documents.map((d) => d.path), ...(def.unitFolders ?? []).map((f) => f.path), ...others];
  for (const p of allPaths) if (touchesAlembic(p)) out.push(`${p} falls under Alembic's own paths`);
  for (const r of def.rootFiles ?? []) if (RESERVED_ROOT.includes(r.name)) out.push(`root file ${r.name} is reserved for the front page`);

  // References name something declared.
  for (const r of def.relations ?? []) for (const id of [r.from, r.to]) if (!docIds.has(id)) out.push(`relation names unknown document "${id}"`);
  for (const d of def.documents) if (d.website === false && ((def.website?.unitLinks ?? []).includes(d.id) || (def.website?.front ?? []).some((e) => (e as { doc?: string }).doc === d.id))) out.push(`document "${d.id}" is kept off the website, so the website can't link it`);
  for (const id of def.website?.unitLinks ?? []) {
    const d = def.documents.find((x) => x.id === id);
    if (!d || d.scope !== "unit") out.push(`unitLinks names "${id}", not a unit document`);
  }
  const detailIds = new Set((def.details ?? []).map((d) => d.id));
  // Derived details (draft 21): from a public site md document's level-2 heading; never from anything under private/ (V2).
  for (const d of def.details ?? []) {
    if (!d.from) continue;
    const src = def.documents.find((x) => x.id === d.from!.doc);
    if (!src || src.scope !== "site") out.push(`detail "${d.id}" comes from "${d.from.doc}", not a site document`);
    else if (src.format !== "md") out.push(`detail "${d.id}" comes from "${d.from.doc}": only an md document can give a detail`);
    else if (under(src.path, "private")) out.push(`detail "${d.id}" comes from "${d.from.doc}", which is under private/: a private page never gives a public detail`);
    if (!plainHeading(d.from.heading)) out.push(`detail "${d.id}": from.heading is a heading's text on one line, without # or markers`);
    if (d.type === "url") out.push(`detail "${d.id}": a web address can't come from a document`);
  }
  // Generated blocks (draft 21): one site md document, a heading's text, a line with {slug} once (lines are kept by it).
  const gen = def.documents.filter((x) => x.generated);
  if (gen.length > 1) out.push("only one document may have a generated block");
  for (const x of gen) {
    const g = x.generated!;
    if (x.scope !== "site" || x.format !== "md") out.push(`document "${x.id}": only a site md document can have a generated block`);
    if (!hasUnits) out.push(`document "${x.id}": a generated block lists units, so it needs names.unit`);
    if (!plainHeading(g.heading)) out.push(`document "${x.id}": generated.heading is a heading's text on one line, without # or markers`);
    const ph = placeholders(g.line);
    if (ph.filter((p) => p === "slug").length !== 1) out.push(`document "${x.id}": generated.line names {slug} exactly once`);
    if (ph.some((p) => !["n", "slug", "title"].includes(p))) out.push(`document "${x.id}": generated.line may only use {n}, {slug} and {title}`);
    if (/[\r\n]|<!--|-->|\{\{/.test(g.line) || /^\s*(#|<|```|~~~)/.test(g.line)) out.push(`document "${x.id}": generated.line is one plain line (no heading, fence, marker or comment)`);
  }
  for (const e of def.website?.front ?? []) {
    if (e.show === "detail" && !detailIds.has(e.id)) out.push(`front names unknown detail "${e.id}"`);
    if ((e.show === "link" || e.show === "doc") && def.documents.find((d) => d.id === e.doc)?.scope !== "site") out.push(`front names "${e.doc}", not a site document`);
    if (e.show === "term") out.push('front entry "term" needs an add-on that declares terms');
  }

  // Tasks: distinct ids; at most one offered, and only to the owner and deputy.
  const taskIds = (def.tasks ?? []).map((t) => t.id);
  if (new Set(taskIds).size !== taskIds.length) out.push("a task id is used twice");
  const offered = (def.tasks ?? []).filter((t) => t.offer);
  if (offered.length > 1) out.push("only one task can be offered");
  for (const t of offered) if (t.who !== "lead") out.push(`task "${t.id}" is offered, so only the owner and deputy start it: say who "lead"`);
  // Reserved names (draft 15): no regulation is applied yet, so none may be declared.
  if (def.rules?.length) out.push("rules are reserved: this Alembic can't apply task regulations yet");
  for (const t of def.tasks ?? []) if (t.rules?.length) out.push(`task "${t.id}": rules are reserved: this Alembic can't apply task regulations yet`);

  // Licences: files are root files nothing else places, named LICENSE or with an accepted text ending.
  if (def.licences) {
    const ids = def.licences.choices.map((c) => c.id);
    if (new Set(ids).size !== ids.length) out.push("a licence id is used twice");
    if (!ids.includes(def.licences.default)) out.push(`licences.default "${def.licences.default}" is not a choice`);
    const placed = new Set([...def.documents.map((d) => d.path), ...(def.rootFiles ?? []).map((r) => r.name)]);
    const names = new Set<string>();
    for (const c of def.licences.choices) for (const name of Object.keys(c.files)) names.add(name);
    if (def.licences.citation) names.add(def.licences.citation.file);
    for (const n of names) {
      if (placed.has(n)) out.push(`licence file ${n} is also placed by something else`);
      if (n !== "LICENSE" && !/\.(md|txt|cff)$/.test(n)) out.push(`licence file ${n}: name it LICENSE or give it an accepted text ending`);
      if (touchesAlembic(n) || RESERVED_ROOT.includes(n)) out.push(`licence file ${n} is reserved`);
    }
  }
  return out;
}

/** A heading's text as a definition names it: one line, no leading #, no HTML comment or block marker. */
function plainHeading(h: string): boolean {
  return h.trim() === h && !/[\r\n]|<!--|-->|\{\{/.test(h) && !h.startsWith("#");
}

/** The definition, checked: the shape and the cross-field rules. */
export function parseSiteType(raw: unknown): { ok: true; def: SiteType } | { ok: false; problems: string[] } {
  const r = SiteTypeSchema.safeParse(raw);
  if (!r.success) return { ok: false, problems: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  if (r.data.figures && r.data.assets) return { ok: false, problems: ["assets and figures: name one (figures is assets' old name)"] };
  // A definition written before draft 12 says `figures`: it is read as `assets`.
  const { figures, ...rest } = r.data;
  const def = figures ? { ...rest, assets: figures } : r.data;
  const problems = siteTypeProblems(def);
  return problems.length ? { ok: false, problems } : { ok: true, def };
}
