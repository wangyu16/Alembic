import Link from "next/link";
import { Lock } from "lucide-react";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext } from "@/lib/course-section-data";
import { panelModel } from "@/lib/course-panel";
import { sectionHref } from "@/lib/course-sections";
import { stopwatch } from "@/lib/slow-log";
import { Outcome, RuleBanner, SectionHead, SectionMain, Unreachable } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * Private (course-map-v3 §1, §2): the rule, and its three places: Pages, Exams, Files. Nothing here is ever published,
 * by any flag, option or role (V2).
 */
async function PrivateSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const sw = stopwatch("section private");
  const { packageId } = await params;
  const { m: message } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "private"));
  if (!ctx) return <Unreachable />;
  const counts = panelModel(ctx.outline).private;
  const parts = [
    { id: "private/pages" as const, title: "Pages", what: "Private pages Alembic edits: notes, plans, drafts.", n: counts.pages, unit: ["page", "pages"] },
    { id: "private/exams" as const, title: "Exams", what: "Exams, quizzes and answer keys while you prepare them.", n: counts.exams, unit: ["page", "pages"] },
    { id: "private/files" as const, title: "Files", what: "Any other file, in folders: textbooks, articles, your documents. Some can be the assistant’s sources.", n: counts.files, unit: ["file", "files"] },
  ];
  sw.done();
  return (
    <SectionMain>
      <SectionHead title={<span className="inline-flex items-center gap-2">Private <Lock aria-hidden className="size-5 text-muted" /></span>} lead="Three kinds of private things, each in its place." />
      <RuleBanner>
        If something must stay secret (answer keys, exams you’re preparing, student information), put it here. Everything else goes to your course’s public copy when you mark it completed and Publish; drafts wait until then.
      </RuleBanner>
      <Outcome message={message} />
      <ul className="panel overflow-hidden p-0" data-testid="private-places">
        {parts.map((p) => (
          <li key={p.id} className="border-t border-edge-soft first:border-t-0">
            <Link prefetch={false} href={sectionHref(packageId, p.id)} className="flex items-center gap-3 px-4 py-3 hover:bg-elevated">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">{p.title}</span>
                <span className="block text-xs text-muted">{p.what}</span>
              </span>
              <span className="shrink-0 rounded-full border border-edge px-2 text-xs tabular-nums text-muted">{p.n} {p.n === 1 ? p.unit[0] : p.unit[1]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </SectionMain>
  );
}

export default async function PrivateSection(props: Parameters<typeof PrivateSectionInner>[0]) {
  try {
    return await PrivateSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
