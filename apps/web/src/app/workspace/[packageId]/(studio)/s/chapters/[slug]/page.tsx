import { notFound } from "next/navigation";
import Link from "next/link";
import { can, isPage, pageKindOf, statusOf } from "@alembic/package-contract";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { panelModel } from "@/lib/course-panel";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { blobsAt } from "@/lib/course-v3";
import { untouchedStarters } from "@/lib/untouched-starters";
import { SubmitButton } from "../../../../../submit-button";
import { RefreshWhile } from "../../../publish/refresh-while";
import { startPartsAction } from "../../../course/actions";
import { Outcome, PageRow, PublicNote, RowList, SectionHead, SectionMain, Unreachable } from "../../section-ui";

export const dynamic = "force-dynamic";

/**
 * A chapter (course-map-v3 §2): the pages its course type expects, each with its mark (a missing one "not started",
 * with Start), "Start every missing page", then the chapter's extra pages from before (published as before; no new
 * ones are offered). The pages' names and kinds are the course type's.
 */
async function ChapterSectionInner({ params, searchParams }: { params: Promise<{ packageId: string; slug: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section chapter");
  const { packageId, slug: raw } = await params;
  const { m: message } = await searchParams;
  const slug = decodeURIComponent(raw);
  const ctx = await courseContext(packageId, sectionHref(packageId, "chapters", slug));
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const model = panelModel(ctx.outline);
  const k = model.chapters.findIndex((c) => c.slug === slug);
  if (k < 0) notFound();
  const ch = model.chapters[k]!;
  const { def, role } = ctx;
  const mayStart = can(role, "edit.materials");
  const missing = ch.rows.filter((r) => r.mark === "missing" && r.part);
  // Drafts still exactly their starter text (the same mechanical test as Publish): said as "starter text only".
  const drafts = ch.rows.filter((r) => r.mark === "draft" && !r.planning && isPage(r.path) && statusOf(ctx.status, r.path) === "draft").map((r) => r.path);
  const fresh = ctx.repo && drafts.length
    ? await untouchedStarters(ctx.repo.client, { owner: ctx.repo.owner, repo: ctx.repo.name }, ctx.settings, await blobsAt(ctx.repo.client, { owner: ctx.repo.owner, repo: ctx.repo.name }, ctx.head), drafts)
      .catch((e) => { if (githubBusy(e)) throw e; return new Set<string>(); })
    : new Set<string>();
  sw.mark("starters");
  const groups = new Map((def?.groups ?? []).map((g) => [g.id, g.label]));
  const what = (path: string, planning?: boolean, extra?: boolean) => {
    const kind = def ? pageKindOf(def, path) : undefined;
    return [kind ? groups.get(kind.group) : undefined, extra ? "published as before" : planning ? null : "on the website when completed", fresh.has(path) ? "starter text only" : null]
      .filter(Boolean).join(" · ") || undefined;
  };
  const prev = model.chapters[k - 1];
  const next = model.chapters[k + 1];
  sw.done();
  return (
    <SectionMain>
      <p className="mb-1 text-sm text-muted"><Link prefetch={false} className="hover:text-accent" href={sectionHref(packageId, "chapters")}>{model.unitsLabel}</Link> › {k + 1}</p>
      <SectionHead title={`${k + 1} · ${ch.title}`} lead={`${ch.done} of ${ch.total} completed. The pages every chapter has, set by your course type; one not started yet can be started here.`} />
      <PublicNote>These pages are in your course’s public copy once completed and published; those marked “public, not listed” are kept out of the website’s menus.</PublicNote>
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      <RowList testId="chapter-pages">
        {ch.rows.map((r) => (
          <PageRow key={r.path} packageId={packageId} row={r} what={what(r.path, r.planning, r.extra)}
            start={r.part && mayStart ? (
              <form action={startPartsAction.bind(null, packageId, slug, r.part)}>
                <SubmitButton className="btn btn-primary btn-sm pointer-coarse:min-h-11" pending={`Starting ${r.label}…`}>Start</SubmitButton>
              </form>
            ) : null} />
        ))}
      </RowList>
      {missing.length > 1 && mayStart ? (
        <form action={startPartsAction.bind(null, packageId, slug, "all")} className="mt-4" data-testid="start-every-missing">
          <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Starting…">{`Start every missing page (${missing.length})`}</SubmitButton>
        </form>
      ) : null}
      <nav className="mt-8 flex flex-wrap justify-between gap-3 text-sm" aria-label={`Other ${model.unitsLabel.toLowerCase()}`}>
        {prev ? <Link prefetch={false} className="link-action" href={sectionHref(packageId, "chapters", prev.slug)}>← {k} · {prev.title}</Link> : <span />}
        {next ? <Link prefetch={false} className="link-action" href={sectionHref(packageId, "chapters", next.slug)}>{k + 2} · {next.title} →</Link> : null}
      </nav>
    </SectionMain>
  );
}

export default async function ChapterSection(props: Parameters<typeof ChapterSectionInner>[0]) {
  try {
    return await ChapterSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
