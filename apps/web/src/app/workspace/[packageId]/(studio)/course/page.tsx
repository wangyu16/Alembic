import Link from "next/link";
import { redirect } from "next/navigation";
import { can, isPage, WorkingManifestV3Schema } from "@alembic/package-contract";
import { publishPlan } from "@alembic/package-ops";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { panelModel } from "@/lib/course-panel";
import { legacyOverviewTarget, sectionHref, settingsHref, settingsReturnHref, settingsTabOf } from "@/lib/course-sections";
import { blobsAt } from "@/lib/course-v3";
import { siteView } from "@/lib/publish-view";
import { LocalTime } from "@/lib/local-time";
import { pageName as readyName } from "@/lib/page-name";
import { needsYouCount, type NeedForCount } from "@/lib/needs-you-cards";
import { detailFields } from "@alembic/package-ops";
import { stopwatch } from "@/lib/slow-log";
import { SubmitButton } from "../../../submit-button";
import { RefreshWhile } from "../publish/refresh-while";
import { answerItemAction, markBroughtInReadyAction } from "../needs-you/actions";
import { RuleBanner, Unreachable } from "../s/section-ui";
import { LegacyHashRedirect } from "./legacy-redirect";
import { CourseSettings } from "./course-settings";

export const dynamic = "force-dynamic";

