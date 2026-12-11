import "server-only";
/**
 * Moving a page into or out of Private, read on the server (course-map-v3 V6, step 2b): the course at its newest
 * version, the page's plan (where it goes, which pictures only it uses, its rewritten text), and where a private page
 * came from. The confirmation page and the action both build the plan here, so the action never trusts what the form
 * says it showed: the pictures moved are those that still only this page uses when the move is sent.
 */
import { addonOn, canWritePath, COURSE_WEBSITE, profileFor, privatePagesFolder, SITE_TYPES, siteTypeKeyOf, siteTypeOf, type Role, type SiteType } from "@alembic/package-contract";
import { mapLimit, relativeLinks } from "@alembic/package-ops";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { directDb } from "@/lib/db";
import { linkersInto } from "@/lib/semester-view";
import { filesTo, intoPrivateRefusal, linkedFiles, linkFollowers, onlyUsedHere, outOfPrivatePlaces, outOfPrivateRefusal, privatePlaceFor, retargetLinks, rewriteLinksForMove, type OutPlace } from "@/lib/page-move";

export type MoveDirection = "in" | "out";

export interface MovePlan {
  packageId: string;
  direction: MoveDirection;
  path: string;
  /** The page's blob at the version read (the move is made from it: `baseBlob`). */
  blob: string;
  /** Why it can't move (plain words), or null. */
  refusal: string | null;
  /** Into Private: its one new place. Out of Private: the places offered (the first is the default). */
  to: string | null;
  places: OutPlace[];
  /** Files only this page uses (offered to move with it), each with its new place for `to`; files others use too. */
  only: Array<{ path: string; to: string }>;
  shared: string[];
  /** The page's text at the version read. */
  text: string;
  /** Every file at that version (path → blob). */
  tree: Map<string, string>;
  def: SiteType | undefined;
  manifest: Record<string, unknown>;
  /** The version read (the other pages' links are rewritten from it). */
  head: string;
  /**
   * The other pages that link to it (owner 2026-12-06): those whose links follow it in the same saved change; public
   * pages that link to a page going into Private (never rewritten: named, their links stop working on the website); and
   * pages this person can't change (named, not rewritten).
   */
  followers: { rewrite: string[]; publicLinkers: string[]; notYours: string[] };
}

const linksByBlob = new Map<string, string[] | null>();

/** Every other page's links (path detection only), each version read once; a page that can't be read: null. */
export async function othersLinks(read: (sha: string) => Promise<string>, tree: ReadonlyMap<string, string>, except: string): Promise<Map<string, Set<string> | null>> {
  const out = new Map<string, Set<string> | null>();
  const pages = [...tree.keys()].filter((p) => /\.md$/i.test(p) && p !== except);
  await mapLimit(pages, 8, async (p) => {
    const sha = tree.get(p)!;
    const key = `${p}:${sha}`;
    let links = linksByBlob.get(key);
    if (links === undefined) {
      try { links = relativeLinks(p, await read(sha)); } catch { links = null; }
      if (links !== null) {
        if (linksByBlob.size >= 20_000) linksByBlob.delete(linksByBlob.keys().next().value!);
        linksByBlob.set(key, links);
      }
    }
    out.set(p, links === null ? null : new Set(links));
  });
  return out;
}

/** Where a private page was before it was moved into Private through Alembic (the course's record of its moves). */
export async function originOf(packageId: string, path: string): Promise<string | null> {
  const sql = directDb();
  if (!sql) return null;
  try {
    const { rows } = await sql.query<{ from: string | null }>(
      `select coalesce(r.x ->> 'movedFrom', (select p.y ->> 'movedFrom' from jsonb_array_elements(case when jsonb_typeof(w.payload -> 'files') = 'array' then w.payload -> 'files' else '[]'::jsonb end) p(y) where p.y ->> 'path' = $2 limit 1)) as from
         from public.write_queue w
         cross join lateral jsonb_array_elements(case when jsonb_typeof(w.result -> 'files') = 'array' then w.result -> 'files' else '[]'::jsonb end) r(x)
        where w.package_id = $1 and w.kind = 'sync' and w.status = 'done' and r.x ->> 'path' = $2
        order by w.finished_at desc limit 1`, [packageId, path]);
    const from = rows[0]?.from;
    return typeof from === "string" && from && !from.startsWith("private/") ? from : null;
  } catch {
    return null;
  }
}

