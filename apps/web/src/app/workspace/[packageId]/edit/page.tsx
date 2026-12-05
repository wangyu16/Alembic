import { notFound, redirect } from "next/navigation";
import {
  collectionTree,
  listChapters,
  listTerms,
  loadStudyGuide,
  loadCourseConceptMap,
  COURSE_CONCEPT_MAP_PATH,
  packageAwaitsUpload,
  type CollectionScopeTree,
  type TermInfo,
} from "@alembic/package-ops";
import { currentSpaceDir, isValidTermId, sha256Hex } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SupabaseSandboxStore } from "@/lib/sandbox-store";
import { clientForUser, githubConfig, installUrl } from "@/lib/github";
import { StudioShell, type StudioCategory, type AiAccess } from "./studio-shell";
import { PopulatePackageBanner } from "../_components/populate-package";
import { chapterDocPath, parseWorkspaceView } from "./nav";
import { syncPackageRegistry } from "@/lib/register";
import { SupabaseDocumentRegistryStore } from "@/lib/document-registry-store";
import { canOfferShare } from "@/lib/share-policy";
import { recordedPublicRepo } from "@/lib/recorded-repo";
import { flushDiscovery } from "@/lib/discovery-flush";
import { openedFile, type OpenedFile } from "@/lib/base-hash";

/**
 * Server actions invoked from this page inherit its time budget, and publishing
 * a course is the long one: it generates a self-contained document per chapter
 * (study guide + slides + practice) and commits them, so a 19-chapter course is
 * dozens of generations in a single request. The platform default cuts that off
 * partway. 300s is Vercel's Node ceiling; the work is idempotent, so a retry
 * after a cutoff re-publishes rather than corrupting anything.
 */
export const maxDuration = 300;

export const dynamic = "force-dynamic";

/**
 * The workspace editor (2026-07 framework). Navigation is modelled in
 * `./nav.ts`: a course view, per-chapter documents (`?chapter=&doc=`), and
 * course-wide collections (`?collection=&scope=`). The legacy single `?cat=`
 * param is mapped forward there for old links. The classic editor is retired;
 * /workspace/[packageId] redirects here, preserving its query.
 */
