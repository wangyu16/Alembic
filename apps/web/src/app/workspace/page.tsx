import Link from "next/link";
import { ChevronDown, Plus } from "lucide-react";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createPackageAction } from "./actions";
import { checkGithubAction, connectGithubAction, createCourseV3Action } from "./v3-actions";
import { ForgetNotice } from "./forget-notice";
import { MAKE_FAILURE_WORDS } from "@/lib/course-make-failure";
import { adaptCourseV3Action, connectAndAdaptAction, findCourseToAdaptAction } from "./adapt-v3-actions";
import { resolveCourseAddress } from "@/lib/upstream";
import { licenceLabelOf } from "@alembic/package-ops";
import { cookies } from "next/headers";
import { githubConnected, pendingAdapt, PENDING_ADAPT_COOKIE } from "@/lib/github-connect";
import { SubmitButton } from "./submit-button";
import { BringInForm } from "./bring-in-form";
import { NewCourseDraft } from "./new-course-draft";
import { newCourseOpen } from "./new-course-open";
import { BRING_IN_MAX_BYTES, BRING_IN_MAX_LABEL } from "@/lib/course-zip";
import { v3Enabled } from "@/lib/db";
import { courseLicences, startDocumentsHint, startDocumentsText, unitPlaceholder } from "@/lib/site-type-words";
import { reconcileArchivedPackages } from "./lifecycle-actions";
import { PackageActions } from "./_components/package-actions";
import { PackageSnapshots } from "./_components/package-snapshots";
import { OpenCourseLink } from "./_components/open-course-link";
import { LocalDate } from "@/lib/local-time";
import { ArchivedPackages } from "./_components/archived-packages";
import { InstallAppButton, InstallSuggestion } from "@/components/app-install";
import { StorageNote } from "@/components/storage-note";

// Per-user page: never prerendered (and must not require env at build time).
export const dynamic = "force-dynamic";

// The previous model's package form (hidden when the new workspace is on): its own licence list, retired with it (A1).
const LICENSES = [
  "CC-BY-4.0",
  "CC-BY-SA-4.0",
  "CC-BY-NC-4.0",
  "CC-BY-NC-SA-4.0",
  "CC0-1.0",
  "ALL-RIGHTS-RESERVED",
] as const;

// Short option labels (kept compact so the select doesn't stretch the row); the
// value stays the manifest license id. "Private" = all-rights-reserved (unlisted).
const LICENSE_OPTION_LABEL: Record<(typeof LICENSES)[number], string> = {
  "CC-BY-4.0": "CC BY 4.0",
  "CC-BY-SA-4.0": "CC BY-SA 4.0",
  "CC-BY-NC-4.0": "CC BY-NC 4.0",
  "CC-BY-NC-SA-4.0": "CC BY-NC-SA 4.0",
  "CC0-1.0": "CC0 1.0",
  "ALL-RIGHTS-RESERVED": "Private (all rights reserved)",
};

const UNIT_TERMS = ["chapter", "module", "lesson", "unit", "week"] as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The one-time notices' address parameters, dropped from the address once shown (G9 critic 3).
const ONCE = ["notice", "connected", "adaptm", "t", "v3"] as const;

const NOTICE: Record<string, string> = {
  missing: "Give the course a title and choose a licence.",
  connect: "Connect GitHub to create the course. What you typed is kept.",
  connected: "GitHub is connected. You can create the course now.",
  "not-yours": "That GitHub installation belongs to another account. Sign in with the account the App is installed on.",
  unconfigured: "GitHub isn't set up on this server.",
  failed: MAKE_FAILURE_WORDS.unknown,
  // Why a course couldn't be made (G9 critic 3): a template we can't reach is our setup problem, never the teacher's.
  setup: MAKE_FAILURE_WORDS.setup,
  busy: MAKE_FAILURE_WORDS.busy,
  unreachable: MAKE_FAILURE_WORDS.unreachable,
  access: MAKE_FAILURE_WORDS.access,
  scope: MAKE_FAILURE_WORDS.scope,
  "name-taken": MAKE_FAILURE_WORDS["name-taken"],
  // The "Check" next to the GitHub connection.
  "github-ok": "GitHub is connected and working.",
  "check-failed": "GitHub couldn't be checked just now. Please try again in a minute.",
  "too-many": "That's more than 30 chapters. Create the course with up to 30, then add the rest on the course page.",
  "failed-connect": "GitHub couldn't be connected. Please try again.",
  gone: "Alembic can no longer reach your GitHub account: the Alembic App was removed from it or paused. Connect GitHub again to go on.",
  paused: "The Alembic App is paused on your GitHub account, so Alembic can't reach it. Resume it on GitHub (Settings, then Applications), then press Connect GitHub.",
};

