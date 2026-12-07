"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { derivedDetails, generatedDocument, regenerate, coursePageTitle, isCoursePagePath, COURSE_PAGE_TITLE_MAX, siteTypeOf, SITE_TYPES, siteTypeKeyOf, fillStarter, websiteTheme, type SiteType, type DocumentDefinition, addonDef, can, COURSE_WEBSITE, profileFor, type ContentProfile, EXAMS_FOLDER, PAST_EXAMS_FOLDER, newDocId, termFolder, termPageStarter, termSlug, WorkingManifestV3Schema, type Role } from "@alembic/package-contract";
import { parseFrontPage } from "@alembic/package-ops/front-page";
import { frontPagePreviewFacts, type FrontPagePreviewFacts } from "@/lib/front-page-facts";
import { checkCourseDetails, chapterParts, chapterPartPath, chapterPartText, withTheme, enqueueSync, MAX_NEW_CHAPTERS, parseCourseOp, SyncRefused, type ChapterPart, type CourseOp } from "@alembic/package-ops";
import { courseOpLanded, queueCourseOp } from "@/lib/course-op";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { carrierThemes } from "@/lib/carrier-themes";
import { DETAILS_AFTER_PUBLISH } from "@/lib/details-outcome";
import { CHAPTERS_TAG } from "@/lib/chapter-outcome";
import { settingsReturnHref } from "@/lib/course-sections";
import { renameV3Course } from "@/lib/rename-course-v3";
import { flushDiscovery } from "@/lib/discovery-flush";

/**
 * Back to the section page the action was started from (course-map-v3 §2: Course, Chapters, a chapter, This semester,
 * Private → Exams), or to Settings on the course home (`where` "settings"; `at`: a part's anchor, for its tab), saying
 * how it went; the panel is read again too (its marks and counts).
 */
