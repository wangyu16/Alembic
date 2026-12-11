import "server-only";
/**
 * What the Front page panel's live preview needs (owner 2026-11-28): the course's facts as the NEXT Publish would put
 * them up — its settings now, the files that would be on the website (pages on the website now or marked completed,
 * never withdrawn or kept off by the course type; the add-on's rules), the About page, the citation file and this
 * term's announcements as they would go up, the owner's About you, today's date. The preview then turns them into
 * orz-site's config with the same function the website build uses (`frontPageSiteConfig`) and draws the page with
 * orz-site in the browser. Read when the panel is first shown, not on every load of the course page.
 */
import { definitionOf, derivedDetails, detailSourceOf, isPage, isCoursePagePath, coursePageTitleOf, coursePagesInOrder, WorkingManifestV3Schema, type SiteType } from "@alembic/package-contract";
import { derivedDetailViews, expectedDetails, publicDetailsFrom } from "./derived-details-view";
import { pathHref, publishPlan, readTextHeader, type OwnerProfile } from "@alembic/package-ops";
import { courseRepo, freshHead } from "./course-v3";
import { createSupabaseServerClient } from "./supabase/server";

export interface FrontPagePreviewFacts {
  def: SiteType;
  manifest: { title: string; details?: Record<string, string>; units: Array<{ slug: string; title: string }>; license: string; terms?: Array<{ slug: string; title: string }>; currentTerm?: string };
  /** The files the next Publish would put on the website. */
  paths: string[];
  /** Their texts, for the few the front page reads (the About page, the citation file, the announcements page). */
  texts: Record<string, string>;
  /** Each page's title and theme, for the pages the front page may open first (the first chapter's). */
  pages: Record<string, { title?: string; theme?: string }>;
  /** The teacher's own course pages going on the website, in order, as the front-page templates list them (orz-site 0.5). */
  coursePages: Array<{ title: string; href: string }>;
  owner: OwnerProfile | null;
  packageId: string;
  updated: string;
  siteUrl: string | null;
}

