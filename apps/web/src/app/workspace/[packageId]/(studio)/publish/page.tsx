import { GithubBusy, githubBusy } from "@/lib/github-busy";
import Link from "next/link";
import { redirect } from "next/navigation";
import { can, isOpenLicenseId, fileKind, isOnWebsite, isPage, profileFor, statusOf, UnknownCourseType, siteTypeOf, WorkingManifestV3Schema, type FileStatus, type Role } from "@alembic/package-contract";
import { frontPageChangedSincePublish, licenceLabelOf, unitOf } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { blobsAt, courseRepo, textAtCommit } from "@/lib/course-v3";
import { LocalTime } from "@/lib/local-time";
import { requestPublishAction, setStatusAction } from "./actions";
import { SubmitButton } from "../../../submit-button";
import { RefreshWhile } from "./refresh-while";
import { chaptersChangedSincePublish, detailsChangedSincePublish, allLiveLine, chaptersOnWebsiteLine, discoverLine, keptLine, nothingNew, publishedSuffix, publishSummary, SITE_BUILDING_LINE, siteView } from "@/lib/publish-view";
import { untouchedStarters } from "@/lib/untouched-starters";
import { creditedByHandle } from "@/lib/display-name";
import { courseOutline } from "@/lib/course-outline";
import { offWebsiteLabels } from "@/lib/site-type-words";

export const dynamic = "force-dynamic";

type Outcome =
  | { status: "committed"; published: string[]; kept?: string[]; unchanged?: boolean; leftOut?: string[]; htmlAsText?: string[]; broughtIn?: string[] }
  | { status: "stopped" | "failed"; reason: string; drift?: string[] };