const back = (packageId: string, msg?: string, where = "course", at?: string) => {
  if (where === "settings") return backToSettings(packageId, msg, at);
  revalidatePath(`/workspace/${packageId}`, "layout");
  return redirect(`/workspace/${packageId}/s/${where}${msg ? `?m=${encodeURIComponent(msg)}` : ""}${at ? `#${at}` : ""}`);
};

/** Back to This semester (a term's pages, its past exams). */
const backToSemester = (packageId: string, msg?: string) => back(packageId, msg, "semester");

/**
 * Back to Settings on the course home (owner 2026-12-06), at the tab that holds `at` (its part's anchor:
 * `course-details`, `front-page` …): `/course?tab=…&m=…#settings`, the outcome shown inside Settings (UI-3).
 */
function backToSettings(packageId: string, msg?: string, at?: string): never {
  revalidatePath(`/workspace/${packageId}`, "layout");
  return redirect(settingsReturnHref(packageId, null, at, msg));
}

/** Back to Chapters (its line says how the action went; `msg`: why nothing was sent). */
const backToChapters = (packageId: string, msg?: string) => back(packageId, msg, "chapters");

/** A GitHub rate limit inside an action becomes a message on the page, not an error page (RC.12). */
async function withGithub(packageId: string, fn: () => Promise<void>, where = "course", at?: string): Promise<void> {
  try {
    await fn();
  } catch (e) {
    if (!githubBusy(e)) throw e; // includes Next's redirects
    back(packageId, "GitHub is limiting how often Alembic may read this course right now; nothing was changed. Please try again in a few minutes.", where, at);
  }
}

async function member(packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/course`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { user: user!, role: (role ?? "none") as Role };
}

/**
 * Add chapters to the end of the course, as drafts (RC.26): one title per line, so a whole table of contents
 * goes in at once. With `start`, each new chapter's documents are all started too. Owner or deputy: the chapter
 * list is a course setting, changed by compare-and-swap like a status change.
 */
export async function addChaptersAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToChapters(packageId, "Only the owner or deputy adds chapters.");
  const titles = String(form.get("titles") ?? "").split(/\r?\n/).map((t) => t.trim()).filter(Boolean);
  const start = form.get("start") === "on";
  if (!titles.length) backToChapters(packageId, "Write at least one chapter title.");
  if (titles.length > MAX_NEW_CHAPTERS) backToChapters(packageId, `That's more than ${MAX_NEW_CHAPTERS} chapters at once. Add them in smaller groups.`);
  // A course operation (contract v3 §13): the worker adds them to the course as it is then (each with at least its study guide).
  if (!(await queueCourseOp(packageId, user.id, { op: "addChapters", titles, startParts: start }))) backToChapters(packageId, "Chapters can't be added right now.");
  const n = titles.length;
  backToChapters(packageId, `${n === 1 ? "The chapter is" : `${n} chapters are`} being added${start ? (n === 1 ? " with its parts" : " with their parts") : ""}; ${n === 1 ? "it appears" : "they appear"} here in a few seconds (up to a minute when the course is busy).`);
}

/** Start one missing part of a chapter, or all of them (RC.26): each from its starting text, as a new document. */
export async function startPartsAction(packageId: string, slug: string, which: ChapterPart | "all"): Promise<void> {
  const here = /^[a-z0-9-]{1,60}$/.test(slug) ? `chapters/${slug}` : "chapters";
  return withGithub(packageId, async () => {
    const { user } = await member(packageId);
    const sql = directDb();
    const c = await courseRepo(packageId);
    if (!sql || !c || !/^[a-z0-9-]{1,60}$/.test(slug)) back(packageId, "That chapter can't be changed here.", here);
    const head = await c!.repo.head();
    const m = WorkingManifestV3Schema.parse(JSON.parse((await c!.repo.readFile(head, "alembic.json")) ?? "null"));
    const ch = m.units.find((x) => x.slug === slug);
    if (!ch) back(packageId, "That chapter isn't in the course.", here);
    const { paths } = await c!.client.listTree({ owner: c!.owner, repo: c!.name }, head);
    const have = new Set(paths);
    // The course's own type's parts (one this Alembic doesn't carry: nothing can be started).
    let profile: ContentProfile;
    try { profile = profileFor(m); } catch { back(packageId, "This course's type isn't one this Alembic has, so its parts can't be started here.", here); }
    const files = chapterParts(profile!).filter(({ part }) => which === "all" || part === which)
      .map(({ part }) => ({ path: chapterPartPath(part, slug, profile!), part }))
      .filter((x) => !have.has(x.path))
      .map((x) => ({ path: x.path, baseVersion: null, text: chapterPartText(x.part, ch!.title, newDocId(), profile!, m.options?.themes) }));
    if (!files.length) back(packageId, "That's already started.", here);
    try {
      await enqueueSync(sql!, { actorId: user.id, packageId, syncId: randomUUID(), files, fromOpenEditor: false });
    } catch (e) {
      back(packageId, e instanceof SyncRefused ? `Not allowed: ${e.reason}` : "Couldn't reach Alembic.", here);
    }
    back(packageId, `${files.length === 1 ? "It is" : "They are"} being started; ${files.length === 1 ? "it appears" : "they appear"} here in a few seconds (up to a minute when the course is busy).`, here);
  }, here);
}

/**
 * Start one of the course type's course-wide documents that the course doesn't have yet (owner 2026-12-05: a new
 * course had no course map and no way to make one): from the type's starter, titled with the course, as one saved
 * change. A kind the type keeps for the owner or deputy (`who: "lead"`) is theirs to start; a fixed kind never.
 * Its theme: a themed kind the course's theme for it, a "front" kind the website's (contract draft 17), plain none.
 */
export async function startSiteDocAction(packageId: string, docId: string): Promise<void> {
  return withGithub(packageId, async () => {
    const { user, role } = await member(packageId);
    const sql = directDb();
    const c = await courseRepo(packageId);
    if (!sql || !c) back(packageId, "That can't be started right now; try again.");
    const head = await c!.repo.head();
    const m = WorkingManifestV3Schema.parse(JSON.parse((await c!.repo.readFile(head, "alembic.json")) ?? "null"));
    const type = SITE_TYPES.get(siteTypeKeyOf(m));
    if (!type) back(packageId, "This course's type isn't one this Alembic has, so its pages can't be started here.");
    const d = type!.definition.documents.find((x) => x.id === docId && x.scope === "site");
    if (!d || d.who === "fixed") back(packageId, "This course has no such course-wide page to start.");
    if (d!.who === "lead" ? !can(role, "edit.course-files") : !can(role, "edit.materials")) back(packageId, d!.who === "lead" ? `Only the owner or deputy starts the ${d!.label.toLowerCase()}.` : "Only the course's editors start its pages.");
    const { paths } = await c!.client.listTree({ owner: c!.owner, repo: c!.name }, head);
    if (paths.includes(d!.path)) back(packageId, `The course already has its ${d!.label.toLowerCase()}.`);
    const starter = d!.starter ? type!.files[d!.starter] : undefined;
    let text = starter !== undefined ? fillStarter(starter, m.title, newDocId(), "Untitled")
      : `{{nyml\nkind: document\nformat: 1\ntitle: ${fillStarter("{{title}}", d!.label, "", "Untitled")}\nuid: ${newDocId()}\n}}\n`;
    const look = d!.look ?? "themed";
    const theme = look === "front" ? websiteTheme(type!.definition, m.options?.themes) : look === "themed" ? (m.options?.themes as Record<string, string> | undefined)?.[d!.id] : undefined;
    if (theme) text = withTheme(text, theme);
    // The type's generated block (course-map-v3 §4.2): a starter with its markers starts with the course's chapters.
    const gen = generatedDocument(type!.definition);
    if (gen && gen.doc.id === d!.id) {
      const r = regenerate(text, gen.spec, m.units);
      if (r.state === "written") text = r.text;
    }
    try {
      await enqueueSync(sql!, { actorId: user.id, packageId, syncId: randomUUID(), files: [{ path: d!.path, baseVersion: null, text }], fromOpenEditor: false });
    } catch (e) {
      back(packageId, e instanceof SyncRefused ? `Not allowed: ${e.reason}` : "Couldn't reach Alembic.");
    }
    back(packageId, `The ${d!.label.toLowerCase()} is being started; it appears in the list in a few seconds.`);
  });
}

/** A course option (owner or deputy): "an edit returns a completed page to draft" (owner's ruling 2026-10-30, default off). */
export async function setEditReturnsToDraftAction(packageId: string, value: boolean): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToSettings(packageId, "Only the owner or deputy changes the course's options.", "editing");
  if (!(await queueCourseOp(packageId, user.id, { op: "setOption", option: "editReturnsToDraft", value }, "option"))) backToSettings(packageId, "That can't be changed right now; try again.", "editing");
  backToSettings(packageId, value ? "From now on, an edit returns a completed page to draft." : "Edits no longer change a page's status.", "editing");
}

