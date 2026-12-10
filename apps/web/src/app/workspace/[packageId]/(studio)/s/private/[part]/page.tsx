import Link from "next/link";
import { notFound } from "next/navigation";
import { can, driveParent, EXAMS_FOLDER, fileTasksFor, isPrivateFilesPath, PRIVATE_FILES_FOLDER, privatePageKinds, registeredSourcePaths, sourceMarks, type SourceMarks } from "@alembic/package-contract";
import { privateFileLimitBytes } from "@alembic/package-ops";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { directDb } from "@/lib/db";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { courseContext, historyLink, type CourseContext } from "@/lib/course-section-data";
import type { PanelRow } from "@/lib/course-panel";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { RefreshWhile } from "../../../publish/refresh-while";
import { startTermPageAction } from "../../../course/actions";
import { PrivatePanel } from "../../../course/private-panel";
import { startPrivatePageAction } from "../../../course/private-actions";
import { driveAction } from "../../../drive-actions";
import { moveTargets, placeFiles, placeView, readingPlaces, type DriveReading } from "@/lib/file-drive-views";
import { Outcome, PageRow, RowList, RuleBanner, SectionHead, SectionMain, Unreachable } from "../../section-ui";

export const dynamic = "force-dynamic";

const PARTS = {
  pages: { title: "Pages", lead: "Private pages Alembic edits: notes, plans, drafts, anything you like. Never published." },
  exams: { title: "Exams", lead: "Exams, quizzes and answer keys while you prepare them. Never published." },
  files: { title: "Files", lead: "Any kind of file, in folders you make: add, move, rename and download them like a small drive. Never published. Mark a file or folder as a source and the assistant checks facts against it." },
} as const;
type Part = keyof typeof PARTS;

/**
 * The course's private files as a drive (owner 2026-12-03; file-drive-v3, owner 2026-12-10): every file in Private's
 * Files place that isn't a page, in its folders, with its size and when it was added here (the upload ledger); the
 * places Move to… offers; the ones added here and since deleted, to bring back from History; the upload limit; and the
 * course type's file tasks and Source marks.
 */
async function privateFiles(ctx: CourseContext) {
  const { packageId, tree, paths, def, role } = ctx;
  const sqlDb = directDb();
  const ledger = sqlDb ? await sqlDb.query<{ path: string; sha: string; at: string }>(
    `select path, sha, created_at::text as at from public.course_blobs where package_id = $1 and kind = 'file' order by created_at desc limit 500`, [packageId]).then((r) => r.rows).catch(() => []) : [];
  const limit = sqlDb ? await privateFileLimitBytes(sqlDb) : 25 * 1024 * 1024;
  const inTree = new Set(paths);
  const treeShas = new Set(tree.filter((e) => isPrivateFilesPath(e.path)).map((e) => e.sha));
  const reading: DriveReading = { packageId, role, tree, settings: (ctx.manifest ?? {}) as Record<string, unknown>, def, pageTitles: ctx.pageTitles, isPage: (p) => !!kindOfPath(p), privateLimitBytes: limit };
  const places = readingPlaces(reading);
  const place = places.get("private")!;
  const files = placeFiles(reading, place).map((f) => {
    // Moved here (the same bytes added elsewhere, no longer there): its versions before the move are at its old place.
    const before = ledger.find((r) => r.sha === f.sha && r.path !== f.path && !inTree.has(r.path));
    return {
      ...f,
      at: (ledger.find((r) => r.path === f.path && r.sha === f.sha) ?? ledger.find((r) => r.sha === f.sha))?.at ?? null,
      history: historyLink(packageId, f.path),
      before: before ? historyLink(packageId, before.path) : null,
    };
  });
  const recentCut = Date.now() - 10 * 60_000; // an upload still on its way in isn't "deleted"
  // Deleted: a place the ledger has, gone from the course, whose versions aren't in the course anywhere now.
  const gone = new Map<string, { path: string; shas: Set<string>; old: boolean }>();
  for (const r of ledger) {
    if (inTree.has(r.path)) continue;
    const g = gone.get(r.path) ?? { path: r.path, shas: new Set<string>(), old: true };
    g.shas.add(r.sha);
    if (!(Date.parse(r.at) < recentCut)) g.old = false;
    gone.set(r.path, g);
  }
  const deleted = [...gone.values()].filter((g) => g.old && ![...g.shas].some((x) => treeShas.has(x)))
    .slice(0, 30).map((g) => {
      const folder = driveParent(g.path).slice(PRIVATE_FILES_FOLDER.length + 1);
      return { name: g.path.split("/").pop()!, folder: folder || null, history: historyLink(packageId, g.path) };
    });
  // Sources the teacher registers (contract draft 18): only when the course type keeps a register. Alembic never writes
  // the register and never reads a file to decide.
  const fileTasks = def?.sources && can(role, "agent.talk") ? fileTasksFor(role as string, def).map((t) => ({ id: t.id, title: t.title, summary: t.summary })) : [];
  let marks: SourceMarks | null = null;
  if (def?.sources) {
    let text: string | null = null;
    try { text = await ctx.client.client.getFileAtRef(ctx.coords, def.sources.registry, ctx.head); } catch (e) { if (githubBusy(e)) throw e; text = null; }
    marks = sourceMarks(registeredSourcePaths(text) ?? [], paths.filter(isPrivateFilesPath));
  }
  return { view: placeView(reading, place), files, others: moveTargets(reading, places, "private", ctx.site.on ? ctx.site.current : null), deleted, limit, fileTasks, marks };
}