/** What the person is in this course, and what that lets them do (RC.24). */
const ROLE_LINE: Record<string, string> = {
  owner: "You own this course: you edit it, mark pages completed, publish it and choose who works on it.",
  deputy: "You are this course's deputy: you edit it, mark pages completed and publish it.",
  "co-author": "You are a co-author: you edit the course and mark pages completed; the owner or deputy publishes.",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The course home (course-map-v3 §2, step 2a): only the course's status. The website (published when, what changed
 * since), Publish…, completion (completed must-have pages ÷ all must-have pages), what waits in Needs you, and the rule.
 * Everything else is in the panel's sections; nothing here repeats it. Below the cards, the course's Settings (owner
 * 2026-12-06, "Settings joins the course name": `?tab=`, `#settings`; their own Suspense, so the cards never wait on a
 * tab's reads). The old overview's addresses go on to the section, or the Settings tab, that holds what they named.
 */
async function CourseHomeInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; lo?: string; o?: string; c?: string; tab?: string }> }) {
  const sw = stopwatch("course home");
  const { packageId } = await params;
  const { m: message, lo: leftOutDetails, o: openOptions, c: openChapters, tab: rawTab } = await searchParams;
  // `?o=1` (Course options open: Settings now) and `?c=1` (Chapters open): the old overview's addresses.
  const old = legacyOverviewTarget("", { o: openOptions, c: openChapters });
  if (old) redirect("settings" in old ? settingsReturnHref(packageId, old.settings, undefined, message)
    : `${sectionHref(packageId, old.section)}${message ? `?m=${encodeURIComponent(message)}` : ""}`);
  const tab = settingsTabOf(rawTab);
  // A Settings action came back here (`?tab=…&m=…#settings`): its outcome shows in Settings, near the controls (UI-3).
  const inSettings = rawTab !== undefined;
  const ctx = await courseContext(packageId, rawTab !== undefined ? settingsHref(packageId, tab) : `/workspace/${packageId}/course`);
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const { supabase, role, user } = ctx;
  const [{ data: runRows }, { data: reqRows }, { data: needs }, { data: publishedRows }, { data: offerRow }] = await Promise.all([
    supabase.from("publish_runs").select("status, results").eq("package_id", packageId).in("status", ["committed", "site-built", "site-failed"]).order("committed_at", { ascending: false }).limit(1),
    supabase.from("publish_requests").select("finished_at").eq("package_id", packageId).eq("status", "done").order("created_at", { ascending: false }).limit(1),
    supabase.from("needs_you").select("addressed_to, payload, answer").eq("package_id", packageId).in("state", ["waiting", "shown"]),
    supabase.from("published_files").select("path, blob_sha, source_blob, unit").eq("package_id", packageId),
    // The bring-in suggestion, while it is open (raised by Alembic when the course arrived).
    supabase.from("needs_you").select("id, payload").eq("package_id", packageId).eq("kind", "suggestion").eq("origin", "platform")
      .eq("dedupe_key", "bring-in:ready").in("state", ["waiting", "shown"]).limit(1).maybeSingle(),
  ]);
  sw.mark("runs");
  const siteState = siteView(runRows?.[0] as { status: string; results: unknown } | undefined);
  const lastPublished = (reqRows?.[0] as { finished_at: string | null } | undefined)?.finished_at ?? null;
  const waiting = needsYouCount((needs ?? []) as NeedForCount[], user.id);
  // What changed since the last Publish: the pages the next Publish would put up or take off (the Publish job's own
  // rule, package-ops' publishPlan; the Publish page lists them, with links into Private checked there).
  let since: { up: number; off: number } | null = null;
  const parsed = WorkingManifestV3Schema.safeParse(ctx.manifest);
  if (parsed.success && ctx.def && ctx.repo) {
    try {
      const blobs = await blobsAt(ctx.repo.client, { owner: ctx.repo.owner, repo: ctx.repo.name }, ctx.head);
      const published = new Map(((publishedRows ?? []) as Array<{ path: string; blob_sha: string; source_blob: string | null; unit: string }>).map((r) => [r.path, { unit: r.unit, blobSha: r.blob_sha, sourceBlob: r.source_blob }]));
      const plan = publishPlan({ manifest: parsed.data, working: blobs, published }).filter((x) => isPage(x.path));
      since = { up: plan.filter((x) => x.fate === "up").length, off: plan.filter((x) => x.fate === "leaves").length };
    } catch (e) {
      if (githubBusy(e)) throw e;
      since = null;
    }
  }
  sw.mark("plan");
  const { completion } = panelModel(ctx.outline);
  const pct = completion.total ? Math.round((completion.done / completion.total) * 100) : 0;
  const offerPaths = (offerRow?.payload as { paths?: unknown } | null)?.paths;
  const readyOffer = offerRow && Array.isArray(offerPaths) && offerPaths.length
    ? { id: offerRow.id as string, count: offerPaths.length, names: (offerPaths as unknown[]).filter((p): p is string => typeof p === "string").slice(0, 6).map((p) => readyName(p)) }
    : null;
  const mayLead = can(role, "edit.course-files");
  const detailRows = mayLead ? detailFields(ctx.def, ctx.details) : [];
  const canPublish = can(role, "publish.later");
  sw.done();
  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
      <LegacyHashRedirect packageId={packageId} message={message} hasTab={inSettings} />
      <p className="studio-hide text-sm text-muted"><Link href="/workspace">← Your courses</Link></p>
      <h1 className="page-title min-w-0">{ctx.title}</h1>
      <p className="mt-1 text-sm text-muted" data-testid="role">{ROLE_LINE[role as string] ?? ""}</p>
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      {message && !inSettings ? (
        <div className="notice mt-4" role="status">
          <p>{message}</p>
          {/* What a course brought in left out: in words above, the files and why only here (G9 re-check). */}
          {leftOutDetails ? (
            <details className="mt-1 text-sm" data-testid="left-out-details">
              <summary className="cursor-pointer">Which files, and why</summary>
              <ul className="mt-1 list-disc pl-5 text-muted">{leftOutDetails.split("\n").slice(0, 51).map((l, k) => <li key={k} className="break-all">{l}</li>)}</ul>
            </details>
          ) : null}
        </div>
      ) : null}
      {/* A course brought in from a computer (design §7.5a): the pages it had marked completed, offered, never applied. */}
      {readyOffer && mayLead ? (
        <form action={answerItemAction} className="notice mt-4 flex flex-wrap items-center gap-3" data-testid="bring-in-ready">
          <input type="hidden" name="packageId" value={packageId} />
          <input type="hidden" name="id" value={readyOffer.id} />
          <span>{readyOffer.count} {readyOffer.count === 1 ? "page was" : "pages were"} marked ready on the computer ({readyOffer.names.join(", ")}{readyOffer.count > readyOffer.names.length ? ", …" : ""}): mark {readyOffer.count === 1 ? "it" : "them"} completed?</span>
          <SubmitButton name="mark" className="btn btn-primary btn-sm" pending="Marking…" formAction={markBroughtInReadyAction.bind(null, packageId, readyOffer.id)}>Mark {readyOffer.count === 1 ? "it" : "them"} completed</SubmitButton>
          <SubmitButton name="not-now" className="underline text-sm" title="They stay drafts; you can mark pages completed one by one." pending="Saving…">Not now</SubmitButton>
        </form>
      ) : null}
      {detailRows.length && detailRows.every((f) => !f.value.trim()) ? (
        <p className="mt-3 text-sm text-muted" data-testid="details-empty">
          This course has no details yet ({detailRows.map((f) => f.label.toLowerCase()).join(", ")}), so Discover lists it without them.{" "}
          <Link prefetch={false} className="link-action" href={settingsHref(packageId, "details")}>Fill them in under Settings</Link>.
        </p>
      ) : null}
      <div className="mt-6">
        <RuleBanner privateHref={sectionHref(packageId, "private")}>
          Completed pages go to your course’s public copy when you Publish, listed on the website or not; drafts wait until then.
        </RuleBanner>
      </div>
      <section className="grid gap-3 sm:grid-cols-3" data-testid="course-status">
        <div className="panel p-4" data-testid="home-website">
          <p className="text-xs uppercase tracking-wide text-muted">Website</p>
          {siteState.kind === "live" ? <p className="mt-1 text-sm text-ink">On the web: <a className="link-action" href={siteState.url} target="_blank" rel="noreferrer">open the website</a></p>
            : siteState.kind === "building" ? <p className="mt-1 text-sm text-ink">Being updated…</p>
            : siteState.kind === "failed" ? <p className="mt-1 text-sm text-warn">The last update didn’t finish.</p>
            : <p className="mt-1 text-sm text-muted">Not published yet.</p>}
          {lastPublished ? <p className="mt-1 text-xs text-muted">Published <LocalTime at={lastPublished} /></p> : null}
          {since ? (
            <p className="mt-1 text-xs text-muted" data-testid="home-since">
              {since.up || since.off
                ? `Since then: ${[since.up ? `${plural(since.up, "page goes", "pages go")} up` : null, since.off ? `${plural(since.off, "page comes", "pages come")} off` : null].filter(Boolean).join(", ")} at the next Publish.`
                : lastPublished ? "Nothing new to publish." : "Mark pages completed, then Publish."}
            </p>
          ) : null}
          <Link prefetch={false} className={`btn ${canPublish ? "btn-primary" : "btn-ghost"} btn-sm mt-2`} href={`/workspace/${packageId}/publish`}>Publish…</Link>
        </div>
        <div className="panel p-4" data-testid="home-completion">
          <p className="text-xs uppercase tracking-wide text-muted">Pages completed</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{completion.done}<span className="text-base font-normal text-muted"> of {completion.total}</span></p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated" aria-hidden><div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} /></div>
          <p className="mt-2 text-xs text-muted">The pages your course type expects, completed of all of them.</p>
        </div>
        <div className="panel p-4" data-testid="home-needs-you">
          <p className="text-xs uppercase tracking-wide text-muted">Waiting for you</p>
          <p className="mt-1 text-sm text-ink">{waiting ? `${plural(waiting, "question or decision", "questions and decisions")} in Needs you` : "Nothing waits for you."}</p>
          {waiting ? <Link prefetch={false} className="btn btn-ghost btn-sm mt-2" href={`/workspace/${packageId}/needs-you?at=course`}>Open Needs you</Link> : null}
        </div>
      </section>
      <CourseSettings ctx={ctx} packageId={packageId} tab={tab} message={inSettings ? message : undefined} />
    </main>
  );
}

/** A GitHub rate limit shows as a calm page, not an error (RC.12). */
export default async function CourseHomeV3(props: Parameters<typeof CourseHomeInner>[0]) {
  try {
    return await CourseHomeInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={"/workspace"} />;
  }
}