/**
 * The course's theme for one kind of page (owner 2026-11-26; owner or deputy): every page of that kind gets it in its
 * header, pages with their own theme too, as one saved change, and new pages of that kind start with it. The kinds are
 * the course type's; the themes, the installed editors'. The worker applies it at the course as it is then.
 */
export async function applyThemeAction(packageId: string, doc: string, form: FormData): Promise<void> {
  return withGithub(packageId, async () => {
    const { user, role } = await member(packageId);
    if (!can(role, "edit.course-files")) backToSettings(packageId, "Only the owner or deputy changes the course's themes.", "page-themes");
    const c = await courseRepo(packageId);
    if (!c) backToSettings(packageId, "That can't be changed right now; try again.", "page-themes");
    const head = await c!.repo.head();
    let kind: DocumentDefinition | undefined;
    try {
      kind = siteTypeOf(JSON.parse((await c!.repo.readFile(head, "alembic.json")) ?? "null") as { type?: unknown }).definition.documents.find((d) => d.id === doc);
    } catch (e) {
      if (githubBusy(e)) throw e;
      kind = undefined;
    }
    if (!kind) backToSettings(packageId, "This course has no such kind of page.", "page-themes");
    // A plain kind (contract draft 16, owner 2026-12-04) takes no theme: its pages are shown plain.
    if (kind!.look === "plain") backToSettings(packageId, `${kind!.label} pages are shown plain; they take no theme.`, "page-themes");
    if (kind!.look === "front") backToSettings(packageId, `${kind!.label} takes the website's theme; choose it for the kind the website follows.`, "page-themes");
    const theme = String(form.get("theme") ?? "");
    const found = (await carrierThemes())[kind!.format].themes.find((t) => t.id === theme);
    if (!found) backToSettings(packageId, "Choose one of the themes in the list.", "page-themes");
    if (!(await queueCourseOp(packageId, user.id, { op: "applyTheme", doc: kind!.id, theme: found!.id, name: found!.name }, `theme:${kind!.id}`))) backToSettings(packageId, "That can't be changed right now; try again.", "page-themes");
    backToSettings(packageId, `Applying “${found!.name}” to every ${kind!.label.toLowerCase()} page. In a few seconds, this page says what changed.`, "page-themes");
  }, "settings", "page-themes");
}

/** Back to Settings at the Front page (its line says how the save went). */
const backToFrontPage = (packageId: string, msg?: string) => backToSettings(packageId, msg, "front-page");

/**
 * Save the website's front page (owner 2026-11-28; owner or deputy): the template and the blocks as chosen in
 * Course options → Front page, as one `setFrontPage` course operation (one commit of alembic.json). The shape is
 * checked here and again by the worker, which also checks the page kinds against the course's type.
 */
export async function saveFrontPageAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToFrontPage(packageId, "Only the owner or deputy changes the website's front page.");
  let raw: unknown = null;
  try { raw = JSON.parse(String(form.get("frontPage") ?? "null")); } catch { raw = null; }
  const fp = parseFrontPage(raw);
  if (!fp) backToFrontPage(packageId, "That front page can't be saved; nothing was changed. Please choose again.");
  if (!(await queueCourseOp(packageId, user.id, { op: "setFrontPage", template: fp!.template, blocks: fp!.blocks }, "frontpage"))) backToFrontPage(packageId, "That can't be saved right now; try again.");
  backToFrontPage(packageId);
}