async function PrivatePartInner({ params, searchParams }: { params: Promise<{ packageId: string; part: string }>; searchParams: Promise<{ m?: string }> }) {
  const { packageId, part: raw } = await params;
  if (!(raw in PARTS)) notFound();
  const part = raw as Part;
  const sw = stopwatch(`section private ${part}`);
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, `private/${part}`));
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const { def, role } = ctx;
  const rowsOf = (items: Array<{ label: string; path: string }>): PanelRow[] => items.map((x) => {
    const i = ctx.outline.private.find((p) => p.path === x.path);
    return { label: x.label, path: x.path, mark: i?.state === "completed" ? "completed" : i?.state === "withdrawn" ? "withdrawn" : "draft" };
  });
  const exams = rowsOf(ctx.o.private.filter((x) => x.path.startsWith(`${EXAMS_FOLDER}/`)));
  const pages = rowsOf(ctx.o.private.filter((x) => !x.path.startsWith(`${EXAMS_FOLDER}/`)));
  const list = (rows: PanelRow[]) => <RowList>{rows.map((r) => <PageRow key={r.path} packageId={packageId} row={r} />)}</RowList>;
  const f = part === "files" ? await privateFiles(ctx) : null;
  sw.mark("files");
  sw.done();
  return (
    <SectionMain>
      <p className="mb-1 text-sm text-muted"><Link prefetch={false} className="hover:text-accent" href={sectionHref(packageId, "private")}>Private</Link> › {PARTS[part].title}</p>
      <SectionHead title={`Private · ${PARTS[part].title}`} lead={PARTS[part].lead} />
      <RuleBanner />
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      <PrivatePanel packageId={packageId} show={part}
        pages={list(pages)} hasPages={pages.length > 0} pageCount={pages.length}
        exams={list(exams)} examCount={exams.length} examAction={startTermPageAction.bind(null, packageId, "exams", null)}
        kinds={def ? privatePageKinds(def).map((k) => ({ format: k.format, label: k.label })) : []}
        drive={f ? { place: f.view, files: f.files, others: f.others, action: driveAction.bind(null, packageId) } : null}
        deleted={f?.deleted ?? []} limitBytes={f?.limit ?? 25 * 1024 * 1024}
        mayEdit={can(role, "edit.private")} mayDelete={can(role, "delete.private")}
        startAction={startPrivatePageAction.bind(null, packageId)} fileTasks={f?.fileTasks ?? []} marks={f?.marks ?? null} />
    </SectionMain>
  );
}

export default async function PrivatePart(props: Parameters<typeof PrivatePartInner>[0]) {
  try {
    return await PrivatePartInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