export default async function WorkspacePage({ searchParams }: { searchParams: Promise<{ notice?: string; connected?: string; adapt?: string; adaptm?: string; t?: string; find?: string }> }) {
  const sp = await searchParams;
  // Back from installing the GitHub app (its callback says connected=1 / 0): the same notice as connecting here.
  const v3 = sp.notice ?? (sp.connected === "1" ? "connected" : sp.connected === "0" ? "failed-connect" : undefined);
  const v3On = v3Enabled();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");

  // Purge any archived packages whose repos the educator deleted on GitHub.
  // Best-effort: never blocks the page if GitHub is slow or disconnected.
  let purged: string[] = [];
  try {
    purged = await reconcileArchivedPackages();
  } catch {
    purged = [];
  }

  const { data: allPackages } = await supabase
    .from("packages")
    .select("id, title, storage, created_at, archived_at, schema:manifest->schemaVersion")
    .order("created_at", { ascending: false });

  const visible = (allPackages ?? []).filter((p) => !purged.includes(p.id));
  const packages = visible.filter((p) => p.archived_at === null);
  const archived = visible
    .filter((p) => p.archived_at !== null)
    .map((p) => ({ id: p.id, title: p.title, archivedAt: p.archived_at as string }));

  // Adapting a published course (adapt-suggest-update-v3 §2): the course an address named, shown for confirmation.
  const toAdapt = v3On && sp.adapt ? await resolveCourseAddress(sp.adapt) : null;
  // Is GitHub connected? An App installed directly on GitHub (never through Alembic) is found and recorded here, so
  // only a real need to connect is announced; the New course and adapt forms then connect it in the same click.
  const profileOf = async () => (await supabase.from("profiles").select("github_installation_id, github_username").eq("id", user.id).maybeSingle()).data;
  const me = v3On ? await profileOf() : null;
  const connectFirst = v3On && !(await githubConnected(user, me?.github_installation_id as number | null | undefined));
  // Who GitHub is connected as (one found on GitHub just now was recorded with its account).
  const githubLogin = !v3On || connectFirst ? null : ((me?.github_installation_id ? me : await profileOf())?.github_username as string | null | undefined) ?? null;
  const needsGithub = toAdapt !== null && connectFirst;
  // A link naming a course that can't be adapted says so, as the address form does (blind re-check R5); a member of
  // that course is told it isn't published yet (anyone else learns nothing about a private course).
  let adaptRefusal: string | null = null;
  if (v3On && sp.adapt && !toAdapt && !sp.adaptm) {
    const { data: mine } = /^pkg-[a-z0-9-]{1,60}$/.test(sp.adapt) ? await supabase.rpc("course_role", { p: sp.adapt }) : { data: null };
    adaptRefusal = mine ? "This course isn't published yet: publish it first, then it can be adapted." : "No published course was found.";
  }
  // Back by the Adapt link while an adaptation waits for GitHub: the title typed then (blind re-check LOW).
  const waiting = toAdapt && !sp.t ? pendingAdapt((await cookies()).get(PENDING_ADAPT_COOKIE)?.value, user.id) : null;
  const keptTitle = sp.t?.trim() ? sp.t.slice(0, 200) : waiting && waiting.id === toAdapt?.id && waiting.title.trim() ? waiting.title : null;

  // New course starts open only when it is needed (owner 2026-11-28): no course yet, a notice of its own, or adapting.
  const newOpen = v3On && newCourseOpen({ courses: packages.length, notice: v3, noticeKnown: Boolean(v3 && NOTICE[v3]), adapt: sp.adapt, adaptm: sp.adaptm, find: sp.find });

  const name =
    (user.user_metadata?.["full_name"] as string | undefined) ??
    (user.user_metadata?.["user_name"] as string | undefined) ??
    "there";

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-6 py-12">
      {/* Shown once: a reload or bookmark doesn't repeat a notice (G9 critic 3). */}
      <ForgetNotice params={ONCE} />
      <header className="flex flex-col gap-3">
        <h1 className="font-serif text-4xl leading-[1.1] tracking-tight text-ink">
          Workspace.
        </h1>
        <p className="max-w-2xl text-lg leading-relaxed text-muted">
          Hi {name} — your courses live here.
        </p>
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" aria-label="Your account">
          <Link href="/workspace/credit" className="inline-block py-1 underline">AI credit</Link>
          <Link href="/workspace/settings" className="inline-block py-1 underline">Settings</Link>
          {/* Door F: the installed app (shown only where this browser can install it). */}
          <InstallAppButton look="link" />
        </nav>
        <InstallSuggestion />
        <StorageNote />
      </header>

      {/* The previous model's package box: hidden when the new workspace is on (newcomer review: two "create" boxes). */}
      {!v3On ? (
      <section className="panel p-6">
        <h2 className="text-lg font-medium text-ink">Create a package</h2>
        <p className="mt-1 text-sm text-muted">
          Starts in your trial workspace — no GitHub needed. You can connect
          publishing later and take everything with you.
        </p>
        <form action={createPackageAction} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            name="title"
            required
            placeholder="e.g. Intro Acid–Base Chemistry"
            className="field flex-1"
          />
          <select
            name="unitTerm"
            defaultValue="chapter"
            title="What this course calls its units"
            className="field min-w-0"
          >
            {UNIT_TERMS.map((t) => (
              <option key={t} value={t}>
                {cap(t)}s
              </option>
            ))}
          </select>
          <select
            name="license"
            defaultValue="CC-BY-4.0"
            title="Licence — an open licence to share, or Private (all rights reserved) to keep it to yourself"
            className="field min-w-0"
          >
            {LICENSES.map((license) => (
              <option key={license} value={license}>
                {LICENSE_OPTION_LABEL[license]}
              </option>
            ))}
          </select>
          <SubmitButton className="btn btn-primary" pending="Creating…">
            Create
          </SubmitButton>
        </form>
        <p className="mt-4 border-t border-edge pt-4 text-sm text-muted">
          Built a package offline (e.g. with an AI agent)?{" "}
          <span className="text-ink">Create the course above and publish it</span>,
          then open it and upload your <code className="text-xs">.zip</code> to fill
          it in — images and all.
        </p>
      </section>
      ) : null}

      <section>
        <h2 className="text-lg font-medium text-ink">{v3On ? "Your courses" : "Your packages"}</h2>
        {!packages?.length ? (
          <p className="mt-3 text-muted">
            {v3On
              ? "Nothing here yet. Create your first course below, bring one in from your computer, or adapt a published one."
              : "Nothing here yet — create your first package above."}
          </p>
        ) : (
          <ul className="panel mt-3 divide-y divide-[var(--edge-soft)]">
            {packages.map((pkg) => (
              <li key={pkg.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <div className="truncate font-medium text-ink">{pkg.title}</div>
                  <div className="text-xs text-faint">
                    {/* A v3 course says nothing about where it is kept: whether it is published is on its overview. */}
                    {pkg.storage === "sandbox"
                      ? "Trial — saved only in Alembic, not yet on your GitHub · "
                      : (pkg as { schema?: unknown }).schema === 3 ? "" : "Published via GitHub · "}
                    created <LocalDate at={pkg.created_at} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <OpenCourseLink href={(pkg as { schema?: unknown }).schema === 3 ? `/workspace/${pkg.id}/open` : `/workspace/${pkg.id}/edit`}>
                    {(pkg as { schema?: unknown }).schema === 3 ? "Open course" : "Open editor"}
                  </OpenCourseLink>
                  <Link href={`/workspace/${pkg.id}/needs-you`} className="btn btn-ghost btn-sm">
                    Needs you
                  </Link>
                  <Link href={`/workspace/${pkg.id}/people`} className="btn btn-ghost btn-sm">
                    People
                  </Link>
                  {/* The older model's snapshots; a v3 course keeps its own inside the course (its overview and History). */}
                  {pkg.storage === "github" && (pkg as { schema?: unknown }).schema !== 3 && (
                    <PackageSnapshots packageId={pkg.id} />
                  )}
                  <PackageActions
                    packageId={pkg.id}
                    title={pkg.title}
                    storage={pkg.storage}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* New course (owner 2026-11-28): closed until wanted, below the courses; open when there is no course yet, or
          when one of its notices or flows is under way (every NOTICE belongs to it: making a course, connecting or
          checking GitHub; and the adapt links). A draft kept across the trip to GitHub opens it from the browser. */}
      {v3On ? (
        <details className="panel group/new" data-testid="new-course" open={newOpen}>
          <summary className="flex min-h-11 cursor-pointer list-none items-start gap-3 rounded-[var(--radius)] px-6 py-4 transition-colors duration-150 hover:bg-[var(--elevated)] [&::-webkit-details-marker]:hidden">
            <Plus className="mt-1 h-5 w-5 shrink-0 text-[var(--accent)]" strokeWidth={1.75} aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-lg font-medium text-ink">New course</span>
              <span className="text-sm text-muted">Create one, adapt a published course, or bring one in from your computer.</span>
            </span>
            <ChevronDown className="mt-1 h-5 w-5 shrink-0 text-muted transition-transform duration-200 group-open/new:rotate-180" strokeWidth={1.75} aria-hidden />
          </summary>
          <div className="border-t border-edge-soft px-6 pb-6 pt-4">
          <p className="text-sm text-muted">Keeps the course privately in your own GitHub account; its documents open in the editor and save to the course on their own.</p>
          {/* The GitHub connection, as the guide describes it (G9 critic 3). */}
          {connectFirst ? (
            <p className="mt-2 text-sm text-muted" data-testid="github-connection">GitHub: not connected yet. Your first course connects it.</p>
          ) : (
            <form action={checkGithubAction} className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-testid="github-connection">
              <span className="text-muted">GitHub connected{githubLogin ? <> as <strong className="font-medium text-ink">{githubLogin}</strong></> : null}</span>
              <SubmitButton className="btn btn-ghost btn-sm" pending="Checking…">Check</SubmitButton>
            </form>
          )}
          {v3 && NOTICE[v3] && v3 !== "connected" ? <p className={`mt-2 text-sm ${v3 === "github-ok" ? "text-ok" : "text-danger"}`} role={v3 === "github-ok" ? "status" : "alert"}>{NOTICE[v3]}</p> : null}
          {v3 === "connect" || v3 === "not-yours" || v3 === "gone" || v3 === "paused" || v3 === "access" ? (
            <form action={connectGithubAction} className="mt-2">
              <SubmitButton className="btn btn-ghost btn-sm" pending="Connecting…">Connect GitHub</SubmitButton>
              <span className="ml-2 text-sm text-muted">Finds the Alembic App on your own GitHub account, or takes you to install it.</span>
            </form>
          ) : null}
          <form action={createCourseV3Action} className="mt-4 flex flex-col gap-3">
            {/* Kept in this browser across the trip to GitHub; created on its own once GitHub is connected (G9). */}
            <NewCourseDraft uid={user.id} notice={toAdapt ? undefined : v3} made={packages.slice(0, 20).map((p) => ({ title: p.title as string, at: p.created_at as string }))} />
            <div className="flex flex-col gap-3 sm:flex-row">
              <input name="title" required placeholder="Course title" className="input min-w-0 flex-1" />
              {/* A select is as wide as its longest choice: held to its share of the row, never past the form. */}
              <select name="license" defaultValue={courseLicences().default} className="input w-full min-w-0 sm:w-80 sm:flex-none" aria-label="Licence">
                {courseLicences().choices.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </div>
            <label className="text-sm">
              Chapters, one per line (optional; you can add more later)
              <textarea name="chapters" rows={3} className="input mt-1 w-full" placeholder={unitPlaceholder()} />
            </label>
            <div className="text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="start" aria-describedby="start-hint" /> {startDocumentsText()}
              </label>
              {startDocumentsHint() ? <p id="start-hint" className="ml-6 mt-0.5 text-xs text-muted">{startDocumentsHint()}</p> : null}
            </div>
            {connectFirst ? <p className="text-sm text-muted">First we connect your GitHub account, where your course is kept (GitHub may ask you to allow it), then the course is created. What you typed is kept.</p> : null}
            <div><SubmitButton className="btn btn-primary" pending={connectFirst ? "Connecting…" : "Creating… (about 15 seconds)"}>{connectFirst ? "Connect GitHub and create" : "Create course"}</SubmitButton></div>
          </form>
          {/* Door E (design §7.5a): the second way in, a course made on a computer. */}
          <details className="mt-5 border-t border-edge pt-4" data-testid="bring-in">
            <summary className="cursor-pointer text-sm font-medium text-ink">Bring in a course from my computer</summary>
            <BringInForm maxBytes={BRING_IN_MAX_BYTES} maxLabel={BRING_IN_MAX_LABEL} />
          </details>
          {/* Adapt (design §8.1 #6): someone else's published course becomes a course of your own, credited and linked. */}
          <details id="adapt" className="mt-5 border-t border-edge pt-4" data-testid="adapt" open={Boolean(sp.adapt || sp.adaptm || sp.find)}>
            <summary className="cursor-pointer text-sm font-medium text-ink">Adapt a published course</summary>
            {sp.adaptm || adaptRefusal ? <p className="mt-2 text-sm text-danger" role="alert">{sp.adaptm ?? adaptRefusal}</p> : null}
            {toAdapt ? (
              <form action={(needsGithub ? connectAndAdaptAction : adaptCourseV3Action).bind(null, toAdapt.id)} className="mt-3 flex flex-col gap-3 text-sm">
                {v3 === "connected" ? <p className="text-ok" role="status">GitHub is connected. Adapt the course to finish.</p> : null}
                <p>Adapt <strong>“{toAdapt.title}”</strong>{toAdapt.ownerName ? ` by ${toAdapt.ownerName}` : ""}: its published pages become your own course (every page a draft), credited to it, under its licence{toAdapt.licence ? `, ${licenceLabelOf(toAdapt.licence)}` : ""}. Nothing changes in the original. You can later take its updates and suggest your changes back.</p>
                <label className="flex flex-col gap-1">
                  <span className="text-muted">Your course’s title</span>
                  <input name="title" defaultValue={keptTitle ?? toAdapt.title} maxLength={200} className="input" />
                </label>
                {needsGithub ? <p className="text-muted">First we connect your GitHub account, where your course is kept (GitHub may ask you to allow it), then the course is made.</p> : null}
                <div className="flex flex-wrap items-center gap-3">
                  <SubmitButton className="btn btn-primary" pending={needsGithub ? "Connecting…" : "Adapting… (up to a minute)"}>{needsGithub ? "Connect GitHub and adapt" : "Adapt this course"}</SubmitButton>
                  {/* Start over with another address (blind round 4 LOW). */}
                  <a className="link-action text-sm" href="/workspace?find=1#adapt">Find a different course</a>
                </div>
              </form>
            ) : (
              <form action={findCourseToAdaptAction} className="mt-3 flex flex-col gap-2 text-sm sm:flex-row">
                <input name="address" required placeholder="The course's website, or its Alembic link" className="input min-w-0 flex-1" aria-label="Course address" />
                <SubmitButton className="btn btn-ghost" pending="Finding…">Find it</SubmitButton>
              </form>
            )}
          </details>
          </div>
        </details>
      ) : null}


      <ArchivedPackages packages={archived} />
    </main>
  );
}