/** The live preview's facts (owner or deputy), read when the Front page panel is first shown. */
export async function frontPagePreviewAction(packageId: string): Promise<FrontPagePreviewFacts | null> {
  const { role } = await member(packageId);
  if (!can(role, "edit.course-files")) return null;
  try {
    return await frontPagePreviewFacts(packageId);
  } catch (e) {
    if (githubBusy(e)) return null;
    throw e;
  }
}

/**
 * The course's details (owner 2026-11-26; owner or deputy): the fields its type declares, as typed in Course options.
 * Checked here against the type's definition (each field's bound and kind); only the details that differ from what
 * the form was filled with are sent, as one course operation (`setCourseDetails`: one commit of the settings, a
 * History line naming them). Discover, the course page and the website show them after the next Publish.
 */
export async function saveCourseDetailsAction(packageId: string, form: FormData): Promise<void> {
  return withGithub(packageId, async () => {
    const { user, role } = await member(packageId);
    if (!can(role, "edit.course-files")) backToSettings(packageId, "Only the owner or deputy changes the course's details.", "course-details");
    const c = await courseRepo(packageId);
    if (!c) backToSettings(packageId, "That can't be saved right now; try again.", "course-details");
    let def: SiteType | undefined;
    try {
      def = siteTypeOf(JSON.parse((await c!.repo.readFile(await c!.repo.head(), "alembic.json")) ?? "null") as { type?: unknown }).definition;
    } catch (e) {
      if (githubBusy(e)) throw e;
      def = undefined;
    }
    if (!def?.details?.length) backToSettings(packageId, "This course's type has no details to fill in.", "course-details");
    const given: Record<string, string> = {};
    const was: Record<string, string> = {};
    for (const d of def!.details!) {
      const v = form.get(`detail:${d.id}`);
      if (typeof v === "string") given[d.id] = v;
      const w = form.get(`was:${d.id}`);
      was[d.id] = typeof w === "string" ? w : "";
    }
    const r = checkCourseDetails(def, given, was);
    if (!r.ok) backToSettings(packageId, `Nothing was saved. ${r.problems.map((p) => p.message).join(" ")}`, "course-details");
    const changed = (r as { changed: Record<string, string> }).changed;
    if (!Object.keys(changed).length) backToSettings(packageId, "Nothing to save: the details are as they were.", "course-details");
    if (!(await queueCourseOp(packageId, user.id, { op: "setCourseDetails", details: changed }, "details"))) backToSettings(packageId, "That can't be saved right now; try again.", "course-details");
    backToSettings(packageId, `Saving the course details. ${DETAILS_AFTER_PUBLISH}`, "course-details");
  }, "settings", "course-details");
}

/**
 * How a detail the course type takes from a page is filled (course-map-v3 §4.1; owner or deputy): "from" its page's
 * section (its one home from then on; it shows from the next Publish), or "typed" in Settings again. `back`: where the
 * person was (Settings, or the Publish page's offer).
 */
export async function setDetailSourceAction(packageId: string, id: string, source: "typed" | "from", back: "settings" | "publish" = "settings"): Promise<void> {
  const { user, role } = await member(packageId);
  const done = (msg: string): never => {
    if (back === "publish") {
      revalidatePath(`/workspace/${packageId}`, "layout");
      return redirect(`/workspace/${packageId}/publish?m=${encodeURIComponent(msg)}`);
    }
    return backToSettings(packageId, msg, "course-details");
  };
  if (!can(role, "edit.course-files")) done("Only the owner or deputy changes where the course's details come from.");
  const op = parseCourseOp({ op: "setDetailSource", id, source });
  if (!op) done("This course's type doesn't take that detail from a page.");
  if (!(await queueCourseOp(packageId, user.id, op!, "detailsource"))) done("That can't be changed right now; try again.");
  // The words are the course type's (its detail's and page's labels); Alembic names neither.
  const d = [...SITE_TYPES.values()].flatMap((t) => derivedDetails(t.definition)).find((x) => x.detail.id === id);
  const what = (d?.detail.label ?? "detail").toLowerCase();
  const page = (d?.docLabel ?? "page").toLowerCase();
  done(source === "from"
    ? `Saving: from the next Publish, the ${what} is taken from the ${page}'s “${d?.heading ?? ""}”, and Discover and the website show it. Edit it in the ${page}.`
    : `Saving: the ${what} is typed here again; the text you typed before is back in its field.`);
}

