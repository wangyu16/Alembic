import { randomUUID } from "node:crypto";
import Link from "next/link";
import { can, isOnWebsite, profileFor } from "@alembic/package-contract";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { panelModel } from "@/lib/course-panel";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { startDocumentsHint, startDocumentsText, unitPlaceholder } from "@/lib/site-type-words";
import { CHAPTER_OPS, CHAPTERS_KEY_PREFIX, chapterOutcomeLine, removalLines, removedChapters } from "@/lib/chapter-outcome";
import { MarkDot } from "@/components/course-marks";
import { openHandout } from "@/lib/handout";
import { SubmitButton } from "../../../../submit-button";
import { RefreshWhile } from "../../publish/refresh-while";
import { addChaptersAction } from "../../course/actions";
import { ChapterList, type ChapterRow } from "../../course/chapter-list";
import { ChapterListOffer } from "./chapter-list-offer";
import { Outcome, PublicNote, SectionHead, SectionMain, Unreachable } from "../section-ui";

export const dynamic = "force-dynamic";

const progressLine = (done: number, total: number) => (total ? `${done} of ${total} completed` : "no pages yet");

/**
 * Chapters (course-map-v3 §2): the course's chapters in order, with add, rename, move up / down, remove and bring back
 * (moved here from the overview's Edit chapters panel, owner 2026-11-27). Each chapter opens its own page. Owner or
 * deputy change them; everyone else sees the list.
 */
async function ChaptersSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section chapters");
  const { packageId } = await params;
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "chapters"));
  if (!ctx) return <Unreachable />;
  sw.mark("read");
  const { role, admin, user, o, def, settings, paths } = ctx;
  const model = panelModel(ctx.outline);
  const progress = new Map(model.chapters.map((c) => [c.slug, c]));
  const mayEdit = can(role, "edit.course-files");
  const unitsLabel = model.unitsLabel;
  // The person's last chapter action, whether one is on its way (then the controls wait), the chapters removed lately,
  // and what removing each chapter would do to its pages (as the overview's panel did).
  const chapterOps = mayEdit && admin ? await Promise.all([
    admin.from("write_queue").select("status, result, last_error, finished_at, payload").eq("package_id", packageId).eq("kind", "courseop")
      .eq("actor_id", user.id).like("idem_key", `${CHAPTERS_KEY_PREFIX}%`).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("write_queue").select("payload").eq("package_id", packageId).eq("kind", "courseop").in("status", ["queued", "processing", "retry"]).limit(50),
    admin.from("write_queue").select("id, payload, result, finished_at").eq("package_id", packageId).eq("kind", "courseop").eq("status", "done")
      .in("payload->op->>op", ["removeChapter", "restoreChapter"]).order("finished_at", { ascending: false }).limit(100),
    ctx.supabase.from("published_files").select("path").eq("package_id", packageId),
  ]) : null;
  sw.mark("chapterOps");
  const chapterOutcome = chapterOutcomeLine((chapterOps?.[0].data ?? null) as Parameters<typeof chapterOutcomeLine>[0]);
  const busy = mayEdit && (chapterOps
    ? ((chapterOps[1].data ?? []) as Array<{ payload: { op?: { op?: string } } | null }>).some((r) => CHAPTER_OPS.has(r.payload?.op?.op ?? ""))
    : ctx.queued);
  const removedList = chapterOps ? removedChapters(((chapterOps[2].data ?? []) as Array<{ id: string; payload: { op?: unknown } | null; result: unknown; finished_at: string | null }>)
    .map((r) => ({ id: r.id, op: r.payload?.op ?? null, result: r.result, finished_at: r.finished_at })), new Set(ctx.chapters.map((c) => c.slug))) : [];
  const live = new Set(((chapterOps?.[3].data ?? []) as Array<{ path: string }>).map((r) => r.path));
  const onWebsite = (p: string) => (def ? isOnWebsite(p, def) : true);
  const known = Boolean(def);
  const figures = (p: string) => {
    if (!known) return null;
    try { return `${profileFor(settings).figureFolder(p)}/`; } catch { return null; }
  };
  const handout = mayEdit ? await openHandout(packageId).catch(() => null) : null;
  const whose = handout ? (handout.by === user.id ? "your" : handout.name ? `${handout.name}’s` : "the owner’s") : null;
  const rows: ChapterRow[] = o.chapters.map((ch) => {
    const own = ch.parts.map((x) => x.path);
    const folders = own.map(figures).filter((f): f is string => !!f);
    const p = progress.get(ch.slug);
    return {
      slug: ch.slug, title: ch.title, href: sectionHref(packageId, "chapters", ch.slug), note: p ? progressLine(p.done, p.total) : undefined,
      removal: mayEdit ? removalLines({
        pages: own, onWebsite: live, privatePages: new Set(own.filter((x) => !onWebsite(x))), others: ch.more.length,
        pictures: paths.filter((x) => folders.some((f) => x.startsWith(f))).length, computer: whose, only: o.chapters.length === 1,
      }) : [],
    };
  });
  sw.done();
  return (
    <SectionMain>
      <SectionHead title={unitsLabel} lead={`The course’s ${unitsLabel.toLowerCase()}, in order. Each has the pages your course type expects; open one to see them and start what is missing.`} />
      <PublicNote>Every chapter page is in your course’s public copy once it is completed and published. Pages marked “public, not listed” are published but kept out of the website’s menus.</PublicNote>
      <RefreshWhile active={ctx.queued} everyMs={3000} />
      <Outcome message={message} />
      {chapterOutcome ? <p className={`mb-4 text-sm ${chapterOutcome.tone}`} role="status" data-testid="chapters-outcome">{chapterOutcome.text}</p> : null}
      {mayEdit ? (
        <div className="panel p-4" data-testid="chapters-panel">
          <p className="text-sm text-muted">Rename, put in order or remove. Each change is saved for everyone at once; the website follows at your next Publish.</p>
          <ChapterList packageId={packageId} chapters={rows} removed={removedList} nonce={randomUUID()} busy={busy} add={(
        <section id="add-chapters" className="mt-2 scroll-mt-20" data-testid="add-chapters" aria-labelledby="add-chapters-h">
          <h2 id="add-chapters-h" className="font-medium">✎ Add {unitsLabel.toLowerCase()}</h2>
          <form action={addChaptersAction.bind(null, packageId)} className="mt-2 space-y-3">
            <label className="block text-sm text-muted">
              Titles, one per line (paste a whole table of contents if you like). They are added at the end; their pages start as drafts.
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
          )} />
        </div>
      ) : rows.length ? (
        <ol className="panel overflow-hidden p-0" data-testid="chapters">
          {rows.map((r, k) => (
            <li key={r.slug} className="flex items-center gap-3 border-t border-edge-soft px-4 py-2.5 first:border-t-0">
              <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted">{k + 1}</span>
              <span className="min-w-0 flex-1">
                <Link prefetch={false} className="font-medium text-ink hover:text-accent" href={r.href!}>{r.title}</Link>
                <span className="block text-xs text-muted">{r.note}</span>
              </span>
              {(() => { const p = progress.get(r.slug); return p && p.total ? <MarkDot mark={p.done === p.total ? "completed" : "draft"} /> : null; })()}
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted">No {unitsLabel.toLowerCase()} yet.</p>}
      {/* The course type's page that lists the chapters (course-map-v3 §4.2): kept in step, or offered once. */}
      <ChapterListOffer ctx={ctx} mayEdit={mayEdit && !busy} />
    </SectionMain>
  );
}

export default async function ChaptersSection(props: Parameters<typeof ChaptersSectionInner>[0]) {
  try {
    return await ChaptersSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
