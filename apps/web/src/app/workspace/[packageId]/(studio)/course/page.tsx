import { randomUUID } from "node:crypto";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { clientForCourse } from "@/lib/github";
import { directDb, v3Enabled } from "@/lib/db";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { courseOutline } from "@/lib/course-outline";
import { offWebsiteLabels, startDocumentsHint, startDocumentsText, unitPlaceholder } from "@/lib/site-type-words";
import { WorkingManifestV3Schema, pagesOfKind, addonDef, addonOn, addonsOn, can, COURSE_WEBSITE, EXAMS_FOLDER, PAST_EXAMS_FOLDER, HOME_PAGE, isOnWebsite, isPage, profileFor, SITE_TYPES, siteTypeKeyOf, siteTypeOf, type AddonEntry, type FrontPageOption, isServerOnlyPath, isPrivateFilesPath, PRIVATE_FILES_FOLDER, privateFileFolder, privatePageKinds, fileTasksFor, registeredSourcePaths, sourceMarks, type SourceMarks, statusOf, termFolder, type Role, type StatusMap } from "@alembic/package-contract";
import { chapterParts } from "@alembic/package-ops";
import { SubmitButton } from "../../../submit-button";
import { RefreshWhile } from "../publish/refresh-while";
import { siteView } from "@/lib/publish-view";
import { saveCourseDetailsAction, saveFrontPageAction, frontPagePreviewAction, applyThemeAction, addChaptersAction, addTermAction, setCourseWebsiteAction, setCurrentTermAction, setEditReturnsToDraftAction, startPartsAction, startSiteDocAction, startTermPageAction } from "./actions";
import { createSnapshotAction } from "../history/actions";
import { answerItemAction, markBroughtInReadyAction } from "../needs-you/actions";
import { LocalTime } from "@/lib/local-time";
import { pageName as readyName } from "@/lib/page-name";
import { blobsAt, courseRepo, freshHead } from "@/lib/course-v3";
import { untouchedStarters } from "@/lib/untouched-starters";
import { withWaitingStatus } from "@/lib/pending-status-map";
import { lastHandout, openHandout } from "@/lib/handout";
import { HANDOUT_LIMITS } from "@alembic/package-ops";
import { HandoutPanel } from "./handout-panel";
import { ChaptersHead, CourseHead, type Tool } from "./course-tools";
import { FilesTabs } from "./files-tabs";
import { PrivatePanel, type PrivateFileRow } from "./private-panel";
import { deletePrivateFileAction, movePrivateFileAction, startPrivatePageAction } from "./private-actions";
import { privateFileLimitBytes } from "@alembic/package-ops";
import { takeBackAction } from "./handout-actions";
import { ThemeDefaults, type ThemeKind } from "./theme-defaults";
import { CourseDetailsForm } from "./course-details-form";
import { detailFields } from "@alembic/package-ops";
import { DETAILS_SAVE_HINT, detailsOutcomeLine } from "@/lib/details-outcome";
import { carrierThemes } from "@/lib/carrier-themes";
import { themeOutcomeLine } from "@/lib/theme-outcome";
import { CHAPTER_OPS, CHAPTERS_KEY_PREFIX, chapterOutcomeLine, removalLines, removedChapters } from "@/lib/chapter-outcome";
import { ChapterList, type ChapterRow } from "./chapter-list";
import { FrontPagePanel } from "./front-page-panel";
import { chapterKinds, frontPageChoice } from "@alembic/package-ops/front-page";
import { FRONT_PAGE_AFTER_PUBLISH, frontPageOutcomeLine } from "@/lib/front-page-outcome";
import { stopwatch } from "@/lib/slow-log";
import { FoldSection } from "@/components/fold-section";
import { plainKindsLine, websiteThemeLine } from "./plain-kinds";

export const dynamic = "force-dynamic";

/** What the person is in this course, and what that lets them do (RC.24). */
const ROLE_LINE: Record<string, string> = {
  owner: "You own this course: you edit it, mark pages completed, publish it and choose who works on it.",
  deputy: "You are this course's deputy: you edit it, mark pages completed and publish it.",
  "co-author": "You are a co-author: you edit the course and mark pages completed; the owner or deputy publishes.",
};

