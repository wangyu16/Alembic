import Link from "next/link";
import { Suspense } from "react";
import { can, HOME_PAGE, pagesOfKind, statusOf } from "@alembic/package-contract";
import { detailFields, HANDOUT_LIMITS, licenceLabelOf } from "@alembic/package-ops";
import { chapterKinds, frontPageChoice } from "@alembic/package-ops/front-page";
import { githubBusy } from "@/lib/github-busy";
import { docLink, type CourseContext } from "@/lib/course-section-data";
import { sectionHref, settingsHref, SETTINGS_TABS, type SettingsTab } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { carrierThemes } from "@/lib/carrier-themes";
import { themeOutcomeLine } from "@/lib/theme-outcome";
import { DETAILS_SAVE_HINT, detailsOutcomeLine } from "@/lib/details-outcome";
import { FRONT_PAGE_AFTER_PUBLISH, frontPageOutcomeLine } from "@/lib/front-page-outcome";
import { LICENCE_AFTER_PUBLISH, licenceChoices, licenceOutcomeLine, titleOutcomeLine } from "@/lib/settings-view";
import { lastHandout, openHandout } from "@/lib/handout";
import { SubmitButton } from "../../../submit-button";
import {
  applyThemeAction, frontPagePreviewAction, renameCourseAction, saveCourseDetailsAction, saveFrontPageAction, setCourseWebsiteAction,
  setEditReturnsToDraftAction, setLicenseAction,
} from "./actions";
import { takeBackAction } from "./handout-actions";
import { CourseDetailsForm } from "./course-details-form";
import { DerivedDetails } from "./derived-details";
import { derivedDetailViews, publicDetailsFrom, type DerivedDetailView } from "@/lib/derived-details-view";
import { textAtCommit } from "@/lib/course-v3";
import { derivedDetails } from "@alembic/package-contract";
import { ThemeDefaults, type ThemeKind } from "./theme-defaults";
import { FrontPagePanel } from "./front-page-panel";
import { HandoutPanel } from "./handout-panel";
import { plainKindsLine, websiteThemeLine } from "./plain-kinds";
import { Outcome } from "../s/section-ui";

type OutcomeRow = { status: string; result: unknown; last_error?: string | null; finished_at: string | null } | null;

const LEAD = "How the course is described, looks and behaves: everything about the course that isn’t a page.";

/**
 * Settings, on the course home below its cards (course-map-v3 §2; owner 2026-12-06, "Settings joins the course name"):
 * everything about the course that isn't a page, in five tabs: Details & licence (title, the type's details, the
 * licence: the owner's), Look (page themes, the website's front page), Website (semester pages), Editing (an edit
 * returns a completed page to draft), On your computer (hand it out and back). One tab at a time (`?tab=`); an old
 * anchor (`#front-page` …) opens its tab (legacy-redirect). The heading, the tabs and the outcome line show at once;
 * only the open tab's data is read, in a Suspense of its own, so the home's cards never wait on it.
 */
