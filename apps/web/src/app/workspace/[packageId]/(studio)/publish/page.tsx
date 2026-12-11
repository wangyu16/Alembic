import { GithubBusy, githubBusy } from "@/lib/github-busy";
import Link from "next/link";
import { redirect } from "next/navigation";
import { can, derivedDetails, isOpenLicenseId, isPage, profileFor, termPlace, termsWithItems, UnknownCourseType, siteTypeOf, WorkingManifestV3Schema, type FileStatus, type Role } from "@alembic/package-contract";
import { firstTimeTicks, frontPageChangedSincePublish, licenceLabelOf, publishPlan, type PlannedFile } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { blobsAt, courseRepo, textAtCommit } from "@/lib/course-v3";
import { LocalTime } from "@/lib/local-time";
import { requestPublishAction, requestRemovalAction, setStatusAction } from "./actions";
import { SubmitButton } from "../../../submit-button";
import { RefreshWhile } from "./refresh-while";
import { chaptersChangedSincePublish, detailsChangedSincePublish, allLiveLine, chaptersOnWebsiteLine, discoverLine, keptLine, nothingNew, publishedSuffix, publishSummary, SITE_BUILDING_LINE, siteView } from "@/lib/publish-view";
import { untouchedStarters } from "@/lib/untouched-starters";
import { creditedByHandle } from "@/lib/display-name";
import { courseNamesOf } from "@/lib/studio-outline";
import { offWebsiteLabels } from "@/lib/site-type-words";
import { intoPrivateRefusal } from "@/lib/page-move";
import { coursePageTitles } from "@/lib/course-page-titles";
import { cameOutSince, changedSinceBy, pagesLinkingPrivate, termChangesSince, termFiguresAt, type ChangedBy } from "@/lib/publish-marks";
import { publishTermSection } from "@/lib/semester-view";
import { derivedDetailViews, expectedDetails, publicDetailsFrom } from "@/lib/derived-details-view";
import { setDetailSourceAction } from "../course/actions";

export const dynamic = "force-dynamic";

type Outcome =
  | { status: "committed"; published: string[]; kept?: string[]; unchanged?: boolean; leftOut?: string[]; htmlAsText?: string[]; broughtIn?: string[]; held?: string[]; linksPrivate?: string[]; removed?: string[] }
  | { status: "stopped" | "failed"; reason: string; drift?: string[] };

/**
 * What Publish does with one page, in the person's words. The decision itself is package-ops' `publishPlan` (the same
 * `fileFate` the Publish job applies), so this page can't disagree with the job (course-map-v3 step 1).
 */
type Fate = "goes-up" | "live" | "waits" | "off" | "comes-off" | "blocked";
const FATE: Record<Fate, { label: string; tone: string }> = {
  "goes-up": { label: "goes up", tone: "badge-accent" },
  live: { label: "on the website", tone: "badge-ok" },
  waits: { label: "draft: the website keeps the published version", tone: "badge-warn" },
  off: { label: "draft: not published", tone: "" },
  "comes-off": { label: "comes off the website", tone: "badge-warn" },
  // V6: a page that links to something in Private can't be published until the link is removed.
  blocked: { label: "links to a private page or file — remove the link to publish it", tone: "badge-warn" },
};
function displayFate(p: PlannedFile): Fate {
  if (p.reason === "links-private") return "blocked";
  if (p.fate === "up") return "goes-up";
  if (p.fate === "stays") return "live";
  if (p.fate === "kept") return "waits";
  if (p.fate === "leaves") return "comes-off";
  return "off";
}
/** The words for a page's fate; a planning page says it is public, not listed (V7: never the mark without the words). */
const fateLabel = (f: Fate, listed: boolean) => (!listed && f === "live" ? "public · not listed" : FATE[f].label);

