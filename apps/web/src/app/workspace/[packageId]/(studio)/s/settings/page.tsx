import { can, pagesOfKind, statusOf } from "@alembic/package-contract";
import { detailFields, HANDOUT_LIMITS } from "@alembic/package-ops";
import { chapterKinds, frontPageChoice } from "@alembic/package-ops/front-page";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { carrierThemes } from "@/lib/carrier-themes";
import { themeOutcomeLine } from "@/lib/theme-outcome";
import { DETAILS_SAVE_HINT, detailsOutcomeLine } from "@/lib/details-outcome";
import { FRONT_PAGE_AFTER_PUBLISH, frontPageOutcomeLine } from "@/lib/front-page-outcome";
import { lastHandout, openHandout } from "@/lib/handout";
import { SubmitButton } from "../../../../submit-button";
import { RefreshWhile } from "../../publish/refresh-while";
import { applyThemeAction, frontPagePreviewAction, saveCourseDetailsAction, saveFrontPageAction, setCourseWebsiteAction, setEditReturnsToDraftAction } from "../../course/actions";
import { takeBackAction } from "../../course/handout-actions";
import { CourseDetailsForm } from "../../course/course-details-form";
import { ThemeDefaults, type ThemeKind } from "../../course/theme-defaults";
import { FrontPagePanel } from "../../course/front-page-panel";
import { HandoutPanel } from "../../course/handout-panel";
import { plainKindsLine, websiteThemeLine } from "../../course/plain-kinds";
import { Outcome, SectionHead, SectionMain, Unreachable } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * Settings (course-map-v3 §2). Step 2a: today's Course options, unchanged (course details, an edit returns a page to
 * draft, themes, front page, semester pages) and Work on it on your computer, moved here from the overview's tool
 * panels; step 2b builds Settings' own page (Details & licence, Look, Website, Editing, On your computer).
 */