/**
 * The plan for moving `path` (`direction`), for this person. `pick`: out of Private, the chosen place's id (none: the
 * first offered). null: the course can't be read now, or the page isn't there.
 */
export async function movePlan(packageId: string, path: string, direction: MoveDirection, role: Role, pick?: string): Promise<MovePlan | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.name };
  const head = await freshHead(packageId, c);
  const entries = (await c.client.listTreeEntries(coords, head)).entries.filter((e) => e.type === "blob");
  const tree = new Map(entries.map((e) => [e.path, e.sha]));
  const blob = tree.get(path);
  if (!blob) return null;
  const text = Buffer.from(await c.client.getBlob(coords, blob)).toString("utf8");
  let manifest: Record<string, unknown> = {};
  try { manifest = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "{}") as Record<string, unknown>; } catch { manifest = {}; }
  const def = SITE_TYPES.has(siteTypeKeyOf(manifest)) ? siteTypeOf(manifest).definition : undefined;
  const lead = role === "owner" || role === "deputy";
  const taken = new Set(tree.keys());
  const noFollowers = { rewrite: [] as string[], publicLinkers: [] as string[], notYours: [] as string[] };
  const base = { packageId, direction, path, blob, text, tree, def, manifest, head, followers: noFollowers, places: [] as OutPlace[], only: [] as Array<{ path: string; to: string }>, shared: [] as string[] };
  const refusal = direction === "in"
    ? (!def ? "This course's type isn't one this Alembic has, so its pages can't be moved here." : intoPrivateRefusal(def, path) ?? (canWritePath(role, path) ? null : "You can't change this page."))
    : outOfPrivateRefusal(path, lead) ?? (def ? null : "This course's type isn't one this Alembic has, so its pages can't be moved here.");
  if (refusal) return { ...base, refusal, to: null };

  let to: string | null;
  let places: OutPlace[] = [];
  if (direction === "in") {
    to = privatePlaceFor(privatePagesFolder(def!), path, taken);
  } else {
    const on = addonOn(manifest as { addons?: never }, COURSE_WEBSITE);
    const terms = Array.isArray(manifest.terms) ? (manifest.terms as Array<{ slug: string; title: string; items?: Array<{ id?: unknown }> }>) : [];
    const cur = on ? terms.find((t) => t.slug === manifest.currentTerm) ?? null : null;
    // Its stored items' ids too (O-M1): an item whose page isn't there yet keeps its id.
    const term = cur ? { slug: cur.slug, title: cur.title, items: (cur.items ?? []).map((x) => x?.id).filter((x): x is string => typeof x === "string") } : null;
    places = outOfPrivatePlaces({ path, taken, origin: await originOf(packageId, path), term, mayWrite: (p) => canWritePath(role, p) });
    to = (places.find((p) => p.id === pick) ?? places[0])?.path ?? null;
    if (!to) return { ...base, refusal: "There is no public place for it right now: Alembic doesn't know where it came from, slides and printable pages can't become course pages, and semester pages are off. Turn on semester pages (Settings → Website) to move it to This semester.", to: null, places };
  }

  // Its pictures: those it links to on the side it leaves (public figures going in; private figures going out), that
  // no other page links to. Their new places: the course type's figures place for the page's new place.
  const pub = (def!.assets?.public ?? "").split("{doc}")[0] || null;
  const priv = (def!.assets?.private ?? "").split("{doc}")[0] || null;
  const leaving = direction === "in" ? pub : priv;
  const candidates = leaving ? linkedFiles(path, text, new Set(tree.keys()), (p) => p.startsWith(leaving) && !p.startsWith("private/files/")) : [];
  let only: Array<{ path: string; to: string }> = [];
  let shared: string[] = [];
  // Every other page's links (each version read once): which pictures only this page uses, and which pages link to it.
  const others = await othersLinks(async (sha) => Buffer.from(await c.client.getBlob(coords, sha)).toString("utf8"), tree, path);
  const followers = linkFollowers({ movedFrom: path, to, links: others, mayWrite: (p) => canWritePath(role, p) });
  if (candidates.length) {
    const split = onlyUsedHere(candidates, others);
    let folder: string | null = null;
    try { folder = profileFor(manifest).figureFolder(to); } catch { folder = null; }
    const dest = folder ? filesTo(folder, split.only, taken) : new Map<string, string>();
    only = split.only.filter((p) => dest.has(p)).map((p) => ({ path: p, to: dest.get(p)! }));
    shared = [...split.shared, ...split.only.filter((p) => !dest.has(p))];
  }
  return { ...base, refusal: null, to, places, only, shared, followers };
}