/** A v3 course's home: its chapters and their documents, straight from the working repo (RC.14). */
async function CourseHomeV3Inner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; lo?: string; o?: string; c?: string }> }) {
  const sw = stopwatch("course home");
  const { packageId } = await params;
  const { m: message, lo: leftOutDetails, o: openOptions, c: openChapters } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/course`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  sw.mark("role");
  if (!role) redirect("/workspace");
  const { data: course } = await supabase.from("packages").select("title").eq("id", packageId).maybeSingle();
  const admin = createServiceClient();
  const c = admin ? await clientForCourse(admin, packageId) : null;
  if (!c) return <main className="mx-auto max-w-2xl p-6"><p>GitHub, where this course is kept, can't be reached right now. Please try again in a few minutes.</p></main>;
  const coords = { owner: c.owner, repo: c.repos[0]! };
  // Changes on their way into the course (chapters being added, parts being started): the page refreshes until they land.
  // Read BEFORE the head: a change that finished in between is then already in the head (live race, foundations 1b).
  const { data: open } = await supabase.from("write_queue").select("id").eq("package_id", packageId).in("status", ["queued", "processing", "retry"]).limit(1);
  // Right after a change lands GitHub may still report the head before it: read the worker's newer one (freshHead).
  const cr = await courseRepo(packageId);
  const head = cr ? await freshHead(packageId, cr) : (await c.client.getBranchHead(coords)).commitSha;
  sw.mark("head");
  // Every file with its id and size (the Private tab lists the private files' sizes): one listing, as before.
  const tree = (await c.client.listTreeEntries(coords, head)).entries.filter((e) => e.type === "blob");
  sw.mark("tree");
  const paths = tree.map((e) => e.path);
  const docs = paths.filter((p) => kindOfPath(p) && !p.startsWith(".") && !isServerOnlyPath(p)); // e.g. the template's private/README.md (contract v3 §12.1)
  let chapters: Array<{ slug: string; title: string; mode?: string }> = [];
  let status: StatusMap | undefined;
  let editReturnsToDraft = false;
  let site: { on: boolean; terms: Array<{ slug: string; title: string }>; current: string | null } = { on: false, terms: [], current: null };
  let settings: { type?: unknown; addons?: AddonEntry[]; terms?: Array<{ slug: string; title: string }>; currentTerm?: string; options?: { themes?: Record<string, string>; frontPage?: FrontPageOption } } = {};
  // The course's details as its settings hold them (older settings kept some at the top level: read as the schema reads them).
  let details: Record<string, string> | undefined;
  try {
    const m = JSON.parse((await c.client.getFileAtRef(coords, "alembic.json", head)) ?? "{}") as { units?: typeof chapters; chapters?: typeof chapters; status?: StatusMap };
    chapters = m.units ?? m.chapters ?? []; // `chapters` in settings written before 2026-11-02
    // Status changes still on their way in show as they will be (a click on Mark them completed shows at once).
    status = await withWaitingStatus(packageId, m.status);
    editReturnsToDraft = (m as { options?: { editReturnsToDraft?: boolean } }).options?.editReturnsToDraft === true;
    settings = m as typeof settings;
    const parsed = WorkingManifestV3Schema.safeParse(m);
    const raw = (m as { details?: unknown }).details;
    details = parsed.success ? parsed.data.details : raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : undefined;
    site = { on: addonOn(settings, COURSE_WEBSITE), terms: settings.terms ?? [], current: settings.currentTerm ?? null };
  } catch (e) {
    if (githubBusy(e)) throw e; // the busy page, not a course with no chapters (RC.12)
    /* an unreadable manifest: everything shows under course files */
  }
  const [{ data: runRows }, { data: reqRows }] = await Promise.all([
    supabase.from("publish_runs").select("status, results").eq("package_id", packageId).in("status", ["committed", "site-built", "site-failed"]).order("committed_at", { ascending: false }).limit(1),
    supabase.from("publish_requests").select("finished_at").eq("package_id", packageId).eq("status", "done").order("created_at", { ascending: false }).limit(1),
  ]);
  sw.mark("runs");
  const siteState = siteView(runRows?.[0] as { status: string; results: unknown } | undefined);
  const lastPublished = (reqRows?.[0] as { finished_at: string | null } | undefined)?.finished_at ?? null;
  const mayAddChapters = can(role as Role, "edit.course-files");
  // The bring-in suggestion, while it is open (raised by Alembic when the course arrived).
  const { data: offerRow } = await supabase.from("needs_you").select("id, payload").eq("package_id", packageId).eq("kind", "suggestion").eq("origin", "platform")
    .eq("dedupe_key", "bring-in:ready").in("state", ["waiting", "shown"]).limit(1).maybeSingle();
  const offerPaths = (offerRow?.payload as { paths?: unknown } | null)?.paths;
  const readyOffer = offerRow && Array.isArray(offerPaths) && offerPaths.length
    ? { id: offerRow.id as string, count: offerPaths.length, names: (offerPaths as unknown[]).filter((p): p is string => typeof p === "string").slice(0, 6).map((p) => readyName(p)) }
    : null;
  // Hand to my computer and back (design §7.5 b): the owner's only.
  const handout = role === "owner" ? await openHandout(packageId).catch(() => null) : null;
  const lastOut = role === "owner" && !handout ? await lastHandout(packageId).catch(() => null) : null;
  // The course's own type (none recorded: the default type; one this Alembic lacks: no parts or labels of another type).
  const known = SITE_TYPES.has(siteTypeKeyOf(settings));
  const def = known ? siteTypeOf(settings).definition : undefined;
  // The type's course-wide documents the course doesn't have yet (owner 2026-12-05: a new course had no course map and
  // no way to make one): offered to start, a lead's kind only to the owner or deputy, a fixed kind never.
  const missingSiteDocs = def && can(role as Role, "edit.materials")
    ? def.documents.filter((d) => d.scope === "site" && d.who !== "fixed" && !docs.includes(d.path) && (d.who !== "lead" || mayAddChapters))
    : [];
  const partOf = new Map(known ? chapterParts(profileFor(settings)).map((x) => [x.label, x.part]) : []);
  const onWebsite = (p: string) => (def ? isOnWebsite(p, def) : true);
  const { data: snapRows } = await supabase.from("course_snapshots").select("slug, name, created_at").eq("package_id", packageId).order("created_at", { ascending: false });
  sw.mark("snapshots");
  const snaps = (snapRows ?? []) as Array<{ slug: string; name: string; created_at: string }>;
  // The course-website add-on's pages are shown in their own panel, not among the course-wide files.
  const allTermDocs = site.current ? docs.filter((d) => d.startsWith(termFolder(site.current!))).sort() : [];
  const pastExamDocs = site.current ? allTermDocs.filter((d) => d.startsWith(`${termFolder(site.current!)}${PAST_EXAMS_FOLDER}/`)) : [];
  const termDocs = allTermDocs.filter((d) => !pastExamDocs.includes(d));
  // The add-ons the course has on (the registry) show their files in their own panels, not among the course-wide files.
  const on = addonsOn(settings);
  const o = courseOutline(Array.isArray(chapters) ? chapters : [], docs.filter((d) => !on.some((a) => a.owns(d))), settings);
  const currentTerm = site.terms.find((t) => t.slug === site.current) ?? null;
  // Draft website pages still exactly their starter text: "not started" (G9 critic 4; the same mechanical test as Publish).
  const draftPages = o.chapters.flatMap((ch) => [...ch.parts, ...ch.more]).map((x) => x.path).filter((p) => isPage(p) && onWebsite(p) && statusOf(status, p) === "draft");
  const notStarted = cr && draftPages.length
    ? await untouchedStarters(cr.client, { owner: cr.owner, repo: cr.name }, settings, await blobsAt(cr.client, { owner: cr.owner, repo: cr.name }, head), draftPages).catch((e) => { if (githubBusy(e)) throw e; return new Set<string>(); })
    : new Set<string>();
  sw.mark("starters");
  const missingStarters = (addonDef(COURSE_WEBSITE)?.starters ?? []).filter((x) => !termDocs.includes(`${termFolder(site.current ?? "")}${x.file}`));
  // The course's theme per kind of page (owner 2026-11-26): the kinds are its type's, the themes the installed editors'.
  const themeKinds: ThemeKind[] = mayAddChapters && def ? await (async () => {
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
  const plainKinds = mayAddChapters && def ? def.documents.filter((d) => d.who !== "fixed" && d.look === "plain").map((d) => d.label) : [];
  // Kinds that take the website's theme (contract draft 17): named with the kind whose theme they follow.
  const websiteKind = def?.website?.theme ? def.documents.find((d) => d.id === def.website!.theme) : undefined;
  const websiteFollowers = mayAddChapters && def && websiteKind ? def.documents.filter((d) => d.who !== "fixed" && d.look === "front").map((d) => d.label) : [];
  // What the person's last theme change did (its line in words), for ten minutes after it ends.
  const { data: themeRow } = mayAddChapters && admin
    ? await admin.from("write_queue").select("status, result, last_error, finished_at").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user!.id).like("idem_key", "courseop:theme:%").order("created_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  // The course's details (owner 2026-11-26): one field per detail its type declares, and what the person's last save did.
  const detailRows = mayAddChapters ? detailFields(def, details) : [];
  const { data: detailsRow } = mayAddChapters && admin && detailRows.length
    ? await admin.from("write_queue").select("status, result, finished_at").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user!.id).like("idem_key", "courseop:details:%").order("created_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const detailsOutcome = detailsOutcomeLine(detailsRow as { status: string; result: unknown; finished_at: string | null } | null);
  const themeOutcome = themeOutcomeLine(themeRow as { status: string; result: unknown; last_error: string | null; finished_at: string | null } | null);
  // Chapters from the overview (owner 2026-11-27; owner or deputy): the person's last chapter action, whether one is on
  // its way (then the controls wait), the chapters removed lately, and what removing each chapter would do to its pages.
  const chapterOps = mayAddChapters && admin ? await Promise.all([
    admin.from("write_queue").select("status, result, last_error, finished_at, payload").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user!.id).like("idem_key", `${CHAPTERS_KEY_PREFIX}%`).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("write_queue").select("payload").eq("package_id", packageId).eq("kind", "courseop").in("status", ["queued", "processing", "retry"]).limit(50),
    admin.from("write_queue").select("id, payload, result, finished_at").eq("package_id", packageId).eq("kind", "courseop").eq("status", "done")
      .in("payload->op->>op", ["removeChapter", "restoreChapter"]).order("finished_at", { ascending: false }).limit(100),
    supabase.from("published_files").select("path").eq("package_id", packageId),
  ]) : null;
  sw.mark("chapterOps");
  const chapterOutcome = chapterOutcomeLine((chapterOps?.[0].data ?? null) as Parameters<typeof chapterOutcomeLine>[0]);
  const chaptersBusy = mayAddChapters && (chapterOps
    ? ((chapterOps[1].data ?? []) as Array<{ payload: { op?: { op?: string } } | null }>).some((r) => CHAPTER_OPS.has(r.payload?.op?.op ?? ""))
    : (open ?? []).length > 0);
  const removedList = chapterOps ? removedChapters(((chapterOps[2].data ?? []) as Array<{ id: string; payload: { op?: unknown } | null; result: unknown; finished_at: string | null }>)
    .map((r) => ({ id: r.id, op: r.payload?.op ?? null, result: r.result, finished_at: r.finished_at })), new Set(chapters.map((c) => c.slug))) : [];
  const live = new Set(((chapterOps?.[3].data ?? []) as Array<{ path: string }>).map((r) => r.path));
  // The website's front page (owner 2026-11-28): the choice as stored, the type's kinds of page, the About page's state,
  // and what the person's last save did.
  const frontKinds = chapterKinds(def);
  const aboutPath = def ? (def.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? def.documents.find((d) => d.id === (e as { doc?: string }).doc) : undefined))
    .find((d) => d && d.scope === "site" && d.website !== false)?.path : undefined;
  const aboutReady = !aboutPath || live.has(aboutPath) || (docs.includes(aboutPath) && statusOf(status, aboutPath) === "completed");
  const { data: frontRow } = mayAddChapters && admin && def
    ? await admin.from("write_queue").select("status, result, finished_at").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user!.id).like("idem_key", "courseop:frontpage:%").order("created_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const frontOutcome = frontPageOutcomeLine(frontRow as { status: string; result: unknown; finished_at: string | null } | null);
  const outFor = mayAddChapters ? (handout ?? (role === "owner" ? null : await openHandout(packageId).catch(() => null))) : null;
  const whose = outFor ? (outFor.by === user!.id ? "your" : outFor.name ? `${outFor.name}’s` : "the owner’s") : null;
  const figures = (p: string) => {
    if (!known) return null;
    try { return `${profileFor(settings).figureFolder(p)}/`; } catch { return null; }
  };
  const chapterRows: ChapterRow[] = mayAddChapters ? o.chapters.map((ch) => {
    const own = ch.parts.map((x) => x.path);
    const folders = own.map(figures).filter((f): f is string => !!f);
    return {
      slug: ch.slug, title: ch.title,
      removal: removalLines({
        pages: own, onWebsite: live, privatePages: new Set(own.filter((p) => !onWebsite(p))), others: ch.more.length,
        pictures: paths.filter((p) => folders.some((f) => p.startsWith(f))).length, computer: whose, only: o.chapters.length === 1,
      }),
    };
  }) : [];
  const pageName = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  // Plain links: a document page loads on its own, with its own script policy.
  const href = (p: string) => `/workspace/${packageId}/doc/${p.split("/").map(encodeURIComponent).join("/")}`;
  const historyHref = (p: string) => `/workspace/${packageId}/history/${p.split("/").map(encodeURIComponent).join("/")}`;

  // The Private tab's files (owner 2026-12-03): every file in private/files/ that isn't a page, with its size and when it
  // was added here (the upload ledger); and the ones added here and since deleted, to bring back from History.
  const sqlDb = directDb();
  const ledger = sqlDb ? await sqlDb.query<{ path: string; sha: string; at: string }>(
    `select path, sha, created_at::text as at from public.course_blobs where package_id = $1 and kind = 'file' order by created_at desc limit 500`, [packageId]).then((r) => r.rows).catch(() => []) : [];
  // Folders (owner 2026-12-05): a file's folder is the first part of its path under private/files/ (none: Unsorted); a
  // deeper file made outside Alembic is listed under its first part, its name the rest of its path.
  const inTree = new Set(paths);
  const treeShas = new Set(tree.filter((e) => isPrivateFilesPath(e.path)).map((e) => e.sha));
  const privateFiles: PrivateFileRow[] = tree.filter((e) => isPrivateFilesPath(e.path) && !kindOfPath(e.path)).sort((a, b) => a.path.localeCompare(b.path)).map((e) => {
    const rel = e.path.slice(PRIVATE_FILES_FOLDER.length + 1);
    const folder = privateFileFolder(e.path);
    // Moved here (the same bytes added elsewhere, no longer there): its versions before the move are at its old place.
    const before = ledger.find((r) => r.sha === e.sha && r.path !== e.path && !inTree.has(r.path));
    return {
      path: e.path, name: folder ? rel.slice(folder.length + 1) : rel, folder, nested: rel.split("/").length > 2, sha: e.sha, size: typeof e.size === "number" ? e.size : null,
      at: (ledger.find((r) => r.path === e.path && r.sha === e.sha) ?? ledger.find((r) => r.sha === e.sha))?.at ?? null,
      href: `/api/private-files/${encodeURIComponent(packageId)}/file/${rel.split("/").map(encodeURIComponent).join("/")}`,
      history: historyHref(e.path),
      before: before ? historyHref(before.path) : null,
    };
  });
  const recentCut = Date.now() - 10 * 60_000; // an upload still on its way in isn't "deleted"
  // Deleted: a place the ledger has, gone from the course, whose versions aren't in the course anywhere now (one moved
  // to a folder isn't deleted).
  const gone = new Map<string, { path: string; shas: Set<string>; old: boolean }>();
  for (const r of ledger) {
    if (inTree.has(r.path)) continue;
    const g = gone.get(r.path) ?? { path: r.path, shas: new Set<string>(), old: true };
    g.shas.add(r.sha);
    if (!(Date.parse(r.at) < recentCut)) g.old = false;
    gone.set(r.path, g);
  }
  const deletedFiles = [...gone.values()].filter((g) => g.old && ![...g.shas].some((x) => treeShas.has(x)))
    .slice(0, 30).map((g) => ({ name: g.path.split("/").pop()!, folder: privateFileFolder(g.path), history: historyHref(g.path) }));
  const privateLimit = sqlDb ? await privateFileLimitBytes(sqlDb) : 25 * 1024 * 1024;
  // Sources the teacher registers (contract draft 18): only when the course type keeps a register. Its file tasks (e.g.
  // "Use as a source") for the people who may start them, and a Source mark on what the register names, read at the
  // head (missing or unreadable: no marks). Alembic never writes the register and never reads a file to decide.
  const fileTasks = def?.sources && can(role as Role, "agent.talk") ? fileTasksFor(role as string, def).map((t) => ({ id: t.id, title: t.title, summary: t.summary })) : [];
  let marks: SourceMarks | null = null;
  if (def?.sources) {
    let text: string | null = null;
    try { text = await c.client.getFileAtRef(coords, def.sources.registry, head); } catch (e) { if (githubBusy(e)) throw e; text = null; }
    marks = sourceMarks(registeredSourcePaths(text) ?? [], paths.filter(isPrivateFilesPath));
  }
  // Private, in one place (owner 2026-12-05): its pages, its exams (with answer keys), its files.
  const privateExams = o.private.filter((x) => x.path.startsWith(`${EXAMS_FOLDER}/`));
  const privatePages = o.private.filter((x) => !x.path.startsWith(`${EXAMS_FOLDER}/`));
  sw.mark("privateLimit");
  const list = (items: Array<{ label: string; path: string }>) => (
    <ul className="mt-3 flex flex-wrap gap-1.5 text-sm">
      {/* 44 px to tap on a touch screen (the Private tab's controls beside them are too). */}
      {items.map((x) => <li key={x.path}><a className="part pointer-coarse:min-h-11" href={href(x.path)}>{x.label}</a></li>)}
    </ul>
  );

  // The course-wide tools beside the title (owner 2026-11-27): each opens its panel under the title; who sees each is
  // as before (Course options: owner and deputy; on my computer: the owner; Snapshots: everyone in the course).
  const tools: Tool[] = [
    ...(mayAddChapters ? [{
      id: "options" as const, label: "Course options",
      panel: (
        <div id="course-options" className="scroll-mt-20 text-sm" data-testid="course-options">
          <h2 className="text-base font-medium">Course options</h2>
          {detailRows.length ? (
            <section className="mt-3 text-sm" aria-labelledby="course-details" data-testid="course-details">
              <h3 id="course-details" className="font-medium">Course details</h3>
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
            <section className="mt-4 border-t border-edge-soft pt-3 text-sm" aria-labelledby="page-themes">
              <h3 id="page-themes" className="font-medium">Themes</h3>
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
      ),
    }] : []),
    ...(role === "owner" ? [{
      id: "computer" as const, label: "Work on it on your computer",
      ...(handout ? { state: handout.state === "returning" ? "being brought back" : "on your computer now" } : {}),
      panel: (
        <HandoutPanel packageId={packageId} out={handout ? { at: handout.at, returning: handout.state === "returning" } : null}
          lateOk={lastOut?.state === "taken-back" || lastOut?.state === "back" ? lastOut.state : null} maxBytes={HANDOUT_LIMITS.zipBytes} maxLabel="100 MB"
          takeBack={takeBackAction.bind(null, packageId)} />
      ),
    }] : []),
    {
      id: "snapshots" as const, label: "Snapshots",
      panel: (
        <div id="snapshots" className="scroll-mt-20" data-testid="snapshots">
          <h2 className="font-medium">Snapshots ({snaps.length})</h2>
          <p className="mt-1 text-sm text-muted">Name the course as it is now (for example “Fall 2026”), and later see what changed since.</p>
          <form action={createSnapshotAction.bind(null, packageId)} className="mt-2 flex flex-wrap gap-2">
            <input name="name" required maxLength={120} placeholder="Fall 2026" className="input min-w-0 flex-1 basis-40" />
            <SubmitButton className="btn btn-ghost" pending="Saving…">Save a snapshot</SubmitButton>
          </form>
          {snaps.length ? (
            <ul className="mt-3 space-y-1 text-sm">
              {snaps.map((sn) => (
                <li key={sn.slug}><Link prefetch={false} className="underline" href={`/workspace/${packageId}/snapshots/${sn.slug}`}>{sn.name}</Link> <span className="text-muted">· <LocalTime at={sn.created_at} /></span></li>
              ))}
            </ul>
          ) : null}
        </div>
      ),
    },
  ];
  const addChapters: Tool | null = mayAddChapters ? {
    id: "chapters", label: "Edit chapters",
    panel: (
      <div id="chapters" className="scroll-mt-20" data-testid="chapters-panel">
        {/* No title of its own (owner 2026-11-27): the page's Chapters heading right above names it (aria-labelledby). */}
        <p className="text-sm text-muted">Add chapters, rename them, put them in order or remove them. Each change is saved for everyone at once; the website follows at your next Publish.</p>
        {openChapters === "1" && message ? <p className="notice mt-2 text-sm" role="status" data-testid="chapters-message">{message}</p> : null}
        {chapterOutcome ? <p className={`mt-2 text-sm ${chapterOutcome.tone}`} role="status" data-testid="chapters-outcome">{chapterOutcome.text}</p> : null}
        {/* Add chapters first, then the chapters in order, then the removed ones (owner 2026-11-27). */}
        <ChapterList packageId={packageId} chapters={chapterRows} removed={removedList} nonce={randomUUID()} busy={chaptersBusy}>
      <section id="add-chapters" className="mt-3 scroll-mt-20" data-testid="add-chapters">
        <h3 className="font-medium">Add chapters</h3>
        <form action={addChaptersAction.bind(null, packageId)} className="mt-2 space-y-3">
          <label className="block text-sm text-muted">
            Chapter titles, one per line (paste a whole table of contents if you like). They are added at the end; their pages start as drafts.
            <textarea name="titles" rows={4} required className="input mt-1 w-full font-normal" placeholder={unitPlaceholder(settings)} />
          </label>
          <div className="text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" name="start" defaultChecked aria-describedby="start-hint" /> {startDocumentsText(settings)}
            </label>
            {startDocumentsHint(settings) ? <p id="start-hint" className="ml-6 mt-0.5 text-xs text-muted">{startDocumentsHint(settings)}</p> : null}
          </div>
          <SubmitButton className="btn btn-primary" pending="Adding…">Add</SubmitButton>
        </form>
      </section>
        </ChapterList>
      </div>
    ),
  } : null;

  sw.done();
  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <p className="studio-hide text-sm text-muted"><Link href="/workspace">← Your courses</Link></p>
      <CourseHead
        title={<h1 className="page-title min-w-0">{(course?.title as string | undefined) ?? "Course"}</h1>}
        below={<p className="mt-1 text-sm text-muted" data-testid="role">{ROLE_LINE[role as string] ?? ""}</p>}
        aside={(
          <nav className="studio-hide flex flex-wrap gap-2 text-sm" aria-label="This course">
            <Link className="btn btn-ghost btn-sm" href={`/workspace/${packageId}/assistant`} data-testid="assistant-link">Assistant</Link>
            <Link className="btn btn-ghost btn-sm" href={`/workspace/${packageId}/needs-you`}>Needs you</Link>
            <Link className="btn btn-ghost btn-sm" href={`/workspace/${packageId}/people`}>People</Link>
            <Link prefetch={false} className="btn btn-primary btn-sm" href={`/workspace/${packageId}/publish`}>Publish</Link>
          </nav>
        )}
        tools={tools}
        initial={themeOutcome || detailsOutcome || frontOutcome || openOptions === "1" ? "options" : null}
      />
      <RefreshWhile active={(open ?? []).length > 0} everyMs={3000} />
      {detailRows.length && detailRows.every((f) => !f.value.trim()) && !detailsOutcome ? (
        <p className="mt-3 text-sm text-muted" data-testid="details-empty">
          This course has no details yet ({detailRows.map((f) => f.label.toLowerCase()).join(", ")}), so Discover lists it without them.{" "}
          <a className="link-action" href="?o=1#course-details">Fill them in under Course options</a>.
        </p>
      ) : null}
      {message && !(openChapters === "1" && mayAddChapters) ? (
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
      {readyOffer && mayAddChapters ? (
        <form action={answerItemAction} className="notice mt-4 flex flex-wrap items-center gap-3" data-testid="bring-in-ready">
          <input type="hidden" name="packageId" value={packageId} />
          <input type="hidden" name="id" value={readyOffer.id} />
          <span>{readyOffer.count} {readyOffer.count === 1 ? "page was" : "pages were"} marked ready on the computer ({readyOffer.names.join(", ")}{readyOffer.count > readyOffer.names.length ? ", …" : ""}): mark {readyOffer.count === 1 ? "it" : "them"} completed?</span>
          <SubmitButton name="mark" className="btn btn-primary btn-sm" pending="Marking…" formAction={markBroughtInReadyAction.bind(null, packageId, readyOffer.id)}>Mark {readyOffer.count === 1 ? "it" : "them"} completed</SubmitButton>
          <SubmitButton name="not-now" className="underline text-sm" title="They stay drafts; you can mark pages completed one by one." pending="Saving…">Not now</SubmitButton>
        </form>
      ) : null}
      {/* The course at a glance (workspace UI v3 §8): progress, the website, and whole-course work with the assistant. */}
      {(() => {
        // Progress counts the pages listed on the website; planning pages (public, not listed) on their own.
        const pages = o.chapters.flatMap((ch) => [...ch.parts, ...ch.more]).filter((x) => isPage(x.path));
        const all = pages.filter((x) => onWebsite(x.path));
        const plan = pages.filter((x) => !onWebsite(x.path));
        const done = all.filter((x) => statusOf(status, x.path) === "completed").length;
        const planDone = plan.filter((x) => statusOf(status, x.path) === "completed").length;
        const pct = all.length ? Math.round((done / all.length) * 100) : 0;
        return (
          <section className="mt-6 grid gap-3 sm:grid-cols-3" data-testid="overview-summary">
            <div className="panel p-4">
              <p className="text-xs uppercase tracking-wide text-muted">Website pages completed</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{done}<span className="text-base font-normal text-muted"> of {all.length}</span></p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated" aria-hidden><div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} /></div>
              {plan.length ? (
                <p className="mt-2 text-xs text-muted" data-testid="planning-count" title={`${offWebsiteLabels(settings).join(", ")}: public when completed, not listed on the website`}>
                  Planning pages: {planDone} of {plan.length} completed. They are public · not listed: published when completed, kept out of the website’s lists.
                </p>
              ) : null}
            </div>
            <div className="panel p-4">
              <p className="text-xs uppercase tracking-wide text-muted">Website</p>
              {siteState.kind === "live" ? <p className="mt-1 text-sm text-ink">On the web: <a className="link-action" href={siteState.url} target="_blank" rel="noreferrer">open the website</a></p>
                : siteState.kind === "building" ? <p className="mt-1 text-sm text-ink">Being updated…</p>
                : siteState.kind === "failed" ? <p className="mt-1 text-sm text-warn">The last update didn’t finish.</p>
                : <p className="mt-1 text-sm text-muted">Not published yet.</p>}
              {lastPublished ? <p className="mt-1 text-xs text-muted">Last published <LocalTime at={lastPublished} /></p> : null}
              <a className="btn btn-ghost btn-sm mt-2" href={`/workspace/${packageId}/publish`}>Publish…</a>
            </div>
            <div className="panel p-4">
              <p className="text-xs uppercase tracking-wide text-muted">Assistant</p>
              <p className="mt-1 text-sm text-muted">Work across chapters: check, align, fill gaps.</p>
              <Link prefetch={false} className="btn btn-ghost btn-sm mt-2" href={`/workspace/${packageId}/assistant?at=course`} data-testid="ask-whole-course">Ask about the whole course</Link>
            </div>
          </section>
        );
      })()}
      {/* The course's files in one box with tabs (owner 2026-12-03), where Course-wide files was: above the chapters. */}
      <FilesTabs tabs={[
        {
          id: "course-wide", label: "Course-wide files", count: o.course.length, testId: "course-wide-files",
          panel: (
            <>
              <p className="text-sm text-muted">Documents for the whole course rather than one chapter.</p>
              {o.course.length ? list(o.course) : missingSiteDocs.length ? null : <p className="mt-3 text-sm text-muted" data-testid="course-wide-empty">No course-wide files yet.</p>}
              {missingSiteDocs.length ? (
                <div className="mt-3 flex flex-wrap gap-1.5" data-testid="course-wide-missing">
                  <span className="sr-only">Not started:</span>
                  {missingSiteDocs.map((d) => (
                    <form key={d.id} action={startSiteDocAction.bind(null, packageId, d.id)}>
                      <SubmitButton className="part part-missing font-medium text-accent" pending="Starting…">{`Start ${d.label}`}</SubmitButton>
                    </form>
                  ))}
                </div>
              ) : null}
            </>
          ),
        },
        {
          id: "private", label: "Private", count: o.private.length + privateFiles.length, testId: "instructor-only",
          panel: (
            <PrivatePanel packageId={packageId} pages={list(privatePages)} hasPages={privatePages.length > 0} pageCount={privatePages.length}
              exams={list(privateExams)} examCount={privateExams.length} examAction={startTermPageAction.bind(null, packageId, "exams", null)}
              kinds={def ? privatePageKinds(def).map((k) => ({ format: k.format, label: k.label })) : []}
              files={privateFiles} deleted={deletedFiles} limitBytes={privateLimit}
              mayEdit={can(role as Role, "edit.private")} mayDelete={can(role as Role, "delete.private")}
              startAction={startPrivatePageAction.bind(null, packageId)} deleteAction={deletePrivateFileAction.bind(null, packageId)}
              moveAction={movePrivateFileAction.bind(null, packageId)} fileTasks={fileTasks} marks={marks} />
          ),
        },
        ...(site.on ? [{
          id: "this-semester" as const, label: "This semester", count: termDocs.length + pastExamDocs.length + (docs.includes(HOME_PAGE) ? 1 : 0), testId: "this-semester",
          panel: (
            <>
              <FoldSection title={currentTerm ? <>Current term: {currentTerm.title}</> : "No current term yet"} count={termDocs.length ? (termDocs.length === 1 ? "1 page" : `${termDocs.length} pages`) : undefined} memory={`alembic.fold.${packageId}.term`} testId="term-section">
              <div className="flex flex-wrap items-center gap-3">
                {docs.includes(HOME_PAGE) ? <a className="part" href={href(HOME_PAGE)}>{statusOf(status, HOME_PAGE) === "completed" ? "✓ " : ""}Home page</a> : null}
                {mayAddChapters && site.terms.length > 1 ? (
                  <form action={setCurrentTermAction.bind(null, packageId)} className="flex flex-wrap items-center gap-2 text-sm sm:ml-auto">
                    <label className="sr-only" htmlFor="current-term">Current term</label>
                    <select id="current-term" name="term" defaultValue={site.current ?? ""} className="input py-1">{site.terms.map((t) => <option key={t.slug} value={t.slug}>{t.title}</option>)}</select>
                    <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Make current</SubmitButton>
                  </form>
                ) : null}
              </div>
              <p className="mt-1 text-sm text-muted">Anything for this term only: add any page here. Only the current term’s pages are on the website.</p>
              {currentTerm && !termDocs.length && !missingStarters.length ? <p className="mt-3 text-sm text-muted" data-testid="term-empty">No pages for this term yet.</p> : null}
              {!currentTerm ? <p className="mt-3 text-sm text-muted" data-testid="term-empty">{!mayAddChapters ? "No term yet." : site.terms.length > 1 ? "Make one of the terms current, or add one under New term." : "Add a term under New term to start its pages."}</p> : null}
              {termDocs.length || (currentTerm && missingStarters.length) ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
                  {termDocs.map((d) => <a key={d} className="part" href={href(d)}>{statusOf(status, d) === "completed" ? "✓ " : ""}{pageName(d)}</a>)}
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
                  <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…">Add page</SubmitButton>
                </form>
              ) : null}
              {mayAddChapters ? (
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
                <FoldSection title={<>Past exams <span className="text-xs font-normal text-muted">(public: on the website for students to review)</span></>} count={pastExamDocs.length ? (pastExamDocs.length === 1 ? "1 page" : `${pastExamDocs.length} pages`) : undefined} memory={`alembic.fold.${packageId}.past-exams`} testId="past-exams-section">
                <p className="mt-1 text-xs text-muted">Exams you're preparing, and answer keys, are private: they're under Private → Exams, never published.</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {pastExamDocs.map((d) => <a key={d} className="part" href={href(d)}>{statusOf(status, d) === "completed" ? "✓ " : ""}{pageName(d)}</a>)}
                  {currentTerm ? (
                    <form action={startTermPageAction.bind(null, packageId, "past-exams", null)} className="flex flex-wrap gap-2">
                      <input name="name" required maxLength={100} placeholder="Midterm 1 (2025)" aria-label="Name of the past exam page" className="input min-w-0 py-1" />
                      <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…">Add past exam</SubmitButton>
                    </form>
                  ) : null}
                </div>
                </FoldSection>
              </div>
            </>
          ),
        }] : []),
      ]} />
      {/* The chapters under their own heading, adding them a button beside it (owner 2026-11-27). */}
      {o.chapters.length || addChapters ? (
        <ChaptersHead tool={addChapters} initial={o.chapters.length <= 1 || openChapters === "1" || !!chapterOutcome}>
          {o.chapters.length ? (
            <p className="ml-auto flex items-center gap-4 text-xs text-muted" aria-hidden>
              <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-ok" />completed</span>
              <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-full border border-muted" />draft</span>
            </p>
          ) : null}
        </ChaptersHead>
      ) : null}
      <ol className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="chapters">
        {o.chapters.map((ch, k) => {
          const items = [...ch.parts, ...ch.more];
          // The chapter's progress is over its website pages; its planning pages are marked "public · not listed".
          const pages = items.filter((x) => isPage(x.path) && onWebsite(x.path));
          const done = pages.filter((x) => statusOf(status, x.path) === "completed").length;
          // "all completed" only when its planning pages are completed too (blind read 2): otherwise say which are.
          const planDrafts = items.filter((x) => isPage(x.path) && !onWebsite(x.path) && statusOf(status, x.path) !== "completed").length;
          return (
            <li key={ch.slug} className="panel flex min-w-0 flex-col p-4" data-testid={`chapter-${ch.slug}`}>
              <div className="flex items-baseline gap-2">
                <span className="w-5 shrink-0 text-right text-sm tabular-nums text-muted">{k + 1}</span>
                <h3 className="min-w-0 flex-1 font-medium leading-snug text-ink [overflow-wrap:anywhere]">{ch.title}</h3>
                {pages.length ? <span className={`shrink-0 whitespace-nowrap text-xs tabular-nums ${done === pages.length ? "text-ok" : "text-muted"}`} data-testid="completed-count" title={`${done} of ${pages.length} website page${pages.length === 1 ? "" : "s"} completed${planDrafts ? `; ${planDrafts} planning page${planDrafts === 1 ? "" : "s"} still draft` : ""}`}>{done === pages.length ? (planDrafts ? "website pages completed" : "all completed") : `${done} of ${pages.length} for the website`}</span> : null}
              </div>
              {pages.length ? <div className="ml-7 mt-2 h-1 overflow-hidden rounded-full bg-elevated" aria-hidden><div className="h-full rounded-full bg-ok" style={{ width: `${Math.round((done / pages.length) * 100)}%` }} /></div> : null}
              <ul className="ml-7 mt-3 flex flex-col gap-0.5 text-sm">
                {items.map((x) => {
                  const st = statusOf(status, x.path);
                  return (
                    <li key={x.path}>
                      <a className="flex items-center gap-2 rounded-md px-1.5 py-1 text-ink hover:bg-elevated" href={href(x.path)} title={st === "completed" ? "Completed" : st === "withdrawn" ? "Off the website" : "Draft"}>
                        <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${st === "completed" ? "bg-ok" : st === "withdrawn" ? "bg-warn" : "border border-muted"}`} />
                        <span className="min-w-0 flex-1 truncate">{x.label}</span>
                        {isPage(x.path) && !onWebsite(x.path) ? <span className="shrink-0 text-xs text-muted" title="A planning page: published when completed, not listed on the website">public · not listed</span> : null}
                        {notStarted.has(x.path) ? <span className="shrink-0 text-xs text-warn" data-testid="not-started" title="Not started: the page's text is still exactly the starter text">not started</span> : null}
                        <span className="sr-only">{st === "completed" ? "(completed)" : st === "withdrawn" ? "(off the website)" : "(draft)"}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
              {ch.missing.length ? (
                <div className="ml-7 mt-2 flex flex-wrap gap-1.5" data-testid="missing">
                  <span className="sr-only">Not started:</span>
                  {ch.missing.map((label) => (
                    <form key={label} action={startPartsAction.bind(null, packageId, ch.slug, partOf.get(label)!)}>
                      <SubmitButton className="part part-missing" pending={`Starting ${label}…`}>{`Start ${label.toLowerCase()}`}</SubmitButton>
                    </form>
                  ))}
                  {ch.missing.length > 1 ? (
                    <form action={startPartsAction.bind(null, packageId, ch.slug, "all")}>
                      <SubmitButton className="part part-missing font-medium text-accent" pending="Starting…">{`Start every document (${ch.missing.length} missing)`}</SubmitButton>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {o.chapters.length === 0 && docs.length === 0 ? <p className="mt-6 text-muted">No documents yet.</p> : null}
    </main>
  );
}

/** A GitHub rate limit shows as a calm page, not an error (RC.12). */
export default async function CourseHomeV3(props: Parameters<typeof CourseHomeV3Inner>[0]) {
  try {
    return await CourseHomeV3Inner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={"/workspace"} />;
  }
}
