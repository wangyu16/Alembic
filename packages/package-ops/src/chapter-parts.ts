/**
 * Adding chapters and starting their parts (no agent needed). Pure. The parts
 * and their starter texts are the content profile's (FD-10: Coursewerk's,
 * FD-09); this module only applies them.
 */
import { activeProfile, assertPathAllowedInWorkingRepo, isReservedChapterSlug, WorkingManifestV3Schema, type WorkingManifestV3 } from "@alembic/package-contract";


export function chapterSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "chapter-1";
}


/** At most this many chapters are added in one go. */
export const MAX_NEW_CHAPTERS = 30;

/**
 * Add chapters (one title each, in order) to the end of the course, as drafts. Slugs come from the titles and
 * never collide with an existing or reserved one. Blank lines are skipped; titles are kept on one line.
 */
export function addChapters(m: WorkingManifestV3, titles: string[],
  /**
   * Each title's place, given (an original's chapter taken into a copy, audit round 6 C/D): a place already used is
   * skipped (the chapter is there: adding it again does nothing), never moved to "-2"; a reserved or malformed place
   * is refused.
   */
  opts: { slugs?: readonly string[] } = {}): { manifest: WorkingManifestV3; added: Array<{ slug: string; title: string }> } {
  if (opts.slugs && opts.slugs.length !== titles.length) throw new RangeError("one place per chapter title");
  const taken = new Set(m.units.map((c) => c.slug));
  const added: Array<{ slug: string; title: string }> = [];
  for (const [k, raw] of titles.entries()) {
    const title = raw.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) continue;
    if (added.length >= MAX_NEW_CHAPTERS) throw new RangeError(`at most ${MAX_NEW_CHAPTERS} chapters at a time`);
    const fixed = opts.slugs?.[k];
    if (fixed !== undefined) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fixed) || fixed.length > 60 || isReservedChapterSlug(fixed)) throw new RangeError("that chapter's place can't be used");
      if (taken.has(fixed)) continue;
      taken.add(fixed);
      added.push({ slug: fixed, title });
      continue;
    }
    const stem = chapterSlug(title).slice(0, 55).replace(/-+$/, "") || "chapter";
    let slug = isReservedChapterSlug(stem) ? `${stem}-chapter` : stem;
    for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`;
    taken.add(slug);
    added.push({ slug, title });
  }
  const manifest = WorkingManifestV3Schema.parse({ ...m, units: [...m.units, ...added] });
  return { manifest, added };
}

/** A part of a chapter, by the content profile's part id (FD-10). */
export type ChapterPart = string;

/** The chapter's parts, in order, from the active content profile. */
export const CHAPTER_PARTS: ReadonlyArray<{ part: ChapterPart; label: string }> = activeProfile.unitParts.map((p) => ({ part: p.id, label: p.label }));

function partOf(part: ChapterPart) {
  const p = activeProfile.unitParts.find((x) => x.id === part);
  if (!p) throw new RangeError(`no chapter part "${part}"`);
  return p;
}

export function chapterPartPath(part: ChapterPart, slug: string): string {
  const path = partOf(part).path(slug);
  assertPathAllowedInWorkingRepo(path);
  return path;
}

export function chapterPartText(part: ChapterPart, chapterTitle: string, uid: string): string {
  return partOf(part).starter(chapterTitle, uid);
}