/** The course-website add-on on or off (owner or deputy; course-website-addon §4). */
export async function setCourseWebsiteAction(packageId: string, on: boolean): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToSettings(packageId, "Only the owner or deputy changes the course's options.", "website");
  if (!(await queueCourseOp(packageId, user.id, { op: "setAddon", addon: "course-website", on }, "addon"))) backToSettings(packageId, "That can't be changed right now; try again.", "website");
  backToSettings(packageId, on ? "Semester pages are being turned on: This semester appears in the list in a few seconds." : "Semester pages are off; their pages stay in the course but aren't published.", "website");
}

/**
 * The course's licence (Settings → Details & licence; course-map-v3 §3): the owner only, one of the course type's
 * licences (`setLicense`: the licence and citation files change in the same commit, a History line names it). It takes
 * effect at the next Publish. The worker re-checks the right, the type's list and, for an adapted course, what the
 * original's licence allows.
 */
export async function setLicenseAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "license.change")) backToSettings(packageId, "Only the owner changes the licence.", "licence");
  const license = String(form.get("license") ?? "");
  if (license === String(form.get("was") ?? "")) backToSettings(packageId, "That is already the course's licence; nothing was changed.", "licence");
  const op = parseCourseOp({ op: "setLicense", license });
  if (!op) backToSettings(packageId, "Choose one of the licences in the list.", "licence");
  if (!(await queueCourseOp(packageId, user.id, op!, "licence"))) backToSettings(packageId, "That can't be changed right now; try again.", "licence");
  backToSettings(packageId, undefined, "licence");
}

/** Rename the course (Settings → Details & licence; owner or deputy): the same course operation as the workspace's rename. */
export async function renameCourseAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  const raw = String(form.get("title") ?? "");
  if (raw.replace(/\s+/g, " ").trim() === String(form.get("was") ?? "")) backToSettings(packageId, "That is already the course's title; nothing was changed.", "course-title");
  let r: Awaited<ReturnType<typeof renameV3Course>>;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: row } = await supabase.from("packages").select("manifest").eq("id", packageId).maybeSingle();
    r = await renameV3Course(raw, {
      role,
      queue: (op) => queueCourseOp(packageId, user.id, op, "title"),
      project: async (t) => !(await supabase.from("packages").update({ title: t, ...(row?.manifest && typeof row.manifest === "object" ? { manifest: { ...(row.manifest as object), title: t } } : {}) }).eq("id", packageId)).error,
    });
    // The workspace's copy of the settings changed: Discover's queue is drained after it (as every writer of it does).
    if (r.ok) await flushDiscovery(supabase, packageId);
  } catch (e) {
    // A title that isn't one (empty, too long): the rename's own plain message.
    r = { ok: false, error: e instanceof Error && e.message ? e.message : "That title can't be used." };
  }
  if (!r.ok) backToSettings(packageId, r.error, "course-title");
  revalidatePath("/workspace");
  backToSettings(packageId, undefined, "course-title");
}

/** Add a term, optionally from the current term's pages (owner or deputy; course-website-addon §2). */
export async function addTermAction(packageId: string, copyFrom: string | null, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToSemester(packageId, "Only the owner or deputy adds terms.");
  const title = String(form.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  if (!title) backToSemester(packageId, "Give the term a name, for example “Spring 2027”.");
  const copy = form.get("copy") === "on" && copyFrom ? copyFrom : undefined;
  if (!(await queueCourseOp(packageId, user.id, { op: "addTerm", title, makeCurrent: form.get("current") === "on", ...(copy ? { copyFrom: copy } : {}) }, "term"))) backToSemester(packageId, "That can't be changed right now; try again.");
  backToSemester(packageId, `Adding “${title}”${copy ? " with copies of this term's pages (as drafts)" : ""}.`);
}

export async function setCurrentTermAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToSemester(packageId, "Only the owner or deputy changes the current term.");
  const slug = String(form.get("term") ?? "");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) backToSemester(packageId, "Choose a term.");
  if (!(await queueCourseOp(packageId, user.id, { op: "setCurrentTerm", slug }, "term"))) backToSemester(packageId, "That can't be changed right now; try again.");
  backToSemester(packageId, "Changed the current term; the website shows it after the next Publish.");
}

/**
 * Start a page in this term's folder, its Past exams (public, for students to review), or the private Exams folder
 * (owner 2026-12-05: exams and answer keys are private, listed under Private): a recommended one (syllabus …) or any
 * name. It starts as a draft; never over a file that is there. Anyone who may edit the course (the write path re-checks).
 */
