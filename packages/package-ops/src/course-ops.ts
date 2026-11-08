/**
 * Course operations (package-contract-v3 §13): the only way the course
 * settings (`alembic.json`) change. A queued `courseop` row stores the
 * operation and its arguments; the committer applies it here to the manifest
 * and file list **at the head**, so operations made at the same moment land
 * in order instead of overwriting each other. Pure.
 *
 * Validity is the content profile's (FD-09, FD-10): the manifest schema, the
 * licence list and the tree-aware unit rule.
 */
import { activeProfile, COURSE_WEBSITE, DEFAULT_SITE_TYPE, SITE_TYPES, HOME_PAGE, homePageStarter, termFolder, termSlug, isPage, normalizePath, setStatuses, statusOf, takesStatus, WorkingManifestV3Schema, type StatusChange, type WorkingManifestV3 } from "@alembic/package-contract";
import { addChapters, chapterPartPath, chapterPartText, CHAPTER_PARTS } from "./chapter-parts";

export type CourseOp =
  /** `slugs`: each chapter's place, fixed (an original's chapter, audit round 6 C): already there, nothing is added. */
  | { op: "addChapters"; titles: string[]; startParts: boolean; slugs?: string[] }
  | { op: "renameChapter"; slug: string; title: string }
  | { op: "moveChapter"; slug: string; toIndex: number }
  | { op: "removeChapter"; slug: string }
  /** The title and the course's details, by the site type's detail ids (`details`; an empty text removes one). */
  | { op: "setCourseDetails"; title?: string; details?: Record<string, string> }
  | { op: "setLicense"; license: string }
  | { op: "restoreChapter"; slug: string; fromCommit: string }
  /** Files' status (family SITE-TYPE-CONTRACT §7), many at once: mark pages draft or completed; take files off the website or bring them back. */
  | { op: "setStatus"; paths: string[]; status: StatusChange; onlyIfGone?: boolean }
  /** A course option (owner/deputy): `editReturnsToDraft` — a saved edit to a completed page makes it a draft again. */
  | { op: "setOption"; option: "editReturnsToDraft"; value: boolean }
  /** The course-website add-on (course-website-addon): on/off, terms, the current term. */
  | { op: "setAddon"; addon: "course-website"; on: boolean }
  | { op: "addTerm"; title: string; copyFrom?: string; makeCurrent?: boolean }
  | { op: "setCurrentTerm"; slug: string };

/** The most files one status change may name (a whole course at once). */
export const MAX_STATUS_PATHS = 1000;

/** What restoreChapter brings back: the chapter's entry and its part files as they were at `fromCommit` (read by the committer). */
export interface ChapterSnapshot {
  chapter: { slug: string; title: string };
  files: Array<{ path: string; content: string }>;
}

/** The course's site type (its `type`, else the default one), loaded with its files. */
function loadedType(m: { type?: string }) {
  return SITE_TYPES.get(m.type ?? DEFAULT_SITE_TYPE) ?? SITE_TYPES.get(DEFAULT_SITE_TYPE)!;
}
const siteDefinition = () => SITE_TYPES.get(DEFAULT_SITE_TYPE)!.definition;

export const COURSE_OPS = ["addChapters", "renameChapter", "moveChapter", "removeChapter", "setCourseDetails", "setLicense", "restoreChapter"] as const;

/** A file a course operation writes: text (null deletes it), or an existing blob reused (a copied figure). */
export type CourseOpWrite = { path: string; content: string | null } | { path: string; blobSha: string; mode?: "100644" | "100755" };

export type CourseOpResult =
  | { ok: true; manifest: WorkingManifestV3; writes: CourseOpWrite[]; summary: string }
  | { ok: false; reason: string };