export async function frontPagePreviewFacts(packageId: string): Promise<FrontPagePreviewFacts | null> {
  const supabase = await createSupabaseServerClient();
  const c = await courseRepo(packageId);
  if (!c) return null;
  const head = await freshHead(packageId, c);
  const raw = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null") as unknown;
  const parsed = WorkingManifestV3Schema.safeParse(raw);
  if (!parsed.success) return null;
  const m = parsed.data;
  let def: SiteType;
  try { def = definitionOf(m); } catch { return null; }
  const [{ paths: tree }, { data: pubRows }, { data: people }, { data: runRows }] = await Promise.all([
    c.client.listTree({ owner: c.owner, repo: c.name }, head),
    supabase.from("published_files").select("path, unit").eq("package_id", packageId),
    supabase.rpc("course_member_profiles", { p: packageId }),
    supabase.from("publish_runs").select("results").eq("package_id", packageId).eq("status", "site-built").order("committed_at", { ascending: false }).limit(1),
  ]);
  const published = new Map(((pubRows ?? []) as Array<{ path: string; unit: string }>).map((r) => [r.path, { unit: r.unit }]));
  // As Publish decides: the job's own rule (publishPlan → fileFate): what goes up, stays, or is kept at its published
  // version. Planning pages are public but not listed: the front page's own rules leave them out of its lists. (Only
  // whether a file is public matters here, so each path stands in for its blob.)
  const paths = publishPlan({ manifest: m, working: new Map(tree.map((p) => [p, p])), published })
    .filter((x) => x.fate === "up" || x.fate === "stays" || x.fate === "kept").map((x) => x.path);
  const has = new Set(paths);
  // The few texts the front page reads, as they are now (a completed page's text is what goes up).
  const about = (def.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? def.documents.find((d) => d.id === (e as { doc?: string }).doc) : undefined))
    .find((d) => d && d.scope === "site" && d.website !== false)?.path;
  const term = m.currentTerm;
  const wanted = [about, def.licences?.citation?.file, term ? `current/${term}/announcements.md` : undefined].filter((p): p is string => !!p && has.has(p));
  const first = m.units.find((u) => paths.some((p) => p.includes(`/${u.slug}.`)));
  const firstPages = first ? paths.filter((p) => isPage(p) && p.split("/").pop()!.startsWith(`${first.slug}.`)) : [];
  const read = await Promise.all([...wanted, ...firstPages].map(async (p) => [p, await c.repo.readFile(head, p).catch(() => null)] as const));
  const texts: Record<string, string> = {};
  const pages: Record<string, { title?: string; theme?: string }> = {};
  for (const [p, t] of read) {
    if (typeof t !== "string") continue;
    if (wanted.includes(p)) texts[p] = t;
    if (firstPages.includes(p)) {
      const f = readTextHeader(t)?.fields ?? {};
      pages[p] = { ...(f["title"] ? { title: f["title"] } : {}), ...(f["theme"] ? { theme: f["theme"] } : {}) };
    }
  }
  // A detail taken from a page (course-map-v3 §4.1) shows as the next Publish would show it (the job's own rule).
  let details = m.details;
  const derived = derivedDetails(def).filter((d) => detailSourceOf(m, d.detail.id) === "from");
  if (derived.length) {
    const { data: pubRow } = await supabase.from("publish_runs").select("public_manifest").eq("package_id", packageId)
      .in("status", ["committed", "site-built", "site-failed"]).not("public_sha", "is", null)
      .order("committed_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
    const pageTexts = new Map<string, string | null>();
    for (const d of derived) if (!pageTexts.has(d.path)) pageTexts.set(d.path, has.has(d.path) ? await c.repo.readFile(head, d.path).catch(() => null) : null);
    const goes = new Set(publishPlan({ manifest: m, working: new Map(tree.map((p) => [p, p])), published }).filter((x) => x.fate === "up" || x.fate === "stays").map((x) => x.path));
    const views = derivedDetailViews(def, m as never, (p) => pageTexts.get(p) ?? null, publicDetailsFrom((pubRow as { public_manifest?: unknown } | null)?.public_manifest ?? null), (p) => goes.has(p));
    details = expectedDetails(m.details, views);
  }
  // The teacher's own course pages, in their order, titled from their headers (as Publish titles them).
  const ownPaths = paths.filter(isCoursePagePath);
  const ownTitles = new Map(await Promise.all(ownPaths.map(async (p) => [p, coursePageTitleOf(await c.repo.readFile(head, p).catch(() => null))] as const)));
  const coursePages = coursePagesInOrder((m as { pages?: unknown }).pages, ownPaths, (p) => ownTitles.get(p)).map((e) => ({ title: e.title, href: pathHref(e.path) }));
  const owner = ((people ?? []) as Array<{ role: string; display_name: string | null; github_username: string | null; title: string | null; affiliation: string | null; bio: string | null }>).find((r) => r.role === "owner");
  const site = ((runRows?.[0] as { results?: { site?: { url?: unknown } } } | undefined)?.results?.site?.url);
  return {
    def,
    manifest: {
      title: m.title, units: m.units.map(({ slug, title }) => ({ slug, title })), license: m.license,
      ...(details && Object.keys(details).length ? { details } : {}), ...(m.terms ? { terms: m.terms } : {}), ...(m.currentTerm ? { currentTerm: m.currentTerm } : {}),
    },
    paths, texts, pages, coursePages,
    owner: owner ? { displayName: owner.display_name, githubName: owner.github_username, title: owner.title, affiliation: owner.affiliation, bio: owner.bio } : null,
    packageId,
    updated: new Date().toISOString().slice(0, 10),
    siteUrl: typeof site === "string" && /^https:\/\/[a-z0-9-]+\.github\.io\//i.test(site) ? site : null,
  };
}
