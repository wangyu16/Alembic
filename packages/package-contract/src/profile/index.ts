/**
 * The composition root for content profiles (FD-10). A course's profile is its own type's (`profileFor(manifest)`,
 * extension-seams-v3 §6): code that has a course in hand asks for that one. `activeProfile` is the default type's, for
 * the places that have no course (path rules of the contract, a page that describes the default type); the list of
 * such places is pinned (`course-type-scan.test.ts`), so a new use needs a reason.
 */
import { DEFAULT_SITE_TYPE, profileFromDefinition, siteType, siteTypeOf } from "../site-type";
import type { ContentProfile } from "./types";

export type { ContentProfile, MediaKind, PathClass, UnitPart } from "./types";

const profiles = new Map<string, ContentProfile>();
function profileOfKey(key: string, t = siteType(key)): ContentProfile {
  let p = profiles.get(key);
  if (!p) { p = profileFromDefinition(t.definition, t.files); profiles.set(key, p); }
  return p;
}

/**
 * The course's profile: its own type's (`type` in alembic.json; none: the default), with the add-ons' places. A type
 * Alembic doesn't carry throws `UnknownCourseType` (never the default's profile in its place).
 */
export function profileFor(m: { type?: unknown } | null | undefined): ContentProfile {
  const t = siteTypeOf(m);
  return profileOfKey(t.key, t);
}

/** The default type's profile: only for places with no course (see the module note). */
export const activeProfile: ContentProfile = profileOfKey(DEFAULT_SITE_TYPE);

/** The part of a unit a path is, if any (exact inverse of `part.path`). */
export function unitPartForPath(path: string, profile: ContentProfile = activeProfile): { part: string; slug: string } | null {
  for (const p of profile.unitParts) {
    const probe = p.path("\u0000");
    const [pre, post] = probe.split("\u0000") as [string, string];
    if (path.startsWith(pre) && path.endsWith(post)) {
      const slug = path.slice(pre.length, path.length - post.length);
      if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return { part: p.id, slug };
    }
  }
  return null;
}
