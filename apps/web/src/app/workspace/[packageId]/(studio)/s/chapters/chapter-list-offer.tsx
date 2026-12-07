import Link from "next/link";
import { adoptGeneratedBlock, findGeneratedRegion, generatedDocument, generatedUpToDate } from "@alembic/package-contract";
import { docLink, type CourseContext } from "@/lib/course-section-data";
import { textAtCommit } from "@/lib/course-v3";
import { SubmitButton } from "../../../../submit-button";
import { refreshGeneratedBlockAction } from "../../course/actions";

/**
 * The course type's page that lists the chapters (course-map-v3 §4.2): Alembic keeps its list in step with Chapters
 * once the page has the list's markers. The first time on an existing course is never a side effect: the teacher sees
 * the section before and after and confirms. A list that can't be kept up to date (broken markers, the heading twice)
 * is said plainly, with the page to open. The page's name and the heading are the course type's.
 */
export async function ChapterListOffer({ ctx, mayEdit }: { ctx: CourseContext; mayEdit: boolean }) {
  const gen = generatedDocument(ctx.def);
  if (!gen || !ctx.repo || !ctx.paths.includes(gen.doc.path)) return null;
  const text = await textAtCommit(ctx.repo.repo, `${ctx.repo.owner}/${ctx.repo.name}`, ctx.head, gen.doc.path);
  if (text === null) return null;
  const page = gen.doc.label.toLowerCase();
  const units = ctx.chapters.map((c) => ({ slug: c.slug, title: c.title }));
  const region = findGeneratedRegion(text, gen.spec.heading);
  const open = <Link prefetch={false} className="inline-flex min-h-6 items-center underline" href={docLink(ctx.packageId, gen.doc.path)}>Open the {page}</Link>;
  if (region.state === "ok" && generatedUpToDate(text, gen.spec, units)) {
    return <p className="mt-3 text-xs text-muted" data-testid="chapter-list-ok">The {page}’s chapter list follows these chapters by itself.</p>;
  }
  if (region.state === "two-headings" || region.state === "malformed") {
    const why = region.state === "two-headings" ? `the heading “${gen.spec.heading}” is there twice` : region.why;
    return (
      <p className="mt-3 text-sm" role="status" data-testid="chapter-list-repair">
        The {page}’s chapter list can’t be kept up to date: {why}. {open} and fix it; the chapters themselves are saved as usual.
      </p>
    );
  }
  if (!mayEdit) return null;
  const r = adoptGeneratedBlock(text, gen.spec, units);
  if (!r.ok) return <p className="mt-3 text-sm" role="status" data-testid="chapter-list-repair">{r.why}.</p>;
  const title = r.how === "add" ? `Add the chapter list to the ${page}` : `Bring the ${page}’s chapter list up to date`;
  return (
    <details className="panel mt-4 p-4 text-sm" data-testid="chapter-list-offer">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <p className="mt-2 text-muted">
        {r.how === "update"
          ? `The list differs from your chapters (it was edited, or the chapters changed outside Alembic). It is written again from your chapters; what goes stays in the ${page}’s History.`
          : `Then Alembic keeps the ${page}’s list of chapters in step with your chapters: every add, rename, move or removal updates it. Only the list changes; the rest of the ${page} stays exactly as it is. What goes stays in the ${page}’s History.`}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-xs font-medium">“{gen.spec.heading}” now</p>
          <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-edge p-2 text-xs" data-testid="chapter-list-before">{r.before || "(not in the page yet)"}</pre>
        </div>
        <div>
          <p className="text-xs font-medium">After</p>
          <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-edge p-2 text-xs" data-testid="chapter-list-after">{r.after}</pre>
        </div>
      </div>
      <form action={refreshGeneratedBlockAction.bind(null, ctx.packageId)} className="mt-3 flex flex-wrap items-center gap-3">
        <input type="hidden" name="confirmed" value="yes" />
        <SubmitButton className="btn btn-primary btn-sm" pending="Updating…">{r.how === "add" ? "Add the list" : "Bring it up to date"}</SubmitButton>
        {open}
      </form>
    </details>
  );
}
