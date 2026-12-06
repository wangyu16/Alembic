/**
 * Which files the website LISTS (family SITE-TYPE-CONTRACT draft 19, course-map-v3 §1): every public file, except the
 * documents whose type says `website: false` (planning pages). Those are public, not listed: Publish puts them in the
 * public copy when completed, reachable by their address, but no navigation, front page or contents page lists them.
 * (Until draft 19, `website: false` meant "not published"; what is private is decided only by place, `private/`.) Pure.
 */
import { DEFAULT_SITE_TYPE, siteType } from "./index";
import type { SiteType } from "./schema";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The patterns of the definition's documents the website doesn't list. */
function offPatterns(def: SiteType): RegExp[] {
  return def.documents.filter((d) => d.website === false)
    .map((d) => new RegExp(`^${esc(d.path).replace(esc("{unit}"), "[a-z0-9][a-z0-9-]*")}$`));
}
const cache = new WeakMap<SiteType, RegExp[]>();

/**
 * Is this file listed on the website (navigation, front page, contents)? False only for the type's `website: false`
 * documents (public, not listed). Never decides whether a file is published: that is place and status (Publish).
 */
export function isOnWebsite(path: string, def: SiteType = siteType(DEFAULT_SITE_TYPE).definition): boolean {
  let pats = cache.get(def);
  if (!pats) { pats = offPatterns(def); cache.set(def, pats); }
  return !pats.some((r) => r.test(path));
}

/** The same rule by its draft-19 name: listed on the website (false: public, not listed). */
export const isListed = isOnWebsite;