/** What Publish does with one page (family SITE-TYPE-CONTRACT §7), in the person's words. */
type Fate = "goes-up" | "live" | "waits" | "off" | "comes-off" | "kept";
const FATE: Record<Fate, { label: string; tone: string }> = {
  "goes-up": { label: "goes up", tone: "badge-accent" },
  live: { label: "on the website", tone: "badge-ok" },
  waits: { label: "draft: the website keeps the published version", tone: "badge-warn" },
  off: { label: "draft: not on the website", tone: "" },
  "comes-off": { label: "comes off the website", tone: "badge-warn" },
  // The course type keeps this kind of page off the website (a plan: not secret, just not published).
  kept: { label: "planning: private, not for the website", tone: "" },
};
function fateOf(status: FileStatus, published: boolean, changed: boolean): Fate {
  if (status === "withdrawn") return published ? "comes-off" : "off";
  if (status === "completed" || status === "public") return !published || changed ? "goes-up" : "live";
  return published ? "waits" : "off";
}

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
    supabase.from("publish_runs").select("status, results").eq("package_id", packageId).in("status", ["committed", "site-built", "site-failed"]).order("committed_at", { ascending: false }).limit(1),
    // Status changes and other course operations still on their way: shown as saving; Publish waits for them.
    supabase.from("write_queue").select("id").eq("package_id", packageId).eq("kind", "courseop").in("status", ["queued", "processing", "retry"]),
    supabase.from("published_files").select("path, blob_sha, source_blob, unit").eq("package_id", packageId),
  ]);
  const saving = (pendingRows ?? []).length;
  const lastRun = runs?.[0] as { status: string; results: { site?: { url?: string; error?: string; superseded?: boolean } } } | undefined;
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
  const detailsChanged = !pubErr && pubRow ? detailsChangedSincePublish(manifest, (pubRow as { public_manifest: unknown }).public_manifest ?? null) : false;
  // A chapter renamed or moved since (owner 2026-11-27): the website's chapter list and Previous / Next follow at a Publish.
  const chaptersChanged = !pubErr && pubRow ? chaptersChangedSincePublish(manifest, (pubRow as { public_manifest: unknown }).public_manifest ?? null) : false;
  // The front page chosen in Course options since (owner 2026-11-28): recorded with each run (results.frontPage).
  const frontPageChanged = !pubErr && pubRow ? frontPageChangedSincePublish(manifest.options?.frontPage, (pubRow as { results: unknown }).results ?? null) : false;

  // Every file at the head and what was published (one tree listing; RC.24).
  const blobs = await blobsAt(c.client, { owner: c.owner, repo: c.name }, head);
  const published = new Map(((publishedRows ?? []) as Array<{ path: string; blob_sha: string; source_blob: string | null; unit: string }>).map((r) => [r.path, r]));
  const everPublished = new Set([...published.values()].filter((r) => r.unit.startsWith("chapter:")).map((r) => r.unit.slice(8)));
  const slugs = new Set(manifest.units.map((ch) => ch.slug));
  // Whole-course pages by their names in the outline ("About this course", "Course map"), never a file name.
  const courseNames = new Map(courseOutline(manifest.units, [...blobs.keys()], manifest).course.map((x) => [x.path, x.label]));
  const partLabel = (path: string) => courseNames.get(path) ?? profile.unitParts.find((p) => manifest.units.some((ch) => p.path(ch.slug) === path))?.label ?? path.split("/").pop()!;
  type Row = { path: string; label: string; status: FileStatus; fate: Fate; fresh?: boolean };
  const byChapter = new Map<string, Row[]>();
  const coursePages: Row[] = [];
  let otherChanges = 0;
  for (const [path, sha] of blobs) {
    const u = unitOf(path, slugs, everPublished, def);
    if (u.kind === "none" || u.kind === "orphan" || (u.kind === "chapter" && !slugs.has(u.slug))) continue;
    if (fileKind(path) === null) continue; // a kind the website can't serve safely never goes out (it is listed as left out)
    const status = statusOf(manifest.status, path);
    const pub = published.get(path);
    // Compared with the source it was published from (the public copy of an SVG or a cleaned page differs from it).
    const fate: Fate = !isOnWebsite(path, def) ? (pub !== undefined ? "comes-off" : "kept") : fateOf(status, pub !== undefined, pub !== undefined && (pub.source_blob ?? pub.blob_sha) !== sha);
    if (!isPage(path)) { if (fate === "goes-up" || fate === "comes-off") otherChanges++; continue; }
    const row = { path, label: partLabel(path), status, fate };
    if (u.kind === "chapter") byChapter.set(u.slug, [...(byChapter.get(u.slug) ?? []), row]);
    else coursePages.push(row);
  }
  // Published files deleted since come off too.
  for (const [p, r] of published) if (!blobs.has(p) && p !== "alembic.json" && !p.startsWith(".") && (r.unit.startsWith("chapter:") || r.unit === "course" || r.unit.startsWith("asset:"))) otherChanges++;
  // Website pages still exactly their starter text (G9 critic 4): labelled "not started", and the "Mark … completed"
  // buttons leave them as drafts (each can still be marked from the page itself). A mechanical comparison, not a reading.
  // Only drafts and pages about to go up are read (each version once): what is already live was put there by someone.
  const forWebsite = [...byChapter.values()].flat().concat(coursePages).filter((r) => r.fate !== "kept" && (r.status === "draft" || r.fate === "goes-up"));
  const fresh = await untouchedStarters(c.client, { owner: c.owner, repo: c.name }, manifest, blobs, forWebsite.map((r) => r.path));
  for (const r of forWebsite) if (fresh.has(r.path)) r.fresh = true;
  const order = new Map(profile.unitParts.map((p, i) => [p.label, i]));
  for (const rows of byChapter.values()) rows.sort((a, b) => (order.get(a.label) ?? 99) - (order.get(b.label) ?? 99) || a.path.localeCompare(b.path));
  const all = [...byChapter.values()].flat().concat(coursePages);
  const goingUp = all.filter((r) => r.fate === "goes-up").length;
  const comingOff = all.filter((r) => r.fate === "comes-off").length;
  // Drafts a teacher can complete to put on the website; planning pages (kept off it by the course type) are not among them.
  const drafts = all.filter((r) => r.status === "draft" && r.fate !== "kept");
  const toMark = drafts.filter((r) => !r.fresh);
  const freshDrafts = drafts.length - toMark.length;
  const onWebsite = all.filter((r) => r.fate === "live" || r.fate === "waits" || r.fate === "comes-off").length;
  // Counted as the overview and the outline count (pages in chapters); whole-course pages are named apart.
  const courseDrafts = coursePages.filter((r) => r.status === "draft" && r.fate !== "kept").map((r) => r.label);
  // A page's name with its chapter, for what the last Publish kept ("Atoms: Study guide").
  const chapterOf = new Map(manifest.units.flatMap((ch) => (byChapter.get(ch.slug) ?? []).map((r) => [r.path, ch.title] as const)));
  const namedPage = (path: string) => { const ch = chapterOf.get(path); const label = partLabel(path); return ch ? `${ch}: ${label}` : label; };
  const planning = offWebsiteLabels(manifest);

  const last = requests?.[0] as { id: string; status: string; outcome: Outcome | null; finished_at: string | null } | undefined;
  const busy = last?.status === "queued" || last?.status === "running";
  const siteBuilding = site.kind === "building";
  const pub = course?.public_repo as { owner: string; name: string } | null;
  const canPublish = can(role, "publish.later");
  // Credited by a GitHub handle (G9 critic 4: Discover showed "By yuwanglouisiana-oss"): the owner is offered their name.
  const { data: me } = role === "owner" ? await supabase.from("profiles").select("display_name, github_username").eq("id", user!.id).maybeSingle() : { data: null };
  const handleOnly = role === "owner" && me && creditedByHandle(me as { display_name?: string | null; github_username?: string | null }) ? ((me.github_username as string | null) ?? null) : null;
  const lead = can(role, "edit.course-files");
  const here = `/workspace/${packageId}/publish`;
  const mark = (rows: Row[], status: "completed" | "draft") => setStatusAction.bind(null, packageId, rows.map((r) => r.path).join("|"), status, here);

  const chapterRow = (key: string, title: string, rows: Row[]) => {
    const toComplete = rows.filter((r) => r.status === "draft" && r.fate !== "kept" && !r.fresh);
    const websiteRows = rows.filter((r) => r.fate !== "kept");
    return (
      <tr key={key} className="align-top" data-testid={`chapter-${key}`}>
        <td className="py-2 pr-3 font-medium">{title}</td>
        <td className="py-2">
          {rows.length && rows.every((r) => (r.fate === "live" || r.fate === "kept") && !r.fresh) ? (
            // Nothing will change here: one quiet line; the pages are a click away.
            <details>
              <summary className="cursor-pointer text-sm text-muted">{allLiveLine(rows.filter((r) => r.fate === "live").length, rows.filter((r) => r.fate === "kept").length)}</summary>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {rows.map((r) => <li key={r.path}><a href={docHref(packageId, r.path)} className="part">{r.label}</a></li>)}
              </ul>
            </details>
          ) : rows.length ? (
            <ul className="flex flex-col gap-1">
              {rows.map((r) => (
                <li key={r.path} className="flex flex-wrap items-center gap-2">
                  <a href={docHref(packageId, r.path)} className="part">{r.status === "completed" ? "✓ " : ""}{r.label}</a>
                  <span className={`badge ${FATE[r.fate].tone}`}>{FATE[r.fate].label}</span>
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
        A page set back to draft stays on the website as it was published until it is completed again. Instructor-only files never leave.
        {planning.length ? <> Planning pages ({planning.join(", ")}) stay private too: they are for planning, never on the website, completed or not.</> : null}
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
            : <SubmitButton name="publish" pending="Starting…" className="btn btn-primary px-6 py-2.5 text-base" formAction={requestPublishAction.bind(null, packageId)}>Publish</SubmitButton>)
            : <p className="text-sm">Only the owner or deputy publishes.</p>}
          <p className="text-sm text-muted" data-testid="publish-summary" role={saving ? "status" : undefined}>
            {publishSummary({ saving, goingUp, comingOff, otherChanges, onWebsite, detailsChanged, chaptersChanged, frontPageChanged, chapterDrafts: drafts.length - courseDrafts.length, courseDrafts })}
          </p>
          {toMark.length && !saving && lead ? (
            <SubmitButton name="complete-all" pending="Marking…" className="btn btn-ghost btn-sm ml-auto" formAction={mark(toMark, "completed")}>Mark {toMark.length === 1 ? "1 website draft" : `${toMark.length} website drafts`} completed</SubmitButton>
          ) : null}
        </div>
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