export default async function EditShellPage({
  params,
  searchParams,
}: {
  params: Promise<{ packageId: string }>;
  searchParams: Promise<{
    chapter?: string;
    doc?: string;
    view?: string;
    collection?: string;
    scope?: string;
    /** Which term the Current collection is viewing (defaults to the active
     *  term); orthogonal to the nav view model, read directly like `publish`. */
    term?: string;
    /** Legacy; mapped forward by `parseWorkspaceView`. */
    cat?: string;
    publish?: string;
  }>;
}) {
  const { packageId } = await params;
  const sp = await searchParams;
  const { chapter, publish: publishParam } = sp;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  // A v3 course has no page here (the older model's): it opens in its studio, never a server error.
  const { data: v } = await supabase.from("packages").select("schema:manifest->schemaVersion").eq("id", packageId).maybeSingle();
  if ((v as { schema?: unknown } | null)?.schema === 3) redirect(`/workspace/${packageId}/open`);

  const store = new SupabaseSandboxStore(supabase);
  const record = await store.getPackage(packageId);
  if (!record) notFound();

  // R2: keep the documents registry in sync with the package's current files
  // (rebuildable projection; best-effort, never blocks the editor).
  // Reads never register anything new; only a path set that moved underneath us
  // is worth acting on, and that check is two content-free queries.
  await syncPackageRegistry(supabase, packageId, "created", {
    onlyIfPathsChanged: true,
  });
  // Drain any discovery refresh still queued for this course (M-D1).
  await flushDiscovery(supabase, packageId);

  // A published package that hasn't been written in yet can be filled in one
  // shot by uploading an offline-authored .zip (images and all). Same predicate
  // as the upload door itself (`packageAwaitsUpload`), so the offer and the
  // upload can never disagree — and it stays visible after an upload that
  // stopped partway, which is what makes such an upload resumable rather than a
  // dead end. Uploading into a course that already has work is allowed too, but
  // only from the confirmation the upload shows; it isn't advertised here.
  const showUploadEmptyState =
    record.storage === "github" &&
    Boolean(recordedPublicRepo(record)) &&
    packageAwaitsUpload(await store.listPaths(packageId));

  const chapters = await listChapters(store, packageId);
  const activeChapter = chapters.find((c) => c.slug === chapter) ?? chapters[0] ?? null;
  const view = parseWorkspaceView(sp);
  // The shell renders by `view.kind`; the server-side data loads below still
  // key off this flat category (per-document + per-collection). A chapter
  // LANDING view opens no document, so its category is inert — every load
  // below is gated to skip it.
  const category: StudioCategory | "course" =
    view.kind === "course"
      ? "course"
      : view.kind === "collection"
        ? view.collection
        : view.kind === "doc"
          ? view.doc
          : "content";

  // Load only what the active pane needs. The study guide loads only for the
  // `content` DOCUMENT — never for a chapter's landing list (which shows no
  // editor), so a bare `?chapter=` costs no study-guide read.
  // Loop r4 (P5.B.3.m): the digest of the stored chapter, read BEFORE the
  // chapter itself — the block editor's save is based on it.
  const docBase =
    view.kind === "doc" && view.doc === "content" && activeChapter
      ? await store.readFile(packageId, "public", activeChapter.path).then((raw) => (raw === null ? null : sha256Hex(raw)))
      : null;
  const doc =
    view.kind === "doc" && view.doc === "content" && activeChapter
      ? await loadStudyGuide(store, packageId, activeChapter.path)
      : null;
  // Loop r5 (P5.B.3.p): the course concept map editor's base — the digest of
  // the file its save writes (the canonical path), read BEFORE the content.
  const courseConceptMapBase =
    category === "course"
      ? await store.readFile(packageId, "public", COURSE_CONCEPT_MAP_PATH).then((raw) => (raw === null ? null : sha256Hex(raw)))
      : null;
  const courseConceptMap =
    category === "course" ? await loadCourseConceptMap(store, packageId) : null;

  // Single-file-per-chapter markdown categories (read the file's current content).
  let categoryFile: OpenedFile | null = null;
  const single =
    category === "assessment-guide" && activeChapter
      ? { path: chapterDocPath("assessment-guide", activeChapter.slug), repo: "public" as const }
      : category === "concept-map" && activeChapter
        ? { path: chapterDocPath("concept-map", activeChapter.slug), repo: "public" as const }
        : null;
  if (single) {
    // ONE row. Reading the whole package to find one document is what made a
    // real course crawl on every navigation.
    // Loop r5 (P5.B.3.p): the editor's base is the file's real existence and
    // digest, never inferred from its (possibly whitespace-only) text.
    const content = await store.readFile(packageId, single.repo, single.path);
    categoryFile = await openedFile(single.path, single.repo, content);
  }

  // Assets/Private live under either the v1 dir (`materials`/`private-instructor`,
  // used by in-app–created packages) or the v2 dir (`assets`/`private`, used by
  // uploaded Coursewerk packages). schemaVersion is an unreliable signal (v1-dir
  // packages still carry schemaVersion 2 — the "label bump"), so detect the dir a
  // package ACTUALLY uses from its files and use it for both read and write, so
  // the collection view isn't empty for an uploaded v2 package.
  // Paths only — this decides a directory convention, and never reads content.
  const collectionFiles =
    category === "assets" || category === "private"
      ? await store.listPaths(packageId)
      : [];
  const usesDir = (repo: "public" | "private", dir: string) =>
    collectionFiles.some(
      (f) => f.repo === repo && (f.path === dir || f.path.startsWith(`${dir}/`)),
    );
  const assetsSpaceDir = usesDir("public", "assets") ? "assets" : "materials";
  const privateSpaceDir = usesDir("private", "private") ? "private" : "private-instructor";

  // The Private collection (CF3): a folder tree over the private space.
  const privateTree: CollectionScopeTree[] | null =
    category === "private"
      ? await collectionTree(store, packageId, {
          spaceDir: privateSpaceDir,
          repo: "private",
          chapterSlugs: chapters.map((c) => c.slug),
          fileTypes: record.manifest.fileTypes,
        })
      : null;

  // The Assets collection (CF4): a folder tree over the asset space.
  const assetsTree: CollectionScopeTree[] | null =
    category === "assets"
      ? await collectionTree(store, packageId, {
          spaceDir: assetsSpaceDir,
          repo: "public",
          chapterSlugs: chapters.map((c) => c.slug),
          fileTypes: record.manifest.fileTypes,
        })
      : null;
  // Registry metadata per asset path — docId, sharing state, description, tags,
  // license, permalink class. Drives the metadata panel + insert (needs a docId)
  // + the discoverable indicator. Best-effort; a failure leaves the tree usable.
  let assetMeta: Record<
    string,
    {
      docId: string;
      discoverable: boolean;
      description?: string;
      tags: string[];
      license?: string;
      permalinkClass: "document" | "object";
    }
  > = {};
  if (category === "assets") {
    try {
      const registry = new SupabaseDocumentRegistryStore(supabase);
      for (const r of await registry.listByPackage(packageId)) {
        if (r.tombstoned || r.repo !== "public") continue;
        assetMeta[r.path] = {
          docId: r.docId,
          discoverable: r.discoverable,
          description: r.description,
          tags: r.tags,
          license: r.license,
          permalinkClass: r.permalinkClass,
        };
      }
    } catch (err) {
      console.warn(`assets registry read failed for ${packageId}:`, err);
      assetMeta = {};
    }
  }

  // The Current collection (CF5): the active teaching term. Files live at
  // `current/<term-id>/…` (pointer model — the manifest names the active term).
  // The viewer can switch to an archived term via `?term=`; a term other than
  // `manifest.currentTerm` is read-only. `activeTermId` falls back to the
  // pointer, then null (no term started yet).
  let terms: TermInfo[] = [];
  let activeTermId: string | null = null;
  let isCurrentTerm = true;
  let currentTree: CollectionScopeTree[] | null = null;
  if (category === "current") {
    terms = await listTerms(store, packageId);
    const requested = sp.term && isValidTermId(sp.term) ? sp.term : null;
    const pointer = record.manifest.currentTerm ?? null;
    // A requested term must actually exist; else fall back to the pointer.
    activeTermId =
      requested && terms.some((t) => t.id === requested) ? requested : pointer;
    isCurrentTerm = activeTermId != null && activeTermId === pointer;
    if (activeTermId) {
      currentTree = await collectionTree(store, packageId, {
        spaceDir: currentSpaceDir(activeTermId),
        repo: "public",
        chapterSlugs: chapters.map((c) => c.slug),
        fileTypes: record.manifest.fileTypes,
      });
    }
  }
  // Publishing state for the header (Save to GitHub / Publish page / List
  // publicly) — mirrors the classic editor's page. `versions` isn't needed here
  // (history is per-chapter elsewhere), so we skip the commit listing.
  const { data: profile } = await supabase
    .from("profiles")
    .select("github_installation_id, ai_status")
    .eq("id", user.id)
    .maybeSingle();

  // Per-account AI approval, read once for the whole shell
  // (docs/specs/user-governance.md §4). `can_use_ai()` answers the authoritative
  // "approved AND not banned" question; `ai_status` distinguishes the two
  // unapproved states so the Assistant slot can show "Request access" vs
  // "Access requested". This is UX only — GovernedProvider re-checks server-side
  // on every model call.
  const { data: canAi } = await supabase.rpc("can_use_ai");
  const aiAccess: AiAccess =
    canAi === true ? "approved" : profile?.ai_status === "requested" ? "requested" : "none";
  const cfg = githubConfig();
  const pub = recordedPublicRepo(record);

  let siteUrl: string | null = null;
  if (record.storage === "github" && pub) {
    try {
      const gh = await clientForUser(supabase, user.id);
      if (gh) {
        const pagesSha = await gh.client.getRefSha(
          { owner: pub.owner, repo: pub.name },
          "heads/gh-pages",
        );
        if (pagesSha) siteUrl = `https://${pub.owner}.github.io/${pub.name}/`;
      }
    } catch {
      /* site detection is non-essential */
    }
  }

  const { data: registration } = await supabase
    .from("portal_registrations")
    .select("package_id")
    .eq("package_id", packageId)
    .maybeSingle();

  // The server's accessibility record (owner decision 2, 2026-10-24): the
  // check that now runs after every save; shown as a status line.
  const { data: a11y } = await supabase
    .from("packages")
    .select("a11y_status, a11y_checked_at")
    .eq("id", packageId)
    .maybeSingle();
  const a11yStatus = (a11y as { a11y_status?: string } | null)?.a11y_status;

  const publishing = {
    accessibility: {
      status: (["pass", "warn", "fail"].includes(a11yStatus ?? "") ? a11yStatus : "unknown") as
        | "pass"
        | "warn"
        | "fail"
        | "unknown",
      checkedAt: (a11y as { a11y_checked_at?: string | null } | null)?.a11y_checked_at ?? null,
    },
    configured: Boolean(cfg),
    connected: Boolean(profile?.github_installation_id),
    // Both must hold — `storage` alone can be stale (e.g. after the manifest
    // split-brain bug); `publicRepoUrl` is what "Save to GitHub"/"Update page"
    // actually need, so gate the UI's "already published" state on it too, or
    // the button goes inert with nothing to click.
    published: record.storage === "github" && Boolean(pub),
    publicRepoUrl: pub ? `https://github.com/${pub.owner}/${pub.name}` : null,
    installUrl: cfg ? installUrl(cfg.appSlug, packageId) : null,
    versions: [],
    registered: Boolean(registration),
    siteUrl,
    autoPublish: publishParam === "1",
  };

  return (
    <>
      {showUploadEmptyState && <PopulatePackageBanner packageId={packageId} />}
      <StudioShell
      packageId={packageId}
      title={record.title}
      unitTerm={record.manifest.unitTerm}
      published={record.storage === "github"}
      canShare={canOfferShare(record.storage)}
      chapters={chapters.map((c) => ({ slug: c.slug, title: c.title }))}
      activeSlug={activeChapter?.slug ?? null}
      activePath={activeChapter?.path ?? null}
      view={view}
      category={category}
      content={
        doc ? { preamble: doc.preamble, blocks: doc.blocks, baseHash: docBase } : null
      }
      courseConceptMap={courseConceptMap}
      courseConceptMapBase={courseConceptMapBase}
      courseInfo={{
        instructor: record.manifest.courseContext.instructor,
        courseNumber: record.manifest.courseContext.courseNumber,
        department: record.manifest.courseContext.department,
        description: record.manifest.description,
        keywords: record.manifest.keywords,
        discipline: record.manifest.discipline,
        level: record.manifest.courseContext.level,
      }}
      categoryFile={categoryFile}
      privateTree={privateTree}
      assetsTree={assetsTree}
      assetsSpaceDir={assetsSpaceDir}
      privateSpaceDir={privateSpaceDir}
      assetMeta={assetMeta}
      terms={terms}
      activeTermId={activeTermId}
      isCurrentTerm={isCurrentTerm}
      currentTree={currentTree}
      currentLinks={record.manifest.currentTermLinks ?? []}
      publishing={publishing}
      aiAccess={aiAccess}
      />
    </>
  );
}