export function CourseSettings({ ctx, packageId, tab, message }: { ctx: CourseContext; packageId: string; tab: SettingsTab; message?: string }) {
  return (
    <section id="settings" className="mt-8 scroll-mt-20" aria-labelledby="settings-h" data-testid="settings">
      <h2 id="settings-h" className="text-lg font-semibold text-ink">Settings</h2>
      <p className="mt-1 max-w-prose text-sm text-muted">{LEAD}</p>
      <nav aria-label="Settings" className="mb-4 mt-3 flex flex-wrap gap-1 border-b border-edge" data-testid="settings-tabs">
        {SETTINGS_TABS.map((t) => (
          <Link key={t.id} prefetch={false} scroll={false} href={settingsHref(packageId, t.id)} aria-current={t.id === tab ? "page" : undefined}
            className={`-mb-px rounded-t-md border-b-2 px-3 py-2 text-sm pointer-coarse:min-h-11 ${t.id === tab ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}>
            {t.label}
          </Link>
        ))}
      </nav>
      {/* How the last Settings action went (UI-3): here, near its controls, not at the top of the home. */}
      <Outcome message={message} />
      <Suspense key={tab} fallback={<p className="panel p-4 text-sm text-muted" role="status" data-testid="settings-loading">Loading…</p>}>
        <SettingsTabBody ctx={ctx} packageId={packageId} tab={tab} />
      </Suspense>
    </section>
  );
}

/**
 * The views of the details the course type takes from a page: the page read at the head (once per version), the
 * public copy's details from the last committed Publish. None when the type declares none (nothing is read).
 */
async function derivedViews(ctx: CourseContext): Promise<DerivedDetailView[]> {
  const ds = derivedDetails(ctx.def);
  if (!ds.length || !ctx.repo) return [];
  const texts = new Map<string, string | null>();
  for (const d of ds) if (!texts.has(d.path)) texts.set(d.path, ctx.paths.includes(d.path) ? await textAtCommit(ctx.repo.repo, `${ctx.repo.owner}/${ctx.repo.name}`, ctx.head, d.path) : null);
  const { data } = await ctx.supabase.from("publish_runs").select("public_manifest").eq("package_id", ctx.packageId)
    .in("status", ["committed", "site-built", "site-failed"]).not("public_sha", "is", null)
    .order("committed_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const m = (ctx.manifest && typeof ctx.manifest === "object" ? ctx.manifest : {}) as Record<string, unknown>;
  return derivedDetailViews(ctx.def, { ...m, status: ctx.status, details: ctx.details } as never, (p) => texts.get(p) ?? null,
    publicDetailsFrom((data as { public_manifest?: unknown } | null)?.public_manifest ?? null));
}

/** A GitHub rate limit while reading a tab shows as a calm line in Settings, not an error (RC.12). */
async function SettingsTabBody(props: { ctx: CourseContext; packageId: string; tab: SettingsTab }) {
  try {
    return await SettingsTabInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <p className="panel p-4 text-sm" role="status" data-testid="github-busy">GitHub, where the course is kept, is limiting how often Alembic may read it right now. Your work is safe; please try again in a few minutes.</p>;
  }
}

async function SettingsTabInner({ ctx, packageId, tab }: { ctx: CourseContext; packageId: string; tab: SettingsTab }) {
  const sw = stopwatch(`settings ${tab}`);
  const { role, admin, user, def, settings, docs, status, details, editReturnsToDraft, site, paths } = ctx;
  const mayLead = can(role, "edit.course-files");
  const owner = role === "owner";
  const lastOf = async (key: string): Promise<{ data: OutcomeRow }> => {
    if (!admin) return { data: null };
    const r = await admin.from("write_queue").select("status, result, last_error, finished_at").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user.id).like("idem_key", key).order("created_at", { ascending: false }).limit(1).maybeSingle();
    return { data: (r.data ?? null) as OutcomeRow };
  };
  const notYours = (what: string) => <p className="text-sm text-muted" data-testid="settings-not-yours">{what}</p>;

  let body: React.ReactNode = null;
  if (tab === "details") {
    // Details the course type takes from a page (course-map-v3 §4.1): read-only once the page is their home.
    const views = await derivedViews(ctx);
    const fromPage = new Set(views.filter((v) => v.source === "from").map((v) => v.id));
    const detailRows = detailFields(def, details).filter((d) => !fromPage.has(d.id));
    const license = typeof (ctx.manifest as { license?: unknown }).license === "string" ? (ctx.manifest as { license: string }).license : undefined;
    // An adapted course: the licences its original's allow (the worker re-checks them).
    const upstream = owner && admin ? await admin.from("course_upstreams").select("adopted_licence, licence").eq("package_id", packageId).maybeSingle()
      .then((r) => (r.data ? [...new Set([String((r.data as { adopted_licence: string }).adopted_licence), String((r.data as { licence: string }).licence)])] : null), () => null) : null;
    const choices = licenceChoices(def, license, upstream);
    const [{ data: detailsRow }, { data: titleRow }, { data: licenceRow }] = await Promise.all([
      mayLead && detailRows.length ? lastOf("courseop:details:%") : Promise.resolve({ data: null }),
      mayLead ? lastOf("courseop:title:%") : Promise.resolve({ data: null }),
      owner ? lastOf("courseop:licence:%") : Promise.resolve({ data: null }),
    ]);
    const detailsOutcome = detailsOutcomeLine(detailsRow);
    const titleOutcome = titleOutcomeLine(titleRow);
    const licenceOutcome = licenceOutcomeLine(licenceRow);
    const title = typeof settings.title === "string" && settings.title ? settings.title : ctx.title;
    body = (
      <div className="space-y-4">
        <section id="course-title" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="course-title-h" data-testid="course-title">
          <h3 id="course-title-h" className="text-base font-medium">Title</h3>
          {mayLead ? (
            <form action={renameCourseAction.bind(null, packageId)} className="mt-2 flex flex-wrap items-center gap-2">
              <input type="hidden" name="was" value={title} />
              <label className="sr-only" htmlFor="course-title-input">The course&rsquo;s title</label>
              <input id="course-title-input" name="title" defaultValue={title} key={title} required maxLength={200} className="input min-w-0 flex-1 basis-60" />
              <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Rename</SubmitButton>
            </form>
          ) : <p className="mt-1">{title}</p>}
          {titleOutcome ? <p className={`mt-2 ${titleOutcome.tone}`} role="status" data-testid="title-outcome">{titleOutcome.text}</p> : null}
        </section>
        {detailRows.length || views.length ? (
          <section className="panel scroll-mt-20 p-4 text-sm" id="course-details" aria-labelledby="course-details-h" data-testid="course-details">
            <h3 id="course-details-h" className="text-base font-medium">Course details</h3>
            <p className="text-muted">What the course says about itself: Discover lists it with these, and the course’s public page and its website show them.</p>
            {mayLead ? <CourseDetailsForm fields={detailRows} save={saveCourseDetailsAction.bind(null, packageId)} hint={DETAILS_SAVE_HINT} />
              : <dl className="mt-2 space-y-1">{detailRows.filter((d) => d.value).map((d) => <div key={d.id}><dt className="font-medium">{d.label}</dt><dd className="whitespace-pre-line text-muted">{d.value}</dd></div>)}</dl>}
            <DerivedDetails packageId={packageId} views={views} mayLead={mayLead} />
            {detailsOutcome ? <p className={`mt-2 ${detailsOutcome.tone}`} role="status" data-testid="details-outcome">{detailsOutcome.text}</p> : null}
          </section>
        ) : null}
        <section id="licence" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="licence-h" data-testid="licence">
          <h3 id="licence-h" className="text-base font-medium">Licence</h3>
          <p className="text-muted">What others may do with the published course. {LICENCE_AFTER_PUBLISH}</p>
          {owner && choices.length ? (
            <form action={setLicenseAction.bind(null, packageId)} className="mt-2 space-y-1.5" key={license ?? ""}>
              <input type="hidden" name="was" value={license ?? ""} />
              <fieldset>
                <legend className="sr-only">The course&rsquo;s licence</legend>
                {choices.map((c) => (
                  <label key={c.id} className={`flex items-start gap-2 py-0.5 ${c.allowed ? "" : "opacity-60"}`}>
                    <input type="radio" name="license" value={c.id} defaultChecked={c.current} disabled={!c.allowed} className="mt-1 size-4" />
                    <span>{c.label}{c.current ? <span className="text-muted"> · now</span> : null}{c.why ? <span className="block text-xs text-muted">{c.why}</span> : null}</span>
                  </label>
                ))}
              </fieldset>
              <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Change the licence</SubmitButton>
            </form>
          ) : (
            <p className="mt-2" data-testid="licence-now">{license ? licenceLabelOf(license, def) : "No licence chosen yet."}{owner ? "" : <span className="text-muted"> The owner changes the licence.</span>}</p>
          )}
          {licenceOutcome ? <p className={`mt-2 ${licenceOutcome.tone}`} role="status" data-testid="licence-outcome">{licenceOutcome.text}</p> : null}
        </section>
      </div>
    );
  } else if (tab === "look") {
    if (!mayLead) body = notYours("The owner or deputy changes how the course looks.");
    else {
      // The course's theme per kind of page (owner 2026-11-26): the kinds are its type's, the themes the installed editors'.
      const themeKinds: ThemeKind[] = def ? await (async () => {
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
      const plainKinds = def ? def.documents.filter((d) => d.who !== "fixed" && d.look === "plain").map((d) => d.label) : [];
      const websiteKind = def?.website?.theme ? def.documents.find((d) => d.id === def.website!.theme) : undefined;
      const websiteFollowers = def && websiteKind ? def.documents.filter((d) => d.who !== "fixed" && d.look === "front").map((d) => d.label) : [];
      const [{ data: themeRow }, { data: frontRow }, { data: liveRows }] = await Promise.all([
        lastOf("courseop:theme:%"), def ? lastOf("courseop:frontpage:%") : Promise.resolve({ data: null }),
        def ? ctx.supabase.from("published_files").select("path").eq("package_id", packageId) : Promise.resolve({ data: null }),
      ]);
      const themeOutcome = themeOutcomeLine(themeRow as { status: string; result: unknown; last_error: string | null; finished_at: string | null } | null);
      const frontOutcome = frontPageOutcomeLine(frontRow);
      // The website's front page (owner 2026-11-28): the choice as stored, the type's kinds of page, the About page's state.
      const live = new Set(((liveRows ?? []) as Array<{ path: string }>).map((r) => r.path));
      const aboutPath = def ? (def.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? def.documents.find((d) => d.id === (e as { doc?: string }).doc) : undefined))
        .find((d) => d && d.scope === "site" && d.website !== false)?.path : undefined;
      const frontKinds = chapterKinds(def);
      const aboutReady = !aboutPath || live.has(aboutPath) || (docs.includes(aboutPath) && statusOf(status, aboutPath) === "completed");
      body = (
        <div className="space-y-4">
          {themeKinds.length ? (
            <section id="page-themes" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="page-themes-h">
              <h3 id="page-themes-h" className="text-base font-medium">Page themes</h3>
              <p className="text-muted">One theme for every page of a kind. Apply puts it in each of those pages, also pages that chose their own, as one change; new pages of that kind start with it. A theme changed inside one page changes only that page.</p>
              <ThemeDefaults kinds={themeKinds} editReturnsToDraft={editReturnsToDraft} />
              {websiteKind ? <p className="mt-2 text-muted" data-testid="website-theme">{websiteThemeLine(websiteKind.label, websiteFollowers)}</p> : null}
              {plainKinds.length ? <p className="mt-2 text-muted" data-testid="plain-kinds">{plainKindsLine(plainKinds)}</p> : null}
              {themeOutcome ? <p className={`mt-2 ${themeOutcome.tone}`} role="status" data-testid="theme-outcome">{themeOutcome.text}</p> : null}
            </section>
          ) : null}
          {def ? (
            <section id="front-page" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="front-page-h" data-testid="front-page">
              <h3 id="front-page-h" className="text-base font-medium">Front page</h3>
              <p className="text-muted">The first page of the course’s website. Every website made with Alembic ends with a small “Made with Alembic” line.</p>
              <FrontPagePanel initial={frontPageChoice(def, settings.options?.frontPage)} kinds={frontKinds} aboutReady={aboutReady}
                save={saveFrontPageAction.bind(null, packageId)} loadFacts={frontPagePreviewAction.bind(null, packageId)} hint={FRONT_PAGE_AFTER_PUBLISH} />
              {frontOutcome ? <p className={`mt-2 ${frontOutcome.tone}`} role="status" data-testid="front-page-outcome">{frontOutcome.text}</p> : null}
            </section>
          ) : null}
        </div>
      );
    }
  } else if (tab === "website") {
    // The course website's old home page is retired (course-map-v3 §5): kept in the course, never listed or published.
    const oldHome = paths.includes(HOME_PAGE);
    body = (
      <section id="semester-pages" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="semester-pages-h" data-testid="semester-pages">
        <h3 id="semester-pages-h" className="text-base font-medium">Semester pages</h3>
        <p className="mt-1">{site.on
          ? "On: This semester is in the course list and its pages are on the website for the current term, with a private Exams folder."
          : "Off: a place for this semester's pages (syllabus, schedule, announcements …) on the website, alongside the chapters, and a private Exams folder."}</p>
        {mayLead ? (
          <form action={setCourseWebsiteAction.bind(null, packageId, !site.on)} className="mt-2">
            <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">{site.on ? "Turn off semester pages" : "Turn on semester pages"}</SubmitButton>
          </form>
        ) : <p className="mt-2 text-muted" data-testid="settings-not-yours">The owner or deputy turns them on or off.</p>}
        {site.on ? <p className="mt-3 text-muted">Terms are managed in <Link prefetch={false} className="underline" href={sectionHref(packageId, "semester")}>This semester</Link>.</p> : null}
        {oldHome ? (
          <p className="mt-3 border-t border-edge-soft pt-3 text-muted" data-testid="old-home-page">
            The website’s front page is set in <Link prefetch={false} className="underline" href={settingsHref(packageId, "look", "front-page")}>Look → Front page</Link>. The course’s old home page is kept but no longer listed or published; <a className="underline" href={docLink(packageId, HOME_PAGE)}>open it</a> to copy anything from it.
          </p>
        ) : null}
      </section>
    );
  } else if (tab === "editing") {
    body = (
      <section id="editing" className="panel scroll-mt-20 p-4 text-sm" aria-labelledby="editing-h" data-testid="editing">
        <h3 id="editing-h" className="text-base font-medium">An edit returns a completed page to draft</h3>
        <p className="mt-1">{editReturnsToDraft
          ? "On: editing a completed page makes it a draft again, so an edit goes public only after someone marks it completed."
          : "Off: an edit to a completed page goes public at the next Publish."}</p>
        {mayLead ? (
          <form action={setEditReturnsToDraftAction.bind(null, packageId, !editReturnsToDraft)} className="mt-2">
            <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">{editReturnsToDraft ? "Turn off" : "Turn on"}</SubmitButton>
          </form>
        ) : <p className="mt-2 text-muted" data-testid="settings-not-yours">The owner or deputy changes it.</p>}
      </section>
    );
  } else {
    // Hand to my computer and back (design §7.5 b): the owner's only.
    const handout = owner ? await openHandout(packageId).catch(() => null) : null;
    const lastOut = owner && !handout ? await lastHandout(packageId).catch(() => null) : null;
    body = owner ? (
      <section id="on-my-computer" className="panel scroll-mt-20 p-4" aria-label="Work on it on your computer" data-testid="on-my-computer">
        <HandoutPanel packageId={packageId} out={handout ? { at: handout.at, returning: handout.state === "returning" } : null}
          lateOk={lastOut?.state === "taken-back" || lastOut?.state === "back" ? lastOut.state : null} maxBytes={HANDOUT_LIMITS.zipBytes} maxLabel="100 MB"
          takeBack={takeBackAction.bind(null, packageId)} />
      </section>
    ) : notYours("The owner hands the course to their computer (to work on it there) and brings it back.");
  }
  sw.done();
  return <div data-testid={`settings-tab-${tab}`}>{body}</div>;
}