export async function startTermPageAction(packageId: string, where: "term" | "past-exams" | "exams", starter: string | null, form: FormData | null): Promise<void> {
  const backHere = (msg: string) => (where === "exams" ? back(packageId, msg, "private/exams") : backToSemester(packageId, msg));
  return withGithub(packageId, async () => {
    const { user } = await member(packageId);
    const sql = directDb();
    const c = await courseRepo(packageId);
    if (!sql || !c) backHere("That can't be done right now.");
    const head = await c!.repo.head();
    const m = WorkingManifestV3Schema.parse(JSON.parse((await c!.repo.readFile(head, "alembic.json")) ?? "null"));
    const term = m.terms?.find((t) => t.slug === m.currentTerm);
    if (where !== "exams" && !term) backHere("Add a term first.");
    // The course website add-on's starters (its row in the add-on registry).
    const rec = starter ? addonDef(COURSE_WEBSITE)?.starters.find((s) => s.id === starter) : undefined;
    const name = rec ? rec.file : `${termSlug(String(form?.get("name") ?? "")) || "page"}.md`;
    const label = rec ? rec.label : String(form?.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 100) || "Page";
    const folder = where === "term" ? termFolder(term!.slug) : where === "past-exams" ? `${termFolder(term!.slug)}${PAST_EXAMS_FOLDER}/` : `${EXAMS_FOLDER}/`;
    const path = `${folder}${name}`;
    if ((await c!.repo.readFile(head, path)) !== null) backHere(`${label} is already there.`);
    const text = termPageStarter(label, where === "term" ? term!.title : where === "past-exams" ? `${term!.title} · Past exams` : "Exams", newDocId(), rec?.body ?? "");
    try {
      await enqueueSync(sql!, { actorId: user.id, packageId, syncId: randomUUID(), files: [{ path, baseVersion: null, text }], fromOpenEditor: false });
    } catch (e) {
      backHere(e instanceof SyncRefused ? `Not allowed: ${e.reason}` : "Couldn't reach Alembic.");
    }
    backHere(`${label} is being started; it appears here in a few seconds.`);
  }, where === "exams" ? "private/exams" : "semester");
}

/* -------------------------------------------------------------------------- *
 * Chapters from the overview (owner 2026-11-27): rename, move up / down, remove, bring back. Owner or deputy (the
 * committer re-checks `edit.course-files` when it runs). Each is one course operation, named by the chapter's place
 * name (never its position), so a change someone made meanwhile can't make it act on another chapter. `nonce`: one per
 * rendering of the overview, so a double click (or a form sent twice) is one queued change, never two.
 * -------------------------------------------------------------------------- */

const NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The most characters a chapter title has (the course operation's own bound). */
const CHAPTER_TITLE_MAX = 200;

async function queueChapterOp(packageId: string, raw: CourseOp, nonce: string, verb: string): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToChapters(packageId, "Only the owner or deputy changes the chapters.");
  const op = parseCourseOp(raw);
  if (!op || !NONCE.test(nonce)) backToChapters(packageId, "That chapter can't be changed here. Reload the page and try again.");
  let queued = false;
  try {
    queued = await queueCourseOp(packageId, user.id, op!, CHAPTERS_TAG, `${nonce}:${verb}:${"slug" in op! ? op!.slug : ""}`);
  } catch {
    queued = false;
  }
  if (!queued) backToChapters(packageId, "That can't be changed right now; nothing was changed. Please try again.");
  backToChapters(packageId);
}

/** Rename a chapter: its title only (its pages and their addresses stay). Spaces are collapsed; 1 to 200 characters. */
export async function renameChapterAction(packageId: string, slug: string, nonce: string, form: FormData): Promise<void> {
  const raw = String(form.get("title") ?? "");
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) backToChapters(packageId, "Give the chapter a title; nothing was changed.");
  if (title.length > CHAPTER_TITLE_MAX) backToChapters(packageId, `A chapter title has at most ${CHAPTER_TITLE_MAX} characters; nothing was changed.`);
  if (title === String(form.get("was") ?? "")) backToChapters(packageId, "That is already its title; nothing was changed.");
  await queueChapterOp(packageId, { op: "renameChapter", slug, title }, nonce, "rename");
}

/**
 * Move a chapter one place up or down: next to the chapter the person saw there (`beside`), wherever that one is when
 * the change goes in. `toIndex`: where that was, kept for the operation's shape.
 */
export async function moveChapterAction(packageId: string, slug: string, dir: "up" | "down", beside: string, toIndex: number, nonce: string): Promise<void> {
  await queueChapterOp(packageId, { op: "moveChapter", slug, toIndex: Math.max(0, toIndex), ...(dir === "up" ? { before: beside } : { after: beside }) }, nonce, `move-${dir}`);
}