async function SettingsSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section settings");
  const { packageId } = await params;
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "settings"));
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const { role, admin, user, def, settings, docs, status, details, editReturnsToDraft, site } = ctx;
  const mayLead = can(role, "edit.course-files");
  // The course's theme per kind of page (owner 2026-11-26): the kinds are its type's, the themes the installed editors'.
  const themeKinds: ThemeKind[] = mayLead && def ? await (async () => {
    const themes = await carrierThemes().catch(() => null);
    if (!themes) return [];
    // A plain kind (contract draft 16, owner 2026-12-04) is shown plain: no theme is offered for it.
    return def.documents.filter((d) => d.who !== "fixed" && (d.look ?? "themed") === "themed").map((d) => {
      const pages = pagesOfKind(def, d.id, docs);
      return {
        id: d.id, label: d.label, pages: pages.length, completed: pages.filter((p) => statusOf(status, p) === "completed").length,
        current: settings.options?.themes?.[d.id] ?? null, themes: themes[d.format].themes, fallback: themes[d.format].fallback,
        apply: applyThemeAction.bind(null, packageId, d.id),
      };
    });
  })() : [];
  sw.mark("themes");
  const plainKinds = mayLead && def ? def.documents.filter((d) => d.who !== "fixed" && d.look === "plain").map((d) => d.label) : [];
  const websiteKind = def?.website?.theme ? def.documents.find((d) => d.id === def.website!.theme) : undefined;
  const websiteFollowers = mayLead && def && websiteKind ? def.documents.filter((d) => d.who !== "fixed" && d.look === "front").map((d) => d.label) : [];
  const lastOf = (key: string) => mayLead && admin
    ? admin.from("write_queue").select("status, result, last_error, finished_at").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user.id).like("idem_key", key).order("created_at", { ascending: false }).limit(1).maybeSingle()
    : Promise.resolve({ data: null });
  const detailRows = mayLead ? detailFields(def, details) : [];
  const [{ data: themeRow }, { data: detailsRow }, { data: frontRow }, { data: liveRows }] = await Promise.all([
    lastOf("courseop:theme:%"), detailRows.length ? lastOf("courseop:details:%") : Promise.resolve({ data: null }), def ? lastOf("courseop:frontpage:%") : Promise.resolve({ data: null }),
    mayLead && def ? ctx.supabase.from("published_files").select("path").eq("package_id", packageId) : Promise.resolve({ data: null }),
  ]);
  sw.mark("outcomes");
  const themeOutcome = themeOutcomeLine(themeRow as { status: string; result: unknown; last_error: string | null; finished_at: string | null } | null);
  const detailsOutcome = detailsOutcomeLine(detailsRow as { status: string; result: unknown; finished_at: string | null } | null);
  const frontOutcome = frontPageOutcomeLine(frontRow as { status: string; result: unknown; finished_at: string | null } | null);
  // The website's front page (owner 2026-11-28): the choice as stored, the type's kinds of page, the About page's state.
  const live = new Set(((liveRows ?? []) as Array<{ path: string }>).map((r) => r.path));
  const frontKinds = chapterKinds(def);
  const aboutPath = def ? (def.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? def.documents.find((d) => d.id === (e as { doc?: string }).doc) : undefined))
    .find((d) => d && d.scope === "site" && d.website !== false)?.path : undefined;
  const aboutReady = !aboutPath || live.has(aboutPath) || (docs.includes(aboutPath) && statusOf(status, aboutPath) === "completed");
  // Hand to my computer and back (design §7.5 b): the owner's only.
  const handout = role === "owner" ? await openHandout(packageId).catch(() => null) : null;
  const lastOut = role === "owner" && !handout ? await lastHandout(packageId).catch(() => null) : null;
  sw.done();
  return (
    <SectionMain>
      <SectionHead title="Settings" lead="How the course is described, looks and behaves: everything about the course that isn’t a page." />
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      {mayLead ? (
        <div id="course-options" className="panel scroll-mt-20 p-4 text-sm" data-testid="course-options">
          <h2 className="text-base font-medium">Course options</h2>
          {detailRows.length ? (
            <section className="mt-3 scroll-mt-20 text-sm" id="course-details" aria-labelledby="course-details-h" data-testid="course-details">
              <h3 id="course-details-h" className="font-medium">Course details</h3>
              <p className="text-muted">What the course says about itself: Discover lists it with these, and the course’s public page and its website show them.</p>
              <CourseDetailsForm fields={detailRows} save={saveCourseDetailsAction.bind(null, packageId)} hint={DETAILS_SAVE_HINT} />
              {detailsOutcome ? <p className={`mt-2 ${detailsOutcome.tone}`} role="status" data-testid="details-outcome">{detailsOutcome.text}</p> : null}
            </section>
          ) : null}
          <form action={setEditReturnsToDraftAction.bind(null, packageId, !editReturnsToDraft)} className={`mt-3 text-sm${detailRows.length ? " border-t border-edge-soft pt-3" : ""}`}>
            <p>{editReturnsToDraft
              ? "On: editing a completed page makes it a draft again, so an edit goes public only after someone marks it completed."
              : "Off: an edit to a completed page goes public at the next Publish."}</p>
            <SubmitButton className="btn btn-ghost btn-sm mt-2" pending="Saving…">{editReturnsToDraft ? "Turn off" : "Make an edit return a completed page to draft"}</SubmitButton>
          </form>
          {themeKinds.length ? (
            <section id="page-themes" className="mt-4 scroll-mt-20 border-t border-edge-soft pt-3 text-sm" aria-labelledby="page-themes-h">
              <h3 id="page-themes-h" className="font-medium">Themes</h3>
              <p className="text-muted">One theme for every page of a kind. Apply puts it in each of those pages, also pages that chose their own, as one change; new pages of that kind start with it. A theme changed inside one page changes only that page.</p>
              <ThemeDefaults kinds={themeKinds} editReturnsToDraft={editReturnsToDraft} />
              {websiteKind ? <p className="mt-2 text-muted" data-testid="website-theme">{websiteThemeLine(websiteKind.label, websiteFollowers)}</p> : null}
              {plainKinds.length ? <p className="mt-2 text-muted" data-testid="plain-kinds">{plainKindsLine(plainKinds)}</p> : null}
              {themeOutcome ? <p className={`mt-2 ${themeOutcome.tone}`} role="status" data-testid="theme-outcome">{themeOutcome.text}</p> : null}
            </section>
          ) : null}
          {def ? (
            <section id="front-page" className="mt-4 scroll-mt-20 border-t border-edge-soft pt-3 text-sm" aria-labelledby="front-page-h" data-testid="front-page">
              <h3 id="front-page-h" className="font-medium">Front page</h3>
              <p className="text-muted">The first page of the course’s website. Every website made with Alembic ends with a small “Made with Alembic” line.</p>
              <FrontPagePanel initial={frontPageChoice(def, settings.options?.frontPage)} kinds={frontKinds} aboutReady={aboutReady}
                save={saveFrontPageAction.bind(null, packageId)} loadFacts={frontPagePreviewAction.bind(null, packageId)} hint={FRONT_PAGE_AFTER_PUBLISH} />
              {frontOutcome ? <p className={`mt-2 ${frontOutcome.tone}`} role="status" data-testid="front-page-outcome">{frontOutcome.text}</p> : null}
            </section>
          ) : null}
          <form action={setCourseWebsiteAction.bind(null, packageId, !site.on)} className="mt-4 border-t border-edge-soft pt-3 text-sm">
            <p>{site.on ? "Semester pages are on: a home page, this semester's pages and a private Exams folder." : "Semester pages: a home page you arrange, a place for this semester's pages (syllabus, schedule, announcements …) and a private Exams folder, alongside the chapters on the website."}</p>
            <SubmitButton className="btn btn-ghost btn-sm mt-2" pending="Saving…">{site.on ? "Turn off semester pages" : "Turn on semester pages"}</SubmitButton>
          </form>
        </div>
      ) : <p className="text-sm text-muted" data-testid="settings-not-yours">The owner or deputy changes the course’s settings.</p>}
      {role === "owner" ? (
        <section id="on-my-computer" className="panel mt-6 scroll-mt-20 p-4" aria-label="Work on it on your computer" data-testid="on-my-computer">
          <HandoutPanel packageId={packageId} out={handout ? { at: handout.at, returning: handout.state === "returning" } : null}
            lateOk={lastOut?.state === "taken-back" || lastOut?.state === "back" ? lastOut.state : null} maxBytes={HANDOUT_LIMITS.zipBytes} maxLabel="100 MB"
            takeBack={takeBackAction.bind(null, packageId)} />
        </section>
      ) : null}
    </SectionMain>
  );
}

export default async function SettingsSection(props: Parameters<typeof SettingsSectionInner>[0]) {
  try {
    return await SettingsSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
