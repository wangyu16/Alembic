/**
 * How concurrent edits to a file are combined, read from the site type definition (SITE-TYPE-CONTRACT §5 `edits`):
 * `sections` (combined section by section), `blocks` (combined block by block as orz-markdown splits the document:
 * slides per slide, other Markdown per `##` section; added 2026-11-14, A5), `whole` (one block: a concurrent change
 * keeps both versions) or `keep-both` (never combined). The most specific declaration wins: a document the path is,
 * else the unit folder it sits in (`unitFolders[].edits`, the longest folder when more than one holds it), else
 * `whole`. This replaces the core's own list of course folders (the bridge, contract §14; content logic out of the
 * core, FD-10).
 */
import type { SiteType } from "./schema";

export type Edits = "sections" | "blocks" | "whole" | "keep-both";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function editsFor(def: SiteType, path: string): Edits {
  for (const d of def.documents) {
    const edits = (d.edits ?? "whole") as Edits;
    if (d.scope === "site") { if (d.path === path) return edits; continue; }
    const [pre, post] = d.path.split("{unit}") as [string, string];
    if (path.startsWith(pre) && path.endsWith(post) && SLUG.test(path.slice(pre.length, path.length - post.length))) return edits;
  }
  // A file inside a unit's folder (`<pre>{unit}/…`): the folder's own `edits`, the most specific folder first.
  let best: { len: number; edits: Edits } | null = null;
  for (const f of def.unitFolders ?? []) {
    const pre = f.path.split("{unit}")[0]!;
    if (!path.startsWith(pre)) continue;
    const rest = path.slice(pre.length);
    const cut = rest.indexOf("/");
    if (cut <= 0 || cut === rest.length - 1 || !SLUG.test(rest.slice(0, cut))) continue;
    if (!best || pre.length > best.len) best = { len: pre.length, edits: (f.edits ?? "whole") as Edits };
  }
  return best ? best.edits : "whole";
}