/**
 * Bring the course map's chapter list up to date (course-map-v3 §4.2; owner or deputy): the teacher's confirmation
 * after seeing the list before and after; the first time, the list's markers are added. Never done as a side effect.
 */
export async function refreshGeneratedBlockAction(packageId: string, form: FormData): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToChapters(packageId, "Only the owner or deputy changes the course's chapter list.");
  if (form.get("confirmed") !== "yes") backToChapters(packageId, "Nothing was changed: confirm it in the box that shows the list.");
  const op = parseCourseOp({ op: "refreshGeneratedBlock" });
  if (!op) backToChapters(packageId, "This course's type keeps no chapter list in a page.");
  const key = randomUUID();
  if (!(await queueCourseOp(packageId, user.id, op!, "chapterlist", key))) backToChapters(packageId, "That can't be changed right now; try again.");
  const landed = await courseOpLanded(packageId, "chapterlist", key, 12_000);
  if (landed.state === "refused") backToChapters(packageId, `Nothing was changed: ${landed.why ?? "the list couldn't be written"}.`);
  const page = ([...SITE_TYPES.values()].map((t) => generatedDocument(t.definition)).find(Boolean)?.doc.label ?? "page").toLowerCase();
  backToChapters(packageId, landed.state === "done" ? `Done: the ${page}'s chapter list now follows your chapters.` : `The ${page}'s chapter list is being brought up to date; it shows in a few seconds.`);
}

/** Remove a chapter and its pages, only from the confirmation (it sends `confirmed`). */
export async function removeChapterAction(packageId: string, slug: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") backToChapters(packageId, "Nothing was removed: confirm it in the box that asks.");
  // The title the person saw goes with it: a chapter renamed or replaced at that place meanwhile is not removed.
  const was = String(form.get("was") ?? "");
  await queueChapterOp(packageId, { op: "removeChapter", slug, ...(was ? { was } : {}) }, nonce, "remove");
}

/**
 * Bring a removed chapter back (Removed chapters in the Chapters panel): from the course as it was just before that
 * removal, at its old place (after the chapter that was before it, else its old number), its pages with their statuses. Keyed by the removal, so it is asked for once.
 */
export async function restoreRemovedChapterAction(packageId: string, removalId: string): Promise<void> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) backToChapters(packageId, "Only the owner or deputy brings a chapter back.");
  const sql = directDb();
  if (!sql || !/^[0-9a-f-]{36}$/i.test(removalId)) backToChapters(packageId, "That chapter can't be brought back here.");
  const { rows } = await sql!.query<{ op: { op?: string; slug?: string } | null; base: string | null }>(
    `select payload->'op' as op, result->>'base' as base from public.write_queue
      where id = $1::uuid and package_id = $2 and kind = 'courseop' and status = 'done'`, [removalId, packageId]).catch(() => ({ rows: [] as Array<{ op: { op?: string; slug?: string } | null; base: string | null }> }));
  const r = rows[0];
  if (!r || r.op?.op !== "removeChapter" || typeof r.op.slug !== "string" || !r.base || !/^[0-9a-f]{40}$/.test(r.base)) backToChapters(packageId, "That removal can't be found any more.");
  const op = parseCourseOp({ op: "restoreChapter", slug: r!.op!.slug, fromCommit: r!.base });
  if (!op) backToChapters(packageId, "That chapter can't be brought back here.");
  let queued = false;
  try {
    queued = await queueCourseOp(packageId, user.id, op!, CHAPTERS_TAG, `restore:${removalId}`);
  } catch {
    // The same removal brought back by someone else already (its key is theirs): that request stands.
    backToChapters(packageId, "Someone has already asked to bring that chapter back; it appears in a few seconds.");
  }
  if (!queued) backToChapters(packageId, "That can't be done right now; nothing was changed. Please try again.");
  backToChapters(packageId);
}

/* -------------------------------------------------------------------------- *
 * The course's own pages (owner 2026-12-06: Course → ✎ Add a course page): add one with any title, rename it, move it
 * up or down, remove it. Owner or deputy (`edit.course-files`; the committer checks again when it runs). Each is one
 * course operation (the page and its place in the list in one saved change), named by the page's path, never its
 * position; `nonce`: one per rendering of the Course page, so a form sent twice is one queued change.
 * -------------------------------------------------------------------------- */

