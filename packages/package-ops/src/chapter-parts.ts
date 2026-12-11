/**
 * Adding chapters and starting their parts (no agent needed). Pure. The parts
 * and their starter texts are the content profile's (FD-10: Coursewerk's,
 * FD-09); this module only applies them.
 */
import { editHeader, readHeader, withoutHeader } from "orz-markdown/carrier";
import { activeProfile, assertPathAllowedInWorkingRepo, isReservedChapterSlug, profileFor, WorkingManifestV3Schema, type ContentProfile, type WorkingManifestV3 } from "@alembic/package-contract";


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
  const reserved = profileFor(m).reservedUnitSlugs;
  const added: Array<{ slug: string; title: string }> = [];
  for (const [k, raw] of titles.entries()) {
    const title = raw.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) continue;
    if (added.length >= MAX_NEW_CHAPTERS) throw new RangeError(`at most ${MAX_NEW_CHAPTERS} chapters at a time`);
    const fixed = opts.slugs?.[k];
    if (fixed !== undefined) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fixed) || fixed.length > 60 || isReservedChapterSlug(fixed, reserved)) throw new RangeError("that chapter's place can't be used");
      if (taken.has(fixed)) continue;
      taken.add(fixed);
      added.push({ slug: fixed, title });
      continue;
    }
    const stem = chapterSlug(title).slice(0, 55).replace(/-+$/, "") || "chapter";
    let slug = isReservedChapterSlug(stem, reserved) ? `${stem}-chapter` : stem;
    for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`;
    taken.add(slug);
    added.push({ slug, title });
  }
  const manifest = WorkingManifestV3Schema.parse({ ...m, units: [...m.units, ...added] });
  return { manifest, added };
}

/** A part of a chapter, by the content profile's part id (FD-10). */
export type ChapterPart = string;

/** A course's chapter parts, in order, from its profile (`profileFor(manifest)`). */
export function chapterParts(profile: ContentProfile): ReadonlyArray<{ part: ChapterPart; label: string }> {
  return profile.unitParts.map((p) => ({ part: p.id, label: p.label }));
}
/** The default type's chapter parts (for places with no course; a course's are `chapterParts(profileFor(m))`). */
export const CHAPTER_PARTS: ReadonlyArray<{ part: ChapterPart; label: string }> = chapterParts(activeProfile);

function partOf(part: ChapterPart, profile: ContentProfile) {
  const p = profile.unitParts.find((x) => x.id === part);
  if (!p) throw new RangeError(`no chapter part "${part}"`);
  return p;
}

export function chapterPartPath(part: ChapterPart, slug: string, profile: ContentProfile = activeProfile): string {
  const path = partOf(part, profile).path(slug);
  assertPathAllowedInWorkingRepo(path);
  return path;
}

/**
 * A new part's starting text. `themes`: the course's default theme per kind of page (`options.themes`, owner
 * 2026-11-26): a new page of a kind with one starts with it, set in its header by the orz kit's header writer.
 */
export function chapterPartText(part: ChapterPart, chapterTitle: string, uid: string, profile: ContentProfile = activeProfile, themes?: Readonly<Record<string, string>>): string {
  const text = partOf(part, profile).starter(chapterTitle, uid);
  const theme = themes && Object.prototype.hasOwnProperty.call(themes, part) ? themes[part] : undefined;
  return theme ? withTheme(text, theme) : text;
}

/**
 * Is `text` still exactly the part's starting text (filled with `title` and `uid`), with or without a course theme in
 * its header (`options.themes` or an applied theme put one there)? Exact, as before themes; only the theme line may differ.
 */
export function isStartingText(text: string, part: ChapterPart, title: string, uid: string, profile: ContentProfile = activeProfile): boolean {
  const plain = chapterPartText(part, title, uid, profile);
  if (plain === text) return true;
  let theme: string | undefined;
  try { theme = readHeader(text)?.fields["theme"]; } catch { theme = undefined; }
  return !!theme && withTheme(plain, theme) === text;
}

/**
 * `text` with `theme` in its header, by the orz text format's header rules (FC-18 §9, `orz-markdown/carrier`): only
 * the header's `theme` line changes (or is added); every other byte, the body included, stays as it was. A text whose
 * header can't take it is returned unchanged.
 */
export function withTheme(text: string, theme: string): string {
  try {
    const next = editHeader(text, { theme });
    return withoutHeader(next).body === withoutHeader(text).body ? next : text;
  } catch {
    return text;
  }
}