/**
 * The other pages whose links follow the move (`plan.followers.rewrite`), each with its text rewritten for the moved
 * files (the page and the pictures moving with it) and the text it was rewritten from (the version rule's base). A page
 * that can't be read now, or whose text doesn't change, is left out.
 */
export async function followerTexts(plan: MovePlan, to: string, withFiles: ReadonlyArray<{ path: string; to: string }>): Promise<Array<{ path: string; base: string; text: string }>> {
  if (!plan.followers.rewrite.length) return [];
  const c = await courseRepo(plan.packageId);
  if (!c) return [];
  const coords = { owner: c.owner, repo: c.name };
  const moved = new Map([[plan.path, to], ...withFiles.map((f) => [f.path, f.to] as [string, string])]);
  const out = await mapLimit(plan.followers.rewrite, 8, async (p) => {
    const sha = plan.tree.get(p);
    if (!sha) return null;
    let base: string;
    try { base = Buffer.from(await c.client.getBlob(coords, sha)).toString("utf8"); } catch { return null; }
    const text = retargetLinks(base, p, moved);
    return text === base ? null : { path: p, base, text };
  });
  return out.filter((x): x is { path: string; base: string; text: string } => x !== null);
}

/** The page's text for its new place, with the chosen pictures' links pointing at theirs. */
export function movedText(plan: MovePlan, to: string, withFiles: ReadonlyArray<{ path: string; to: string }>): string {
  return rewriteLinksForMove(plan.text, plan.path, to, new Map(withFiles.map((f) => [f.path, f.to])));
}

/**
 * The pages that link into a term's folders (closed-loop round 1, O-M3), at the course's newest version: for a whole
 * term's move into or out of Private, so their links follow it in the same commit (the committer reads them again at
 * its head and rewrites only links to the moved files). `folders`: with their trailing slash. Pages in the folders
 * themselves move with the term. null: the course can't be read now.
 */
export async function termFollowers(packageId: string, folders: readonly string[] | ((manifest: Record<string, unknown>) => readonly string[])): Promise<string[] | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.name };
  const head = await freshHead(packageId, c);
  if (typeof folders === "function") {
    let manifest: Record<string, unknown> = {};
    try { manifest = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "{}") as Record<string, unknown>; } catch { manifest = {}; }
    folders = folders(manifest);
    if (!folders.length) return [];
  }
  const entries = (await c.client.listTreeEntries(coords, head)).entries.filter((e) => e.type === "blob");
  const tree = new Map(entries.map((e) => [e.path, e.sha]));
  const links = await othersLinks(async (sha) => Buffer.from(await c.client.getBlob(coords, sha)).toString("utf8"), tree, "");
  return linkersInto(links, folders).all;
}