/** The queue key's tag for the course's own pages (stored as `courseop:course-pages:…`). */
const COURSE_PAGES_TAG = "course-pages";
const docHref = (packageId: string, path: string) => `/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Queue one course-page operation and wait a little for it: the outcome line says what happened (or that it is on its way). */
async function queueCoursePageOp(packageId: string, raw: CourseOp, nonce: string, verb: string, waiting: string): Promise<{ result: Record<string, unknown> } | null> {
  const { user, role } = await member(packageId);
  if (!can(role, "edit.course-files")) back(packageId, "Only the owner or deputy changes the course’s own pages.", "course", "add");
  const op = parseCourseOp(raw);
  if (!op || !NONCE.test(nonce)) back(packageId, "That page can't be changed here. Reload the page and try again.", "course", "add");
  const key = `${nonce}:${verb}:${"path" in op! ? op!.path : ""}`;
  let queued = false;
  try {
    queued = await queueCourseOp(packageId, user.id, op!, COURSE_PAGES_TAG, key);
  } catch {
    queued = false;
  }
  if (!queued) back(packageId, "That can't be done right now; nothing was changed. Please try again.", "course", "add");
  const out = await courseOpLanded(packageId, COURSE_PAGES_TAG, key, 12_000);
  if (out.state === "refused") back(packageId, `Nothing was changed: ${out.why ?? "the course didn't take it"}.`, "course", "own-pages");
  if (out.state === "waiting") back(packageId, waiting, "course", "own-pages");
  return out.state === "done" ? { result: out.result } : null;
}

/**
 * Add a course page with any title (owner 2026-12-06): `pages/<slug>.md` at the end of the course's own pages, as a
 * draft; then open it in the editor once it is in the course (or say it is on its way).
 */
export async function addCoursePageAction(packageId: string, nonce: string, form: FormData): Promise<void> {
  const title = coursePageTitle(String(form.get("title") ?? ""));
  if (!title) back(packageId, "Give the page a title; nothing was added.", "course", "add");
  const done = await queueCoursePageOp(packageId, { op: "addCoursePage", title }, nonce, "add", `“${title}” is being added; it appears here in a few seconds (up to a minute when the course is busy).`);
  const files = Array.isArray(done?.result.files) ? (done!.result.files as Array<{ path?: unknown }>) : [];
  const path = files.map((f) => f.path).find((p): p is string => typeof p === "string" && isCoursePagePath(p));
  revalidatePath(`/workspace/${packageId}`, "layout");
  if (path) redirect(docHref(packageId, path));
  back(packageId, `“${title}” is added.`, "course", "own-pages");
}

/** Rename a course page: its title lives in its header (one home, owner 2026-12-06), which the list and the website menu read; its address stays. */
export async function renameCoursePageAction(packageId: string, path: string, nonce: string, form: FormData): Promise<void> {
  const raw = String(form.get("title") ?? "");
  const title = coursePageTitle(raw);
  if (!title) back(packageId, "Give the page a title; nothing was changed.", "course", "own-pages");
  if (raw.replace(/\s+/g, " ").trim().length > COURSE_PAGE_TITLE_MAX) back(packageId, `A page title has at most ${COURSE_PAGE_TITLE_MAX} characters; nothing was changed.`, "course", "own-pages");
  if (title === String(form.get("was") ?? "")) back(packageId, "That is already its title; nothing was changed.", "course", "own-pages");
  await queueCoursePageOp(packageId, { op: "renameCoursePage", path, title }, nonce, "rename", "The new title is being saved; the list updates in a few seconds.");
  back(packageId, `Renamed to “${title}”. The website shows the new title after your next Publish.`, "course", "own-pages");
}

/** Move a course page one place up or down: next to the page the person saw there (`beside`), wherever it is then. */
export async function moveCoursePageAction(packageId: string, path: string, dir: "up" | "down", beside: string, nonce: string): Promise<void> {
  await queueCoursePageOp(packageId, { op: "moveCoursePage", path, ...(dir === "up" ? { before: beside } : { after: beside }) }, nonce, `move-${dir}`, "The new order is being saved; the list updates in a few seconds.");
  back(packageId, `Moved ${dir}. The website follows at your next Publish.`, "course", "own-pages");
}

/** Remove a course page, only from the confirmation (it sends `confirmed` and the title the person saw). */
export async function removeCoursePageAction(packageId: string, path: string, nonce: string, form: FormData): Promise<void> {
  if (form.get("confirmed") !== "yes") back(packageId, "Nothing was removed: confirm it in the box that asks.", "course", "own-pages");
  const was = String(form.get("was") ?? "");
  await queueCoursePageOp(packageId, { op: "removeCoursePage", path, ...(was ? { was } : {}) }, nonce, "remove", "The page is being removed; it goes from the list in a few seconds.");
  back(packageId, "The page is removed. If it was on the website, it comes off at your next Publish; its versions stay in History.", "course", "own-pages");
}