const docHref = (packageId: string, path: string) => `/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Publish: every page's status and what Publish will do with it; one click to mark a chapter completed; Publish. */
async function PublishPageInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const { packageId } = await params;
  const { m: message } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/publish`)}`);
  const { data: roleRaw } = await supabase.rpc("course_role", { p: packageId });
  if (!roleRaw) redirect("/workspace");
  const role = roleRaw as Role;

  const [{ data: course }, { data: requests }, { data: runs }, { data: pendingRows }, { data: publishedRows }] = await Promise.all([
    supabase.from("packages").select("title, public_repo").eq("id", packageId).maybeSingle(),
    supabase.from("publish_requests").select("id, status, outcome, created_at, finished_at").eq("package_id", packageId).order("created_at", { ascending: false }).limit(1),
    supabase.from("publish_runs").select("status, results, committed_at").eq("package_id", packageId).in("status", ["committed", "site-built", "site-failed"]).order("committed_at", { ascending: false }).limit(1),
    // Status changes and other course operations still on their way: shown as saving; Publish waits for them.
    supabase.from("write_queue").select("id").eq("package_id", packageId).eq("kind", "courseop").in("status", ["queued", "processing", "retry"]),
    supabase.from("published_files").select("path, blob_sha, source_blob, unit").eq("package_id", packageId),
  ]);
  const saving = (pendingRows ?? []).length;
  const lastRun = runs?.[0] as { status: string; committed_at?: string | null; results: { site?: { url?: string; error?: string; superseded?: boolean } } } | undefined;
  const site = siteView(lastRun);
  const c = await courseRepo(packageId);
  if (!c) return <main className="mx-auto max-w-2xl p-6"><p>GitHub, where this course is kept, can’t be reached right now. Please try again in a few minutes.</p></main>;
  const head = await c.repo.head();
  let manifest: ReturnType<typeof WorkingManifestV3Schema.parse>;
  try {
    manifest = WorkingManifestV3Schema.parse(JSON.parse((await textAtCommit(c.repo, `${c.owner}/${c.name}`, head, "alembic.json")) ?? "null"));
  } catch (e) {
    if (githubBusy(e)) throw e; // the busy page (RC.12)
    return <main className="mx-auto max-w-2xl p-6"><p>The course’s settings file (alembic.json) can’t be read, so it can’t be published until it is fixed.</p></main>;
  }
  // The course's own type (extension-seams-v3 §6): one this Alembic doesn't carry can't be published here.
  let type: ReturnType<typeof siteTypeOf>;
  try { type = siteTypeOf(manifest); } catch (e) {
    if (e instanceof UnknownCourseType) return <main className="mx-auto max-w-2xl p-6"><p>{e.plain}</p></main>;
    throw e;
  }
  const def = type.definition;
  const profile = profileFor(manifest);
  // What the last Publish put up about the course (its public settings): the title and details Discover, the course
  // page and the website show. Read apart, so a database without the column changes nothing here (undefined: unknown).
  const { data: pubRow, error: pubErr } = await supabase.from("publish_runs").select("public_manifest, results").eq("package_id", packageId)
    .in("status", ["committed", "site-built", "site-failed"]).not("public_sha", "is", null)
    .order("committed_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(1).maybeSingle();
  // (Compared once the details taken from a page are known, below: the next Publish's details, not the typed ones.)
  // A chapter renamed or moved since (owner 2026-11-27): the website's chapter list and Previous / Next follow at a Publish.
  const chaptersChanged = !pubErr && pubRow ? chaptersChangedSincePublish(manifest, (pubRow as { public_manifest: unknown }).public_manifest ?? null) : false;
  // The front page chosen in Course options since (owner 2026-11-28): recorded with each run (results.frontPage).
  const frontPageChanged = !pubErr && pubRow ? frontPageChangedSincePublish(manifest.options?.frontPage, (pubRow as { results: unknown }).results ?? null) : false;

  // Every file at the head and what was published (one tree listing; RC.24).
  const blobs = await blobsAt(c.client, { owner: c.owner, repo: c.name }, head);
  const publishedList = (publishedRows ?? []) as Array<{ path: string; blob_sha: string; source_blob: string | null; unit: string }>;
  const published = new Map(publishedList.map((r) => [r.path, { unit: r.unit, blobSha: r.blob_sha, sourceBlob: r.source_blob }]));
  // What Publish would do with every file: the job's own rule (publishPlan → fileFate). Pages that would go up are read
  // once per version for links into Private (V6, path detection only); the plan is then made with them.
  // Loose term pictures go out only when an on item's page that goes out shows them (closed-loop round 2, M2).
  const termFigures = await termFiguresAt(c.client, { owner: c.owner, repo: c.name }, manifest, blobs, new Set(published.keys()));
  const plan0 = publishPlan({ manifest, working: blobs, published, termFigures });
  const linksPrivate = await pagesLinkingPrivate(c.client, { owner: c.owner, repo: c.name }, blobs, plan0.filter((x) => x.fate === "up" && isPage(x.path)).map((x) => x.path));
  const plan = linksPrivate.size ? publishPlan({ manifest, working: blobs, published, linksPrivate, termFigures }) : plan0;
  // The course's own pages' and term items' titles from their pages' headers as they are now, i.e. as they would go
  // out (one title, one home, owner 2026-12-07); each version read once (the panel's cached reads).
  const itemTitles = await coursePageTitles(c.client, { owner: c.owner, repo: c.name }, [...blobs].map(([path, sha]) => ({ path, sha })));
  // Whole-course pages by the names the panel shows ("About this course", "Course map", an own page's title), never a file name.
  const courseNames = courseNamesOf([...blobs.keys()], manifest, itemTitles);
  // A term item's page or file by its catalogue name (course-map-v3 §5): "This semester · Syllabus", "Fall 2025 · Past exams: mt1.pdf".
  const termNames = termsWithItems(manifest, blobs.keys(), new Set(published.keys()), (p) => itemTitles.get(p));
  const termLabel = (path: string): string | null => {
    const at = termPlace(path);
    if (!at) return null;
    const t = termNames.find((x) => x.slug === at.term);
    const item = at.id ? t?.items.find((i) => i.id === at.id) : undefined;
    const where = t ? (t.slug === manifest.currentTerm ? "This semester" : t.title) : "An old term";
    if (!item) return `${where}: ${path.split("/").pop()!}`;
    return at.how === "page" ? `${where} · ${item.title}` : `${where} · ${item.title}: ${path.split("/").pop()!}`;
  };
  // This semester in the dialog (closed-loop round 1): the items that are on with their pages, a draft inside an on item marked.
  const termSection = publishTermSection(termNames, blobs.keys(), new Map(plan.map((x) => [x.path, x])));
  const partLabel = (path: string) => courseNames.get(path) ?? termLabel(path) ?? profile.unitParts.find((p) => manifest.units.some((ch) => p.path(ch.slug) === path))?.label ?? path.split("/").pop()!;
  type Row = { path: string; label: string; status: FileStatus; fate: Fate; listed: boolean; fresh?: boolean };
  const byChapter = new Map<string, Row[]>();
  const coursePages: Row[] = [];
  let otherChanges = 0;
  for (const x of plan) {
    const fate = displayFate(x);
    if (!isPage(x.path)) { if (fate === "goes-up" || fate === "comes-off") otherChanges++; continue; }
    // A page public now that lost its place (deleted, moved into Private, its chapter removed) is counted, not listed.
    if (x.reason === "not-placed") { otherChanges++; continue; }
    const row = { path: x.path, label: partLabel(x.path), status: x.status, fate, listed: x.listed };
    if (x.unit.startsWith("chapter:")) byChapter.set(x.unit.slice(8), [...(byChapter.get(x.unit.slice(8)) ?? []), row]);
    else coursePages.push(row);
  }
  // Website pages still exactly their starter text (G9 critic 4): labelled "not started", and the "Mark … completed"
  // buttons leave them as drafts (each can still be marked from the page itself). A mechanical comparison, not a reading.
  // Only drafts and pages about to go up are read (each version once): what is already live was put there by someone.
  const forWebsite = [...byChapter.values()].flat().concat(coursePages).filter((r) => r.listed && (r.status === "draft" || r.fate === "goes-up"));
  const fresh = await untouchedStarters(c.client, { owner: c.owner, repo: c.name }, manifest, blobs, forWebsite.map((r) => r.path));
  for (const r of forWebsite) if (fresh.has(r.path)) r.fresh = true;
  const order = new Map(profile.unitParts.map((p, i) => [p.label, i]));
  for (const rows of byChapter.values()) rows.sort((a, b) => (order.get(a.label) ?? 99) - (order.get(b.label) ?? 99) || a.path.localeCompare(b.path));
  const all = [...byChapter.values()].flat().concat(coursePages);
  const goingUp = all.filter((r) => r.fate === "goes-up").length;
  const comingOff = all.filter((r) => r.fate === "comes-off").length;
  // Drafts a teacher can complete to put on the website; planning pages (public, not listed) are marked one by one.
  const drafts = all.filter((r) => r.status === "draft" && r.listed);
  const toMark = drafts.filter((r) => !r.fresh);
  const freshDrafts = drafts.length - toMark.length;
  const onWebsite = all.filter((r) => r.listed && (r.fate === "live" || r.fate === "waits" || r.fate === "comes-off")).length;
  // Counted as the overview and the outline count (pages in chapters); whole-course pages are named apart.
  const courseDrafts = coursePages.filter((r) => r.status === "draft" && r.listed).map((r) => r.label);
  // A page's name with its chapter, for what the last Publish kept ("Atoms: Study guide").
  const chapterOf = new Map(manifest.units.flatMap((ch) => (byChapter.get(ch.slug) ?? []).map((r) => [r.path, ch.title] as const)));
  const namedPage = (path: string) => { const ch = chapterOf.get(path); const label = partLabel(path); return ch ? `${ch}: ${label}` : label; };
  const planning = offWebsiteLabels(manifest);
  /** A file by its name for the person: a page as "Chapter: Part", any other file by its file name. */
  const namedFile = (path: string) => termLabel(path) ?? (isPage(path) ? namedPage(path) : path.split("/").pop()!);

  // The Publish dialog (course-map-v3 V5): what becomes public for the first time (each with a tick), changes, leaves,
  // and can't go yet. Before the course's first Publish under the visibility rule (no committed run recorded
  // `visibility: 2`, §6.1), only planning pages start ticked.
  const { data: ruled } = await supabase.from("publish_runs").select("id").eq("package_id", packageId)
    .in("status", ["committed", "site-built", "site-failed"]).filter("results->>visibility", "eq", "2").limit(1);
  const underRule = (ruled ?? []).length > 0;
  const firstTime = plan.filter((x) => x.first);
  const ticks = firstTimeTicks(firstTime, underRule);
  const changing = plan.filter((x) => x.fate === "up" && !x.first);
  const leaving = plan.filter((x) => x.fate === "leaves");
  const blocked = plan.filter((x) => x.reason === "links-private");

  // Details the course type takes from a page (course-map-v3 §4.1): what the next Publish shows, by the job's own rule,
  // from the page as it would go out now (completed and not blocked). The page is read only when the type has any.
  const lastPublic = !pubErr && pubRow ? ((pubRow as { public_manifest: unknown }).public_manifest ?? null) : undefined;
  const planOf = new Map(plan.map((x) => [x.path, x]));
  const goesOutNow = (p: string) => { const x = planOf.get(p); return !!x && (x.fate === "up" || x.fate === "stays"); };
  const derivedTexts = new Map<string, string | null>();
  for (const d of derivedDetails(def)) if (!derivedTexts.has(d.path)) derivedTexts.set(d.path, blobs.has(d.path) ? await textAtCommit(c.repo, `${c.owner}/${c.name}`, head, d.path) : null);
  const views = derivedTexts.size ? derivedDetailViews(def, manifest as never, (p) => derivedTexts.get(p) ?? null, publicDetailsFrom(lastPublic), goesOutNow) : [];
  const detailsChanged = lastPublic !== undefined ? detailsChangedSincePublish({ title: manifest.title, details: expectedDetails(manifest.details, views) }, lastPublic) : false;
  // The first Publish that gives the page's section offers it as the detail's one home (§4.1).
  const detailOffers = can(role, "edit.course-files") ? views.filter((v) => v.source === "typed" && v.fromPage !== null && goesOutNow(v.path)) : [];
  const detailNotes = views.filter((v) => v.source === "from" && ((v.changes && v.next !== undefined) || !v.pageCompleted));

  const last = requests?.[0] as { id: string; status: string; outcome: Outcome | null; finished_at: string | null } | undefined;
  const busy = last?.status === "queued" || last?.status === "running";
  const siteBuilding = site.kind === "building";
  const pub = course?.public_repo as { owner: string; name: string } | null;
  const canPublish = can(role, "publish.later");
  // Changed since the last Publish by someone other than the publisher, or by the assistant (V5's safeguard).
  const changedBy: Map<string, ChangedBy> = canPublish && (firstTime.length || changing.length)
    ? await changedSinceBy(packageId, lastRun?.committed_at ?? null, user!.id) : new Map();
  // Came out of Private since the last Publish (V5): moved out by the owner or deputy; the dialog says so.
  const cameOut: Set<string> = canPublish && (firstTime.length || changing.length) ? await cameOutSince(packageId, lastRun?.committed_at ?? null) : new Set();
  // This semester's changes since the last Publish, with who made them (course-map-v3 §5).
  const termChanges = canPublish ? await termChangesSince(packageId, lastRun?.committed_at ?? null) : [];
  const byMark = (path: string) => {
    const b = changedBy.get(path);
    return (
      <>
        {cameOut.has(path) ? <span className="badge badge-warn" data-testid="came-out-of-private">came out of Private</span> : null}
        {b ? <span className="badge badge-warn" data-testid="changed-by">{b === "assistant" ? "changed by the assistant" : "changed by someone else"}</span> : null}
      </>
    );
  };
  const fileItem = (x: PlannedFile, tick?: boolean, after?: React.ReactNode) => {
    const name = isPage(x.path) ? <a href={docHref(packageId, x.path)} className="part">{namedFile(x.path)}</a> : <span>{namedFile(x.path)}</span>;
    return (
    <li key={x.path} className="flex flex-wrap items-center gap-2">
      {/* The tick with its name in one label: the whole line (at least 24px high) ticks it; the page's link still opens it. */}
      {tick === undefined ? name : (
        <label className="inline-flex min-h-6 min-w-0 cursor-pointer items-center gap-2 py-0.5 pointer-coarse:min-h-11" data-testid="publish-tick">
          <input type="checkbox" name="tick" value={x.path} defaultChecked={tick} className="size-4 shrink-0" aria-label={`Publish ${namedFile(x.path)}`} />
          {name}
        </label>
      )}
      {byMark(x.path)}
      {after}
    </li>
    );
  };
  // A first-time page can go to Private instead (§6.1), from its move page; never offered for the course type's own pages.
  const moveLink = (path: string) => (isPage(path) && !intoPrivateRefusal(def, path)
    ? <a className="inline-flex min-h-6 items-center text-xs text-muted underline" href={`/workspace/${packageId}/move/${path.split("/").map(encodeURIComponent).join("/")}`} data-testid="publish-move-to-private">Move to Private…</a>
    : undefined);
  // Credited by a GitHub handle (G9 critic 4: Discover showed "By yuwanglouisiana-oss"): the owner is offered their name.
  const { data: me } = role === "owner" ? await supabase.from("profiles").select("display_name, github_username").eq("id", user!.id).maybeSingle() : { data: null };
  const handleOnly = role === "owner" && me && creditedByHandle(me as { display_name?: string | null; github_username?: string | null }) ? ((me.github_username as string | null) ?? null) : null;
  const lead = can(role, "edit.course-files");
  const here = `/workspace/${packageId}/publish`;
  const mark = (rows: Row[], status: "completed" | "draft") => setStatusAction.bind(null, packageId, rows.map((r) => r.path).join("|"), status, here);

  const chapterRow = (key: string, title: string, rows: Row[]) => {
    const toComplete = rows.filter((r) => r.status === "draft" && r.listed && !r.fresh);
    const websiteRows = rows.filter((r) => r.listed);
    return (
      <tr key={key} className="align-top" data-testid={`chapter-${key}`}>
        <td className="py-2 pr-3 font-medium">{title}</td>
        <td className="py-2">
          {rows.length && rows.every((r) => (r.fate === "live" || (!r.listed && r.fate === "off")) && !r.fresh) ? (
            // Nothing will change here: one quiet line; the pages are a click away.
            <details>
              <summary className="cursor-pointer text-sm text-muted">{allLiveLine(rows.filter((r) => r.fate === "live" && r.listed).length, rows.filter((r) => !r.listed).length)}</summary>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {rows.map((r) => <li key={r.path}><a href={docHref(packageId, r.path)} className="part">{r.label}</a></li>)}
              </ul>
            </details>
          ) : rows.length ? (
            <ul className="flex flex-col gap-1">
              {rows.map((r) => (
                <li key={r.path} className="flex flex-wrap items-center gap-2">
                  <a href={docHref(packageId, r.path)} className="part">{r.status === "completed" ? "✓ " : ""}{r.label}</a>
                  <span className={`badge ${FATE[r.fate].tone}`}>{fateLabel(r.fate, r.listed)}</span>
                  {!r.listed && r.fate !== "live" ? <span className="badge" title="A planning page: published when completed, not listed on the website">public · not listed</span> : null}
                  {r.fresh ? <span className="badge badge-warn" data-testid="not-started" title="The page's text is exactly as it was started; nothing has been written in it yet.">not started (still the starter text)</span> : null}
                </li>
              ))}
            </ul>
          ) : <span className="text-sm text-muted">No pages yet</span>}
        </td>
        <td className="py-2 pl-3 text-right whitespace-nowrap">
          {toComplete.length && !saving ? (
            <SubmitButton name={`complete-${key}`} pending="Marking…" className="btn btn-ghost btn-sm" formAction={mark(toComplete, "completed")}>{toComplete.length === websiteRows.length ? "Mark chapter completed" : `Mark ${toComplete.length} more completed`}</SubmitButton>
          ) : null}
        </td>
      </tr>
    );
  };

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <RefreshWhile active={busy || siteBuilding || saving > 0} everyMs={busy || saving ? 4000 : 15_000} />
      <p className="studio-hide text-sm"><Link prefetch={false} href={`/workspace/${packageId}/course`}>← {(course?.title as string | undefined) ?? "Course"}</Link></p>
      <h1 className="page-title mt-2">Publish</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted">
        Publish puts every page marked <strong>completed</strong> on the course’s website{pub ? <> (its public copy is <a className="underline" href={`https://github.com/${pub.owner}/${pub.name}`}>on GitHub</a>)</> : " (made on the first Publish)"}.
        A page set back to draft stays on the website as it was published until it is completed again. Only Private is private: nothing in Private ever leaves.
        {planning.length ? <> Planning pages ({planning.join(", ")}) are public, not listed: published when completed, kept out of the website’s lists, so other teachers can adapt the course.</> : null}
      </p>
      <p className="mt-2 max-w-3xl text-sm text-muted" data-testid="publish-licence">
        Licence: <strong className="text-ink">{licenceLabelOf(manifest.license, def)}</strong>. {discoverLine(isOpenLicenseId(manifest.license))}
      </p>
      {handleOnly ? (
        <p className="mt-1 max-w-3xl text-sm text-muted" data-testid="credit-name">
          The course credits you as “{handleOnly}”, your GitHub name. <Link prefetch={false} className="link-action" href="/workspace/settings#name">Use your own name</Link>
        </p>
      ) : null}
      {message ? <p className="notice mt-3" role="status">{message}</p> : null}
      {site.kind !== "none" ? (
        <div className="mt-3 text-sm">
          Website: {site.kind === "live" ? <><a className="underline" href={site.url}>{site.url}</a>{site.note ? <> ({site.note})</> : null}
            {site.leftOut.length ? <details className="mt-1"><summary className="cursor-pointer text-muted">{site.leftOut.length} page{site.leftOut.length === 1 ? "" : "s"} couldn’t be built and {site.leftOut.length === 1 ? "is" : "are"} not on the website; open {site.leftOut.length === 1 ? "it" : "them"} to fix</summary>
              <ul className="mt-1 list-disc pl-5">{site.leftOut.map((p) => <li key={p}><Link prefetch={false} className="underline" href={docHref(packageId, p)}>{p}</Link></li>)}</ul></details> : null}
            {site.settingsIgnored ? <p className="mt-1 text-muted">The course’s own website settings (orz-site.json) couldn’t be used, so the website was built with the standard settings.</p> : null}
            {site.frontPageFallback ? <p className="mt-1 text-muted" data-testid="front-page-fallback">The front page you chose couldn’t be made this time, so the website shows the simple list of chapters. Publish again to try once more.</p> : null}</>
            : site.kind === "failed" ? <>not updated — {site.error}{site.problems.length ? (
              <ul className="mt-1 list-disc pl-5" data-testid="site-problems">{site.problems.map((x) => <li key={x}>{x}</li>)}</ul>
            ) : null}</>
            : site.kind === "updated" ? "updated"
            : "being built…"}
        </div>
      ) : null}

      {detailOffers.map((v) => (
        <section key={v.id} className="panel mt-5 max-w-3xl p-4 text-sm" data-testid="publish-detail-offer" data-detail={v.id}>
          <h2 className="font-medium">Use your {v.docLabel.toLowerCase()}’s “{v.heading}” as the {v.label.toLowerCase()}?</h2>
          <p className="mt-1 text-muted">Then the {v.label.toLowerCase()} has one home: you edit it in the {v.docLabel.toLowerCase()}, and each Publish takes it from there. Your current text is shown so you can copy anything into the {v.docLabel.toLowerCase()} first.</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div><p className="text-xs font-medium">Now</p><p className="mt-1 whitespace-pre-line text-muted" data-testid="publish-detail-typed">{v.typed || "(none)"}</p></div>
            <div><p className="text-xs font-medium">From the {v.docLabel.toLowerCase()}</p><p className="mt-1 whitespace-pre-line" data-testid="publish-detail-from">{v.fromPage}</p></div>
          </div>
          <form action={setDetailSourceAction.bind(null, packageId, v.id, "from", "publish")} className="mt-2">
            <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">{`Use the ${v.docLabel.toLowerCase()}’s “${v.heading}”`}</SubmitButton>
          </form>
        </section>
      ))}

      <section className="panel mt-5 p-4">
        <h2 className="font-medium">The most recent Publish</h2>
        {!last ? <p className="mt-1 text-sm">Not published yet.</p> : busy ? (
          <p className="mt-1 text-sm">Publishing… this page updates by itself.</p>
        ) : last.outcome?.status === "committed" ? (
          <div className="mt-1 text-sm">
            <p><strong>Published</strong> {last.finished_at ? <LocalTime at={last.finished_at} /> : ""}{publishedSuffix(Boolean(last.outcome.unchanged), last.outcome.kept?.length ?? 0)}. {chaptersOnWebsiteLine(last.outcome.published.length, manifest.units.length)}</p>
            {/* When the website follows, and its link once it is live (G9 critic 4). */}
            {siteBuilding ? <p className="mt-1 text-muted" role="status" data-testid="site-building">{SITE_BUILDING_LINE}</p>
              : site.kind === "live" ? <p className="mt-1" data-testid="site-live">On the website now: <a className="link-action" href={site.url} target="_blank" rel="noreferrer">{site.url}</a></p> : null}
            {keptLine((last.outcome.kept ?? []).map(namedPage)) ? <p className="mt-1" data-testid="publish-kept">{keptLine((last.outcome.kept ?? []).map(namedPage))}</p> : null}
            {last.outcome.removed?.length ? <p className="mt-1" data-testid="publish-removed">Taken off the website: {last.outcome.removed.map(namedFile).join(", ")}.</p> : null}
            {last.outcome.held?.length ? <p className="mt-1" data-testid="publish-held">Held back this time (listed again at the next Publish): {last.outcome.held.map(namedFile).join(", ")}.</p> : null}
            {last.outcome.linksPrivate?.length ? <p className="mt-1" data-testid="publish-links-private">Not published because {last.outcome.linksPrivate.length === 1 ? "it links" : "they link"} to a private page or file (remove the link to publish {last.outcome.linksPrivate.length === 1 ? "it" : "them"}): {last.outcome.linksPrivate.map(namedFile).join(", ")}.</p> : null}
            {last.outcome.broughtIn?.length ? <p className="mt-1">Changes made on GitHub were brought in first: {last.outcome.broughtIn.length} file{last.outcome.broughtIn.length === 1 ? "" : "s"}.</p> : null}
            {last.outcome.leftOut?.length ? (
              <details className="mt-1">
                <summary className="cursor-pointer">{last.outcome.leftOut.length} file{last.outcome.leftOut.length === 1 ? " was" : "s were"} left out because the website can’t show {last.outcome.leftOut.length === 1 ? "it" : "them"} safely</summary>
                <ul className="mt-1 list-disc pl-5 text-muted">{last.outcome.leftOut.map((p) => <li key={p}>{p}</li>)}</ul>
              </details>
            ) : null}
          </div>
        ) : last.outcome ? (
          <p className="mt-1 text-sm">Publish stopped: {last.outcome.reason}</p>
        ) : null}
      </section>

      <form className="mt-5">
        <div className="flex flex-wrap items-center gap-3">
          {canPublish ? (busy || saving
            ? <button type="button" disabled className="btn btn-ghost">{busy ? "Publishing…" : `Saving ${saving} change${saving === 1 ? "" : "s"}…`}</button>
            // Nothing a Publish would change (G9 critic 4): said on the button itself, the reason beside it.
            : nothingNew({ goingUp, comingOff, otherChanges, onWebsite, siteFailed: site.kind === "failed", detailsChanged, chaptersChanged, frontPageChanged })
            ? <button type="button" disabled className="btn btn-ghost" data-testid="publish-nothing">Nothing new to put up</button>
            : null)
            : <p className="text-sm">Only the owner or deputy publishes.</p>}
          <p className="text-sm text-muted" data-testid="publish-summary" role={saving ? "status" : undefined}>
            {publishSummary({ saving, goingUp, comingOff, otherChanges, onWebsite, detailsChanged, chaptersChanged, frontPageChanged, chapterDrafts: drafts.length - courseDrafts.length, courseDrafts })}
          </p>
          {toMark.length && !saving && lead ? (
            <SubmitButton name="complete-all" pending="Marking…" className="btn btn-ghost btn-sm ml-auto" formAction={mark(toMark, "completed")}>Mark {toMark.length === 1 ? "1 website draft" : `${toMark.length} website drafts`} completed</SubmitButton>
          ) : null}
        </div>
        {canPublish && !busy && !saving && !nothingNew({ goingUp, comingOff, otherChanges, onWebsite, siteFailed: site.kind === "failed", detailsChanged, chaptersChanged, frontPageChanged }) ? (
          // The Publish dialog (course-map-v3 V5): Publish… opens what will happen; the Publish inside starts it.
          <details className="mt-4" data-testid="publish-dialog">
            <summary className="btn btn-primary cursor-pointer list-none px-6 py-2.5 text-base [&::-webkit-details-marker]:hidden">Publish…</summary>
            <div className="panel mt-3 max-w-3xl p-4 text-sm" data-testid="publish-confirm">
              <p className="font-medium">Only Private is private; everything else is public.</p>
              {firstTime.length ? (
                <p className="mt-1 text-muted" data-testid="publish-ticks-line">
                  {underRule ? "What is ticked becomes public for the first time. Untick anything to hold it back: it isn’t published this time and is listed again at the next Publish."
                    : "This is the course’s first Publish under that rule. Only what you tick becomes public; planning pages start ticked, everything else unticked. What stays unticked is held back and listed again at the next Publish."}
                </p>
              ) : null}
              {firstTime.length ? (
                <section className="mt-3" data-testid="publish-first-time">
                  <h3 className="font-medium">Becoming public for the first time</h3>
                  {firstTime.map((x) => <input key={x.path} type="hidden" name="shown" value={x.path} />)}
                  {firstTime.some((x) => x.listed) ? (<>
                    <h4 className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted">On the website</h4>
                    <ul className="mt-1 flex max-h-72 flex-col gap-1 overflow-y-auto">{firstTime.filter((x) => x.listed).map((x) => fileItem(x, ticks.has(x.path), moveLink(x.path)))}</ul>
                  </>) : null}
                  {firstTime.some((x) => !x.listed) ? (<>
                    <h4 className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted">Public, not listed</h4>
                    <ul className="mt-1 flex max-h-72 flex-col gap-1 overflow-y-auto">{firstTime.filter((x) => !x.listed).map((x) => fileItem(x, ticks.has(x.path), moveLink(x.path)))}</ul>
                  </>) : null}
                </section>
              ) : null}
              {changing.length ? (
                <section className="mt-3" data-testid="publish-changing">
                  <h3 className="font-medium">Changing</h3>
                  <ul className="mt-1 flex max-h-72 flex-col gap-1 overflow-y-auto">{changing.map((x) => fileItem(x))}</ul>
                </section>
              ) : null}
              {leaving.length ? (
                <section className="mt-3" data-testid="publish-leaving">
                  <h3 className="font-medium">Leaving the public copy</h3>
                  <ul className="mt-1 flex max-h-72 flex-col gap-1 overflow-y-auto">
                    {leaving.map((x) => (
                      <li key={x.path} className="flex flex-wrap items-center gap-2">
                        <span>{namedFile(x.path)}</span>
                        {x.reason === "withdrawn" ? (
                          <SubmitButton name={`remove-${x.path}`} pending="Taking it off…" className="btn btn-ghost btn-sm" formAction={requestRemovalAction.bind(null, packageId, x.path)}>Take it off the website now</SubmitButton>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-muted">Earlier published versions stay in your course’s public history on GitHub.</p>
                </section>
              ) : null}
              {termSection.length ? (
                <section className="mt-3" data-testid="publish-term-section">
                  <h3 className="font-medium">This semester on the website</h3>
                  <ul className="mt-1 flex max-h-72 flex-col gap-1.5 overflow-y-auto">
                    {termSection.map((t) => (
                      <li key={t.slug} data-testid="publish-term" data-term={t.slug} data-standing={t.standing}>
                        <span className="font-medium">{t.standing === "current" ? `This semester (${t.title})` : t.standing === "earlier" ? `${t.title} (earlier semester)` : `${t.title} (upcoming: not public until it is current)`}</span>
                        <ul className="ml-4 list-disc">
                          {t.items.map((i) => (
                            <li key={i.id}>{i.title}{i.files ? <span className="text-muted"> · {i.files === 1 ? "1 file" : `${i.files} files`}</span> : null}
                              {i.pages.some((p) => p.how !== "out" && p.how !== "stays") ? (
                                <ul className="ml-4 text-xs text-muted">
                                  {i.pages.filter((p) => p.how !== "out" && p.how !== "stays").map((p) => (
                                    <li key={p.path} data-testid="publish-term-draft" data-how={p.how}>{p.path.slice(`current/${t.slug}/`.length)}: {p.how === "kept" ? "draft, the website keeps its last published version" : p.how === "held" ? "held back in this Publish" : p.how === "links-private" ? "links into Private, not published as it is" : t.standing === "upcoming" ? "not public yet" : "draft, not published until marked completed"}</li>
                                  ))}
                                </ul>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {termChanges.length ? (
                <section className="mt-3" data-testid="publish-term-changes">
                  <h3 className="font-medium">This semester: changed since the last Publish</h3>
                  <ul className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                    {termChanges.map((c, k) => <li key={k}>{c.summary}{c.who ? <span className="text-muted"> — {c.who}</span> : null}</li>)}
                  </ul>
                  <p className="mt-1 text-xs text-muted">An item switched on goes out with its completed pages; a page that is a draft inside it keeps its last published version (or stays out) until it is marked completed.</p>
                </section>
              ) : null}
              {detailNotes.length ? (
                <section className="mt-3" data-testid="publish-detail-change">
                  <h3 className="font-medium">Course details</h3>
                  {detailNotes.map((v) => (
                    <p key={v.id} className="mt-1">
                      {!v.pageCompleted
                        ? `The ${v.docLabel.toLowerCase()} is a draft, so the ${v.label.toLowerCase()} stays as published until the ${v.docLabel.toLowerCase()} is completed and published again.`
                        : <>The {v.label.toLowerCase()} changes to: <span className="whitespace-pre-line text-muted">“{v.next}”</span> (from the {v.docLabel.toLowerCase()}’s “{v.heading}”).</>}
                    </p>
                  ))}
                </section>
              ) : null}
              {blocked.length ? (
                <section className="mt-3" data-testid="publish-blocked">
                  <h3 className="font-medium">Can’t be published yet</h3>
                  <ul className="mt-1 flex flex-col gap-1">
                    {blocked.map((x) => fileItem(x, undefined, <span className="text-muted">links to a private page or file — remove the link to publish it</span>))}
                  </ul>
                </section>
              ) : null}
              <div className="mt-4">
                <SubmitButton name="publish" pending="Starting…" className="btn btn-primary px-6 py-2.5 text-base" formAction={requestPublishAction.bind(null, packageId)}>Publish</SubmitButton>
              </div>
            </div>
          </details>
        ) : null}
        {freshDrafts && !saving && lead ? (
          <p className="mt-2 text-sm text-muted" data-testid="not-started-skipped">
            {freshDrafts === 1 ? "1 draft is" : `${freshDrafts} drafts are`} not started (still the starter text), so the buttons here leave {freshDrafts === 1 ? "it" : "them"} as {freshDrafts === 1 ? "a draft" : "drafts"}. To put {freshDrafts === 1 ? "it" : "one"} up anyway, mark it completed from the page itself.
          </p>
        ) : null}

        <div className="mt-4"><table className="data-table stack-sm">
          <thead><tr className="text-left"><th className="py-1">Chapter</th><th>Pages</th><th /></tr></thead>
          <tbody>
            {coursePages.length ? chapterRow("course", "The course", coursePages) : null}
            {manifest.units.map((ch) => chapterRow(ch.slug, ch.title, byChapter.get(ch.slug) ?? []))}
          </tbody>
        </table></div>
        <p className="mt-3 text-xs text-muted">Mark a single page draft or completed, or take it off the website, from the page itself. Planning pages are marked there too.</p>
      </form>
    </main>
  );
}

/** A GitHub rate limit shows as a calm page, not an error (RC.12). */
export default async function PublishPage(props: Parameters<typeof PublishPageInner>[0]) {
  try {
    return await PublishPageInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