const oneLine = (t: unknown, max: number) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Check an operation's shape (it arrives as JSON from a client). */
export function parseCourseOp(raw: unknown): CourseOp | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const slugOk = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 60;
  switch (r.op) {
    case "addChapters":
      if (r.slugs !== undefined && !(Array.isArray(r.slugs) && Array.isArray(r.titles) && r.slugs.length === r.titles.length && r.slugs.every(slugOk))) return null;
      return Array.isArray(r.titles) && r.titles.length <= 200 && r.titles.every((t) => typeof t === "string" && t.length <= 1000) && typeof r.startParts === "boolean"
        ? { op: "addChapters", titles: r.titles as string[], startParts: r.startParts, ...(r.slugs ? { slugs: r.slugs as string[] } : {}) } : null;
    case "renameChapter":
      return slugOk(r.slug) && oneLine(r.title, 200) ? { op: "renameChapter", slug: r.slug, title: oneLine(r.title, 200) } : null;
    case "moveChapter":
      return slugOk(r.slug) && Number.isInteger(r.toIndex) && (r.toIndex as number) >= 0 ? { op: "moveChapter", slug: r.slug, toIndex: r.toIndex as number } : null;
    case "removeChapter":
      return slugOk(r.slug) ? { op: "removeChapter", slug: r.slug } : null;
    case "setCourseDetails": {
      // The details the site type declares (`details`: id, type, max); anything else is refused.
      const out: { op: "setCourseDetails"; title?: string; details?: Record<string, string> } = { op: "setCourseDetails" };
      if (r.title !== undefined) {
        if (typeof r.title !== "string" || !oneLine(r.title, 200)) return null;
        out.title = oneLine(r.title, 200);
      }
      if (r.details !== undefined && (!r.details || typeof r.details !== "object" || Array.isArray(r.details))) return null;
      const defs = siteDefinition().details ?? [];
      // In `details`, or (as older proposals sent them) at the top level under a detail id.
      const given: Record<string, unknown> = { ...Object.fromEntries(defs.filter((d) => r[d.id] !== undefined).map((d) => [d.id, r[d.id]])), ...((r.details ?? {}) as Record<string, unknown>) };
      for (const [id, v] of Object.entries(given as Record<string, unknown>)) {
        const d = defs.find((x) => x.id === id);
        if (!d || typeof v !== "string") return null;
        const text = d.type === "text" ? v.trim().slice(0, d.max) : oneLine(v, d.max);
        if (d.type === "url" && text && !/^https:\/\/[^\s]+$/.test(text)) return null;
        (out.details ??= {})[id] = text;
      }
      return out.title !== undefined || out.details ? out : null;
    }
    case "setLicense":
      return typeof r.license === "string" && activeProfile.licences.allowed.includes(r.license) ? { op: "setLicense", license: r.license } : null;
    case "setStatus": {
      if (!Array.isArray(r.paths) || r.paths.length === 0 || r.paths.length > MAX_STATUS_PATHS) return null;
      if (r.status !== "draft" && r.status !== "completed" && r.status !== "withdrawn" && r.status !== "public") return null;
      const paths: string[] = [];
      for (const p of r.paths) {
        if (typeof p !== "string") return null;
        try { paths.push(normalizePath(p)); } catch { return null; }
      }
      return { op: "setStatus", paths: [...new Set(paths)], status: r.status, ...(r.onlyIfGone === true ? { onlyIfGone: true } : {}) };
    }
    case "setAddon":
      return r.addon === COURSE_WEBSITE && typeof r.on === "boolean" ? { op: "setAddon", addon: COURSE_WEBSITE, on: r.on } : null;
    case "addTerm": {
      const title = oneLine(r.title, 100);
      if (!title) return null;
      if (r.copyFrom !== undefined && !slugOk(r.copyFrom)) return null;
      return { op: "addTerm", title, ...(r.copyFrom ? { copyFrom: r.copyFrom as string } : {}), ...(r.makeCurrent === true ? { makeCurrent: true } : {}) };
    }
    case "setCurrentTerm":
      return slugOk(r.slug) ? { op: "setCurrentTerm", slug: r.slug } : null;
    case "setOption":
      return r.option === "editReturnsToDraft" && typeof r.value === "boolean" ? { op: "setOption", option: r.option, value: r.value } : null;
    case "restoreChapter":
      return slugOk(r.slug) && typeof r.fromCommit === "string" && /^[0-9a-f]{40}$/.test(r.fromCommit) ? { op: "restoreChapter", slug: r.slug, fromCommit: r.fromCommit } : null;
    default:
      return null;
  }
}

