import Link from "next/link";
import { addonDef, can, COURSE_WEBSITE, PAST_EXAMS_FOLDER, statusOf, termFolder } from "@alembic/package-contract";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext, docLink } from "@/lib/course-section-data";
import { sectionHref, settingsHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { FoldSection } from "@/components/fold-section";
import { MarkDot } from "@/components/course-marks";
import { UploadAreaLabel } from "@/components/upload-area-label";
import { SubmitButton } from "../../../../submit-button";
import { RefreshWhile } from "../../publish/refresh-while";
import { addTermAction, setCurrentTermAction, startTermPageAction } from "../../course/actions";
import { Outcome, PublicNote, SectionHead, SectionMain, Unreachable } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * This semester (course-map-v3 §2; §5 redoes it in step 4): today's term pages, as they were on the overview's This
 * semester tab: the current term's pages and their starters, Add page, Past exams (public), New term, Make current.
 * Listed in the panel only while the course website is on.
 */
async function SemesterSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section semester");
  const { packageId } = await params;
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "semester"));
  if (!ctx) return <Unreachable />;
  const { site, docs, status, role } = ctx;
  const mayLead = can(role, "edit.course-files");
  const allTermDocs = site.current ? docs.filter((d) => d.startsWith(termFolder(site.current!))).sort() : [];
  const pastExamDocs = site.current ? allTermDocs.filter((d) => d.startsWith(`${termFolder(site.current!)}${PAST_EXAMS_FOLDER}/`)) : [];
  const termDocs = allTermDocs.filter((d) => !pastExamDocs.includes(d));
  const currentTerm = site.terms.find((t) => t.slug === site.current) ?? null;
  const missingStarters = (addonDef(COURSE_WEBSITE)?.starters ?? []).filter((x) => !termDocs.includes(`${termFolder(site.current ?? "")}${x.file}`));
  const pageName = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  const chip = (d: string, label = pageName(d)) => (
    <a key={d} className="part inline-flex items-center gap-1.5" href={docLink(packageId, d)}>
      <MarkDot mark={statusOf(status, d) === "completed" ? "completed" : statusOf(status, d) === "withdrawn" ? "withdrawn" : "draft"} />{label}
    </a>
  );
  sw.done();
  if (!site.on) {
    return (
      <SectionMain>
        <SectionHead title="This semester" lead="Pages for one semester (syllabus, schedule, announcements …) go here while the course website is on." />
        <Outcome message={message} />
        <p className="text-sm text-muted">The course website is off. {mayLead ? <>Turn it on in <Link prefetch={false} className="underline" href={settingsHref(packageId, "website")}>Settings → Website</Link>.</> : "The owner or deputy turns it on."}</p>
      </SectionMain>
    );
  }
  return (
    <SectionMain>
      <SectionHead title={currentTerm ? `This semester · ${currentTerm.title}` : "This semester"} lead="Anything for this term only: add any page here. Only the current term’s pages are on the website." />
      <PublicNote>These pages are on the website for the current term once completed and published.</PublicNote>
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      <section className="panel p-4" data-testid="this-semester">
        <FoldSection title={currentTerm ? <>Current term: {currentTerm.title}</> : "No current term yet"} count={termDocs.length ? (termDocs.length === 1 ? "1 page" : `${termDocs.length} pages`) : undefined} memory={`alembic.fold.${packageId}.term`} testId="term-section">
          <div className="flex flex-wrap items-center gap-3">
            {mayLead && site.terms.length > 1 ? (
              <form action={setCurrentTermAction.bind(null, packageId)} className="flex flex-wrap items-center gap-2 text-sm sm:ml-auto">
                <label className="sr-only" htmlFor="current-term">Current term</label>
                <select id="current-term" name="term" defaultValue={site.current ?? ""} className="input py-1">{site.terms.map((t) => <option key={t.slug} value={t.slug}>{t.title}</option>)}</select>
                <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Make current</SubmitButton>
              </form>
            ) : null}
          </div>
          {currentTerm && !termDocs.length && !missingStarters.length ? <p className="mt-3 text-sm text-muted" data-testid="term-empty">No pages for this term yet.</p> : null}
          {!currentTerm ? <p className="mt-3 text-sm text-muted" data-testid="term-empty">{!mayLead ? "No term yet." : site.terms.length > 1 ? "Make one of the terms current, or add one under New term." : "Add a term under New term to start its pages."}</p> : null}
          {termDocs.length || (currentTerm && missingStarters.length) ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
              {termDocs.map((d) => chip(d))}
              {currentTerm ? missingStarters.map((x) => (
                <form key={x.id} action={startTermPageAction.bind(null, packageId, "term", x.id, null)}>
                  <SubmitButton className="part part-missing" pending={`Starting ${x.label}…`}>{`Start ${x.label.toLowerCase()}`}</SubmitButton>
                </form>
              )) : null}
            </div>
          ) : null}
          {currentTerm ? (
            <form action={startTermPageAction.bind(null, packageId, "term", null)} className="mt-3 flex flex-wrap gap-2 text-sm">
              <input name="name" required maxLength={100} placeholder="Another page, e.g. Lab safety" aria-label="Name of another page for this term" className="input min-w-0 flex-1" />
              <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…">✎ Add page</SubmitButton>
            </form>
          ) : null}
          {mayLead ? (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted">New term</summary>
              <form action={addTermAction.bind(null, packageId, site.current)} className="mt-2 flex flex-wrap items-center gap-2">
                <input name="title" required maxLength={100} placeholder="Spring 2027" aria-label="Name of the new term" className="input" />
                {currentTerm ? <label className="flex items-center gap-1"><input type="checkbox" name="copy" defaultChecked /> start from {currentTerm.title}’s pages</label> : null}
                <label className="flex items-center gap-1"><input type="checkbox" name="current" defaultChecked /> make it current</label>
                <SubmitButton className="btn btn-ghost btn-sm" pending="Adding…">Add term</SubmitButton>
              </form>
            </details>
          ) : null}
        </FoldSection>
        <div className="mt-4 border-t border-edge-soft pt-3 text-sm">
          <FoldSection title={<>Past exams (public) <span className="text-xs font-normal text-muted">on the website for students to review</span></>} count={pastExamDocs.length ? (pastExamDocs.length === 1 ? "1 page" : `${pastExamDocs.length} pages`) : undefined} memory={`alembic.fold.${packageId}.past-exams`} testId="past-exams-section">
            <UploadAreaLabel variant="public" testId="past-exams-public" className="mt-1" />
            <p className="mt-1 text-xs text-muted">Exams you’re preparing, and answer keys, are private: they’re under <Link prefetch={false} className="underline" href={sectionHref(packageId, "private/exams")}>Private → Exams</Link>, never published.</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {pastExamDocs.map((d) => chip(d))}
              {currentTerm ? (
                <form action={startTermPageAction.bind(null, packageId, "past-exams", null)} className="flex flex-wrap gap-2">
                  <input name="name" required maxLength={100} placeholder="Midterm 1 (2025)" aria-label="Name of the past exam page" className="input min-w-0 py-1" />
                  <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…">Add past exam</SubmitButton>
                </form>
              ) : null}
            </div>
          </FoldSection>
        </div>
      </section>
    </SectionMain>
  );
}

export default async function SemesterSection(props: Parameters<typeof SemesterSectionInner>[0]) {
  try {
    return await SemesterSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
