import { randomUUID } from "node:crypto";
import { can, COURSE_PAGE_TITLE_MAX, pageKindOf } from "@alembic/package-contract";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { panelModel } from "@/lib/course-panel";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { SubmitButton } from "../../../../submit-button";
import { RefreshWhile } from "../../publish/refresh-while";
import { addCoursePageAction, startSiteDocAction } from "../../course/actions";
import { CoursePageControls } from "../../course/course-page-controls";
import { Outcome, PageRow, PublicNote, RowList, SectionHead, SectionMain, Unreachable } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * Course (course-map-v3 §2): the pages about the whole course. The course type's course-wide documents are always
 * listed (a missing one "not started", with Start); then the course's own pages (owner 2026-12-06: any title, added
 * here, renamed, put in order and removed by the owner or deputy), then any other course-wide file. What each is comes
 * from the course type (its group's name) and its place (on the website, or public, not listed).
 */
async function CourseSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section course");
  const { packageId } = await params;
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "course"));
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const { def, role } = ctx;
  const rows = panelModel(ctx.outline).course;
  const groups = new Map((def?.groups ?? []).map((g) => [g.id, g.label]));
  const what = (path: string, planning?: boolean) => {
    const kind = def ? pageKindOf(def, path) : undefined;
    const group = kind && kind.scope === "site" ? groups.get(kind.group) : undefined;
    return [group, planning ? null : "on the website when completed"].filter(Boolean).join(" · ") || undefined;
  };
  // Start a missing one: a lead's kind only for the owner or deputy, a fixed kind never (as before on the overview).
  const mayStart = (doc: string) => {
    const d = def?.documents.find((x) => x.id === doc);
    if (!d || d.who === "fixed") return false;
    return d.who === "lead" ? can(role, "edit.course-files") : can(role, "edit.materials");
  };
  const missing = rows.filter((r) => r.mark === "missing" && r.doc && mayStart(r.doc));
  const lead = can(role, "edit.course-files");
  const own = rows.filter((r) => r.own);
  const nonce = randomUUID();
  sw.done();
  return (
    <SectionMain>
      <SectionHead title="Course" lead="Pages about the whole course rather than one chapter. The ones your course type expects are always listed; a page not started yet can be started here." />
      <PublicNote>Every page here is in your course’s public copy once it is completed and published. Pages marked “public, not listed” are published but kept out of the website’s menus, so other teachers can adapt the course.</PublicNote>
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      {rows.length ? (
        <RowList testId="course-pages">
          {rows.map((r) => (
            <PageRow key={r.path} packageId={packageId} row={r} what={r.own ? "your own page · on the website when completed" : what(r.path, r.planning)}
              extra={r.own && lead ? (() => { const k = own.indexOf(r); return <CoursePageControls packageId={packageId} path={r.path} title={r.label} prev={own[k - 1]?.path ?? null} next={own[k + 1]?.path ?? null} nonce={nonce} busy={ctx.queued} />; })() : undefined}
              start={r.doc && mayStart(r.doc) ? (
                <form action={startSiteDocAction.bind(null, packageId, r.doc)}>
                  <SubmitButton className="btn btn-primary btn-sm pointer-coarse:min-h-11" pending="Starting…">Start</SubmitButton>
                </form>
              ) : <span className="text-xs text-muted">The owner or deputy starts it.</span>} />
          ))}
        </RowList>
      ) : <p className="text-sm text-muted" data-testid="course-wide-empty">No course-wide pages yet.</p>}
      <span id="own-pages" className="sr-only" />
      <section id="add" className="mt-6 scroll-mt-20" aria-labelledby="add-course-page">
        <h2 id="add-course-page" className="font-medium">✎ Add a course page</h2>
        {missing.length ? (
          <div className="mt-2 flex flex-wrap gap-2" data-testid="course-wide-missing">
            {missing.map((r) => (
              <form key={r.doc} action={startSiteDocAction.bind(null, packageId, r.doc!)}>
                <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Starting…">{`Start ${r.label}`}</SubmitButton>
              </form>
            ))}
          </div>
        ) : null}
        {lead ? (
          <form action={addCoursePageAction.bind(null, packageId, nonce)} className="mt-2 flex flex-wrap items-end gap-2" data-testid="add-course-page-form">
            <label className="min-w-0 flex-1 basis-64 text-sm text-muted">
              A page of your own about the whole course, with any title. It starts as a draft and is listed after the pages above.
              <input name="title" required maxLength={COURSE_PAGE_TITLE_MAX} className="input mt-1 w-full font-normal pointer-coarse:min-h-11" placeholder="e.g. Lab safety" />
            </label>
            <SubmitButton className="btn btn-primary pointer-coarse:min-h-11" pending="Adding…">Add</SubmitButton>
          </form>
        ) : (
          <p className="mt-1 text-sm text-muted" data-testid="course-page-lead-only">The owner or deputy adds pages here.</p>
        )}
      </section>
    </SectionMain>
  );
}

export default async function CourseSection(props: Parameters<typeof CourseSectionInner>[0]) {
  try {
    return await CourseSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