/** Plain words for history and the queue's summary. */
function describe(op: CourseOp, m: WorkingManifestV3): string {
  const title = (slug: string) => m.units.find((c) => c.slug === slug)?.title ?? slug;
  switch (op.op) {
    case "addChapters": return op.titles.filter((t) => t.trim()).length === 1 ? `Added chapter “${oneLine(op.titles.find((t) => t.trim()), 120)}”` : "Added chapters";
    case "renameChapter": return `Renamed chapter “${title(op.slug)}” to “${op.title}”`;
    case "moveChapter": return `Moved chapter “${title(op.slug)}”`;
    case "removeChapter": return `Removed chapter “${title(op.slug)}”`;
    case "setCourseDetails": return "Changed the course details";
    case "setLicense": return `Changed the licence to ${op.license}`;
    case "restoreChapter": return `Restored chapter “${op.slug}”`;
    case "setAddon": return op.on ? "Turned on the course website (home page, this semester, exams)" : "Turned off the course website";
    case "addTerm": return `Added the term “${op.title}”${op.copyFrom ? " from the last term's pages" : ""}`;
    case "setCurrentTerm": return `Made “${m.terms?.find((t) => t.slug === op.slug)?.title ?? op.slug}” the current term`;
    case "setOption": return op.value ? "An edit now returns a completed page to draft" : "An edit no longer changes a page's status";
    case "setStatus": {
      const what = op.paths.length === 1 ? (op.paths[0]!.split("/").pop() ?? op.paths[0]!) : `${op.paths.length} files`;
      return op.status === "completed" ? `Marked ${what} completed` : op.status === "draft" ? `Marked ${what} draft` : op.status === "withdrawn" ? `Took ${what} off the website` : `Brought ${what} back to the website`;
    }
  }
}

/**
 * Apply `op` to the manifest text and the file list at the head. `newUid`
 * mints document ids for started parts. Refuses (nothing written) when the
 * operation no longer applies or the result isn't valid under the profile.
 */
