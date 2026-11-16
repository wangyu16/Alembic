import "server-only";
/**
 * The course's assets for the Assets view (workspace UI v3 §6; contract draft 12): every file of a kind Alembic
 * serves under the course type's asset places, with its description (`.about.json`) and the pages that use it
 * (worked out from the pages' links, never stored). Files are read once per version (blob id), at most 8 at a time.
 */
import { isAboutPath, readAbout, SITE_TYPES, siteTypeKeyOf, type About, type SiteType } from "@alembic/package-contract";
import { relativeLinks } from "@alembic/package-ops";
import { courseRepo, freshHead, textVersion } from "./course-v3";
import { assetContentType } from "./course-assets";
import { kindOfPath } from "./orz-editor/kit";
import { courseDefinition } from "./course-type";

export interface AssetItem {
  path: string; sha: string; private: boolean;
  /** The asset's folder under its place (the page key, e.g. a unit's slug). */
  group: string;
  about: About | null; // null: a description that can't be read (shown as missing, never overwritten unasked)
  aboutRest: Record<string, unknown>;
  aboutVersion: string | null;
  usedBy: string[];
  /** The words a page already gives it (an image's alt text), to start its description from. */
  alt: string | null;
}

const textByBlob = new Map<string, string>();
const linksByBlob = new Map<string, { links: string[]; alts: Array<[string, string]> }>();
/** Images' alt texts in a page, by the course path they point at. */
function altsOf(pagePath: string, text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const dir = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/") + 1) : "";
  for (const m of text.matchAll(/!\[([^\]\n]{3,300})\]\(\s*<?([^)\s>]+)/g)) {
    const target = m[2]!;
    if (/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(target)) continue;
    try {
      const path = decodeURIComponent(new URL(target, `https://course.invalid/${dir}`).pathname.slice(1));
      out.push([path, m[1]!.trim()]);
    } catch { /* not a path */ }
  }
  return out;
}
const remember = <T,>(m: Map<string, T>, k: string, v: T) => { if (m.size >= 20_000) m.delete(m.keys().next().value!); m.set(k, v); };

/** Where assets live, from the course's own type (`def`): the folders before `{doc}`. */
export function assetRoots(def: SiteType): string[] {
  const a = def.assets;
  return a ? [a.public, a.private].map((p) => p.split("{doc}")[0]!).filter(Boolean) : [];
}

/** A course's asset places, from its projected settings' type (none recorded: the default type; unknown: none). */
export async function courseAssetRoots(packageId: string): Promise<string[]> {
  const def = await courseDefinition(packageId);
  return def ? assetRoots(def) : [];
}

export async function assetsIndex(packageId: string): Promise<{ head: string; items: AssetItem[] } | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.name };
  const head = await freshHead(packageId, c);
  const tree = await c.client.listTreeEntries(coords, head);
  const blobs = tree.entries.filter((e) => e.type === "blob");
  // The course's own type's asset places (one this Alembic doesn't carry: none).
  let settings: unknown = null;
  try { settings = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null"); } catch { settings = null; }
  const def = SITE_TYPES.get(siteTypeKeyOf(settings as { type?: unknown } | null))?.definition;
  const roots = def ? assetRoots(def) : [];
  const under = (p: string) => roots.find((r) => p.startsWith(r)) ?? null;
  const shaOf = new Map(blobs.map((e) => [e.path, e.sha]));
  const read = async (sha: string) => {
    let t = textByBlob.get(sha);
    if (t === undefined) { t = Buffer.from(await c.client.getBlob(coords, sha)).toString("utf8"); remember(textByBlob, sha, t); }
    return t;
  };
  const pool = async <T,>(xs: T[], f: (x: T) => Promise<void>) => {
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(8, xs.length) }, async () => { for (let i = k++; i < xs.length; i = k++) await f(xs[i]!); }));
  };
  // The pages that show each asset: their links, read once per page version.
  const usedBy = new Map<string, string[]>();
  const altOf = new Map<string, string>();
  const pages = blobs.filter((e) => kindOfPath(e.path) && !e.path.startsWith("."));
  await pool(pages, async (e) => {
    let got = linksByBlob.get(e.sha);
    if (!got) { const t = await read(e.sha); got = { links: relativeLinks(e.path, t), alts: altsOf(e.path, t) }; remember(linksByBlob, e.sha, got); }
    for (const l of got.links) if (under(l)) usedBy.set(l, [...new Set([...(usedBy.get(l) ?? []), e.path])]);
    for (const [p, a] of got.alts) if (under(p) && !altOf.has(p)) altOf.set(p, a);
  });
  const files = blobs.filter((e) => under(e.path) && !isAboutPath(e.path) && assetContentType(e.path));
  const items: AssetItem[] = new Array(files.length);
  await pool(files.map((f, i) => [f, i] as const), async ([f, i]) => {
    const root = under(f.path)!;
    const aboutSha = shaOf.get(`${f.path}.about.json`);
    const text = aboutSha ? await read(aboutSha) : null;
    const parsed = readAbout(text);
    items[i] = {
      path: f.path, sha: f.sha, private: f.path.startsWith("private/"),
      // A folder under the place (e.g. a unit's slug) groups its assets; files right in the place belong to the course.
      group: f.path.slice(root.length).includes("/") ? f.path.slice(root.length).split("/")[0]! : "",
      about: parsed ? parsed.about : null, aboutRest: parsed?.rest ?? {}, aboutVersion: text === null ? null : textVersion(text),
      usedBy: (usedBy.get(f.path) ?? []).sort(),
      alt: altOf.get(f.path) ?? null,
    };
  });
  return { head, items: items.sort((a, b) => a.path.localeCompare(b.path)) };
}
