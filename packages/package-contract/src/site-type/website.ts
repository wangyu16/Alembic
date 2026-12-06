/**
 * Which files Publish may put on the website (family SITE-TYPE-CONTRACT draft 13): every public file, except the
 * documents whose type says `website: false` (the course keeps them, not secret; they just aren't published). Pure.
 */
import { DEFAULT_SITE_TYPE, siteType } from "./index";
import type { SiteType } from "./schema";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The patterns of the definition's documents kept off the website. */
function offPatterns(def: SiteType): RegExp[] {
  return def.documents.filter((d) => d.website === false)
    .map((d) => new RegExp(`^${esc(d.path).replace(esc("{unit}"), "[a-z0-9][a-z0-9-]*")}$`));
}
const cache = new WeakMap<SiteType, RegExp[]>();

export function isOnWebsite(path: string, def: SiteType = siteType(DEFAULT_SITE_TYPE).definition): boolean {
  let pats = cache.get(def);
  if (!pats) { pats = offPatterns(def); cache.set(def, pats); }
  return !pats.some((r) => r.test(path));
}