export function applyCourseOp(manifestText: string | null, paths: ReadonlySet<string>, op: CourseOp, newUid: () => string, ctx: { snapshot?: ChapterSnapshot; citation?: string | null; termFiles?: Array<{ path: string; content: string } | { path: string; blobSha: string }> } = {}): CourseOpResult {
  let m: WorkingManifestV3;
  try {
    m = WorkingManifestV3Schema.parse(JSON.parse(manifestText ?? "null"));
  } catch {
    return { ok: false, reason: "the course settings can't be read" };
  }
  const summary = describe(op, m);
  const has = (slug: string) => m.units.some((c) => c.slug === slug);
  const writes: CourseOpWrite[] = [];
  let next: WorkingManifestV3;
  switch (op.op) {
    case "addChapters": {
      let r: ReturnType<typeof addChapters>;
      try {
        r = addChapters(m, op.titles, op.slugs ? { slugs: op.slugs } : {});
      } catch (e) {
        return { ok: false, reason: e instanceof RangeError ? e.message : "the chapters can't be added" };
      }
      if (!r.added.length) return { ok: false, reason: op.slugs ? "that chapter is already in the course" : "no chapter title given" };
      next = r.manifest;
      for (const ch of r.added) {
        for (const { part } of CHAPTER_PARTS) {
          const path = chapterPartPath(part, ch.slug);
          // Without startParts each chapter starts with the parts the profile requires (its study guide).
          if ((op.startParts || activeProfile.requiredParts.includes(part)) && !paths.has(path)) writes.push({ path, content: chapterPartText(part, ch.title, newUid()) });
        }
      }
      break;
    }
    case "renameChapter":
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      next = { ...m, units: m.units.map((c) => (c.slug === op.slug ? { ...c, title: op.title } : c)) };
      break;
    case "moveChapter": {
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      const rest = m.units.filter((c) => c.slug !== op.slug);
      const ch = m.units.find((c) => c.slug === op.slug)!;
      const at = Math.min(op.toIndex, rest.length);
      next = { ...m, units: [...rest.slice(0, at), ch, ...rest.slice(at)] };
      break;
    }
    case "removeChapter":
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      next = { ...m, units: m.units.filter((c) => c.slug !== op.slug) };
      // Its parts go with it, at their current versions (§13.4); history keeps them for restoreChapter.
      for (const { part } of CHAPTER_PARTS) {
        const path = chapterPartPath(part, op.slug);
        if (paths.has(path)) writes.push({ path, content: null });
      }
      break;
    case "setCourseDetails": {
      const details = { ...(m.details ?? {}) };
      for (const [id, v] of Object.entries(op.details ?? {})) if (v) details[id] = v; else delete details[id];
      next = { ...m, ...(op.title !== undefined ? { title: op.title } : {}), details };
      if (!Object.keys(details).length) delete (next as { details?: unknown }).details;
      break;
    }
    case "setLicense": {
      // The licence's files follow in the same commit (contract v3 §13.1, K1.18), as the site type hands them
      // (`licences.choices[].files`); the old licence's files the new one doesn't have go. An existing citation file
      // (`licences.citation.file`, Citation File Format) keeps everything but its `license:` line (it holds author
      // data this module doesn't have); the line is there only for an open licence.
      const t = loadedType(m);
      const choices = t.definition.licences?.choices ?? [];
      const to = choices.find((c) => c.id === op.license);
      if (!to) return { ok: false, reason: "this course type doesn't offer that licence" };
      next = { ...m, license: op.license };
      const from = choices.find((c) => c.id === m.license);
      for (const [name, file] of Object.entries(to.files)) writes.push({ path: name, content: t.files[file] ?? "" });
      for (const name of Object.keys(from?.files ?? {})) if (!(name in to.files) && paths.has(name)) writes.push({ path: name, content: null });
      const cff = t.definition.licences?.citation?.file;
      if (cff && ctx.citation != null) {
        const lines = ctx.citation.split("\n").filter((l) => !/^license:/.test(l));
        if (to.open) lines.splice(Math.max(1, lines.findIndex((l) => /^title:/.test(l)) + 1), 0, `license: ${op.license}`);
        writes.push({ path: cff, content: lines.join("\n") });
      }
      break;
    }
    case "setAddon": {
      const addons = (m.addons ?? []).filter((a) => a !== op.addon);
      next = { ...m, addons: op.on ? [...addons, op.addon] : addons };
      if (!next.addons!.length) delete (next as { addons?: unknown }).addons;
      if (op.on) {
        // A home page (a draft) and a first term, if the course has none yet.
        if (!paths.has(HOME_PAGE)) writes.push({ path: HOME_PAGE, content: homePageStarter(m.title, newUid()) });
        if (!m.terms?.length) {
          const now = new Date();
          const title = `${now.getMonth() < 5 ? "Spring" : now.getMonth() < 7 ? "Summer" : "Fall"} ${now.getFullYear()}`;
          next = { ...next, terms: [{ slug: termSlug(title), title }], currentTerm: termSlug(title) };
        }
      }
      break;
    }
    case "addTerm": {
      const slug = termSlug(op.title);
      if (m.terms?.some((t) => t.slug === slug)) return { ok: false, reason: `there is already a term called “${op.title}”` };
      next = { ...m, terms: [...(m.terms ?? []), { slug, title: op.title }], ...(op.makeCurrent || !m.currentTerm ? { currentTerm: slug } : {}) };
      // The last term's files, copied (never over a file that is there; round 1 audit M3): pages as drafts with a
      // new document id, figures and data files reused as they are, and anything taken off the website stays off.
      const copiedStatus: Record<string, "withdrawn"> = {};
      for (const f of ctx.termFiles ?? []) {
        if (!op.copyFrom || !f.path.startsWith(termFolder(op.copyFrom))) continue;
        const path = `${termFolder(slug)}${f.path.slice(termFolder(op.copyFrom).length)}`;
        if (paths.has(path)) continue;
        if ("blobSha" in f) writes.push({ path, blobSha: f.blobSha });
        else writes.push({ path, content: f.content.replace(/^\uFEFF?\{\{nyml\r?\n[\s\S]*?\r?\n\}\}/, (header) => header.replace(/^uid:[ \t]*[^\s\r]+/m, `uid: ${newUid()}`)) });
        if (m.status?.[f.path] === "withdrawn") copiedStatus[path] = "withdrawn";
      }
      if (Object.keys(copiedStatus).length) next = { ...next, status: { ...(next.status ?? {}), ...copiedStatus } };
      break;
    }
    case "setCurrentTerm": {
      if (!m.terms?.some((t) => t.slug === op.slug)) return { ok: false, reason: "that term isn't in the course" };
      next = { ...m, currentTerm: op.slug };
      break;
    }
    case "setOption": {
      next = { ...m, options: { ...(m.options ?? {}), [op.option]: op.value } };
      break;
    }
    case "setStatus": {
      // Clearing a status (draft, bring back) may name a file that is gone (Door C drops the status of a file deleted on
      // GitHub). Otherwise a page deleted since the person looked is skipped, not a reason to refuse the rest.
      const clearing = op.status === "draft" || op.status === "public";
      // Door C's drop of statuses for files deleted on GitHub applies only to files still gone when it runs (round 2 L3).
      const named = op.onlyIfGone ? op.paths.filter((p) => !paths.has(p)) : op.paths;
      if (op.onlyIfGone && !named.length) return { ok: false, reason: "those files are back; their statuses stay" };
      const present = clearing ? named.filter((p) => paths.has(p) || m.status?.[p] !== undefined) : named.filter((p) => paths.has(p));
      if (!present.length) return { ok: false, reason: op.paths.length === 1 ? `${op.paths[0]!.split("/").pop()} is no longer in the course` : "those pages are no longer in the course" };
      for (const p of present.filter((x) => paths.has(x))) {
        if (!takesStatus(p)) return { ok: false, reason: `${p.split("/").pop()} is instructor-only and never published` };
        if ((op.status === "draft" || op.status === "completed") && !isPage(p)) return { ok: false, reason: `${p.split("/").pop()} isn't a page; take it off the website instead` };
      }
      const status = setStatuses(m.status, present, op.status);
      next = { ...m, status };
      if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
      break;
    }
    case "restoreChapter": {
      const snap = ctx.snapshot;
      if (!snap || snap.chapter.slug !== op.slug) return { ok: false, reason: "that chapter can't be found where it was removed" };
      // Its slug may have been reused by a newer chapter meanwhile: then it comes back under a free one (§13.4).
      let slug = op.slug;
      let title = snap.chapter.title;
      if (has(slug)) {
        for (let n = 1; has(slug); n++) slug = n === 1 ? `${op.slug}-restored` : `${op.slug}-restored-${n}`;
        title = `${title} (restored)`;
      }
      next = { ...m, units: [...m.units, { slug, title }] };
      for (const f of snap.files) {
        const hit = activeProfile.unitParts.find((p) => p.path(op.slug) === f.path);
        if (!hit) continue;
        const path = hit.path(slug);
        if (!paths.has(path)) writes.push({ path, content: f.content });
      }
      // A part it never had but the profile now requires is started, as for a new chapter.
      for (const p of activeProfile.unitParts) {
        const path = p.path(slug);
        if (activeProfile.requiredParts.includes(p.id) && !paths.has(path) && !writes.some((w) => w.path === path)) writes.push({ path, content: p.starter(title, newUid()) });
      }
      break;
    }
  }
  // Validity (the profile's): the schema, the licence list, and every listed chapter has its required parts.
  const parsed = WorkingManifestV3Schema.safeParse(next);
  if (!parsed.success) return { ok: false, reason: "the result isn't a valid course" };
  if (!activeProfile.licences.allowed.includes(parsed.data.license)) return { ok: false, reason: "the course's licence isn't allowed" };
  const after = new Set(paths);
  for (const w of writes) (("content" in w && w.content === null) ? after.delete(w.path) : after.add(w.path));
  // Only problems this operation would introduce: a course that already breaks a rule can still be changed (and mended).
  // Problems are compared under the new titles, so renaming a chapter that already lacks a part isn't a new problem.
  const hadSlug = new Set(m.units.map((c) => c.slug));
  const before = new Set(activeProfile.unitProblems(parsed.data.units.filter((c) => hadSlug.has(c.slug)), paths));
  const introduced = activeProfile.unitProblems(parsed.data.units, after).filter((p) => !before.has(p));
  if (introduced.length) return { ok: false, reason: introduced[0]! };
  writes.unshift({ path: "alembic.json", content: `${JSON.stringify(parsed.data, null, 2)}\n` });
  return { ok: true, manifest: parsed.data, writes, summary };
}
