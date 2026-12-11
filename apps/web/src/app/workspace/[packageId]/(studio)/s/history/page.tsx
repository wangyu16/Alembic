import Link from "next/link";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { can, canWritePath, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { LocalTime } from "@/lib/local-time";
import { sectionHref, settingsHref as settingsAt } from "@/lib/course-sections";
import { historyLink } from "@/lib/course-section-data";
import { COURSE_HISTORY_PAGE, whoWords } from "@/lib/course-history";
import { readCourseHistory } from "@/lib/course-history-server";
import { computerOwners } from "@/lib/history-v3";
import { yourComputer } from "@/lib/computer-owner";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { stopwatch } from "@/lib/slow-log";
import { SubmitButton } from "../../../../submit-button";
import { bringBackAction, createSnapshotAction } from "../../history/actions";
import { RefreshWhilePending } from "../../history/restore-ui";
import { driveDeletesByCommit } from "@/lib/file-drive-server";
import { Outcome, SectionHead, SectionMain } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * History & snapshots (⋯ menu, course-map-v3 §2). The course's snapshots (name the course as it is now, see what
 * changed since) and, step 2b, the course-wide History: the latest saved changes across the whole course, newest
 * first, 30 at a time, each with when, who, what and the pages it touched (each opening that page's own History).
 * Private pages are listed only for people who may see Private (`lib/course-history`).
 */
async function HistorySectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; page?: string; w?: string }> }) {
  const sw = stopwatch("section history");
  const { packageId } = await params;
  const { m: message, page: pageParam, w } = await searchParams;
  const page = Math.min(Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1), 200);
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(sectionHref(packageId, "history"))}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const mayPrivate = can(role as Role, "edit.private");
  const [{ data: snapRows }, changes] = await Promise.all([
    supabase.from("course_snapshots").select("slug, name, created_at").eq("package_id", packageId).order("created_at", { ascending: false }),
    readCourseHistory(packageId, page, { mayPrivate }),
  ]);
  sw.mark("read");
  // "Bring them back" (file-drive-v3): the lines of drive deletes, for people who may change files where they were.
  const deletes = changes ? await driveDeletesByCommit(packageId, changes.entries.map((e) => e.sha)) : new Map<string, string[]>();
  const mayBring = (paths: string[]) => paths.every((p) => canWritePath(role as Role, p) && (!p.startsWith("private/") || mayPrivate));
  // A bring-back on its way: the list reads itself again until it has landed.
  const waiting = w && /^[0-9a-f-]{36}$/i.test(w)
    ? ((await supabase.from("write_queue").select("status").eq("package_id", packageId).eq("idem_key", `restore:${w}`).maybeSingle()).data as { status: string } | null)
    : null;
  const pending = !!waiting && ["queued", "processing", "retry"].includes(waiting.status);
  const snaps = (snapRows ?? []) as Array<{ slug: string; name: string; created_at: string }>;
  // Whose computer a hand-back's line means, so its owner reads "your computer" (as on a page's own History).
  const owners = changes?.entries.some((e) => /computer/i.test(e.summary)) ? await computerOwners(packageId) : [];
  sw.mark("owners");
  const pageHref = (n: number) => `${sectionHref(packageId, "history")}${n > 1 ? `?page=${n}` : ""}#changes`;
  const settingsHref = settingsAt(packageId);
  sw.done();
  return (
    <SectionMain>
      <SectionHead title="History & snapshots" lead="Every saved change to the course, newest first, and snapshots: name the course as it is now (for example “Fall 2026”), and later see what changed since. Each page’s own History is on that page (its page menu)." />
      <Outcome message={message} />
      {pending ? <RefreshWhilePending /> : null}
      <section className="panel p-4" data-testid="snapshots" aria-labelledby="snapshots-h">
        <h2 id="snapshots-h" className="font-medium">Snapshots ({snaps.length})</h2>
        <form action={createSnapshotAction.bind(null, packageId)} className="mt-2 flex flex-wrap gap-2">
          <input name="name" required maxLength={120} placeholder="Fall 2026" aria-label="Name of the snapshot" className="input min-w-0 flex-1 basis-40" />
          <SubmitButton className="btn btn-ghost" pending="Saving…">Save a snapshot</SubmitButton>
        </form>
        {snaps.length ? (
          <ul className="mt-3 space-y-1 text-sm">
            {snaps.map((sn) => (
              <li key={sn.slug}><Link prefetch={false} className="underline" href={`/workspace/${packageId}/snapshots/${sn.slug}`}>{sn.name}</Link> <span className="text-muted">· <LocalTime at={sn.created_at} /></span></li>
            ))}
          </ul>
        ) : <p className="mt-3 text-sm text-muted">No snapshots yet.</p>}
      </section>
      <section className="panel mt-5 p-0" id="changes" data-testid="course-history" aria-labelledby="changes-h">
        <div className="px-4 pt-4">
          <h2 id="changes-h" className="font-medium">History</h2>
          <p className="mt-0.5 text-sm text-muted">{page > 1
            ? `Older saved changes, ${COURSE_HISTORY_PAGE} at a time, newest first.`
            : "The course’s latest saved changes, newest first. Open a page’s History to compare or restore its versions."}</p>
        </div>
        {!changes ? (
          <p className="px-4 py-3 text-sm text-muted">The course’s changes can’t be read right now. Please try again in a few minutes.</p>
        ) : changes.entries.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">{page > 1 ? "No older changes." : "No saved changes yet."}</p>
        ) : (
          <ol className="mt-2" data-testid="course-history-list">
            {changes.entries.map((e) => (
              <li key={e.sha} className="border-t border-edge-soft px-4 py-2.5 text-sm" data-testid="course-change">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-ink">
                    {yourComputer(e.summary, owners, user!.id)}
                    {e.restoredAt ? <> from <LocalTime at={e.restoredAt} /></> : null}
                  </span>
                </p>
                <p className="text-xs text-muted"><LocalTime at={e.date} /> · {whoWords(e.who)}</p>
                {(() => {
                  const gone = deletes.get(e.sha);
                  if (!gone || !mayBring(gone)) return null;
                  return (
                    <form action={bringBackAction.bind(null, packageId, e.sha)} className="mt-1" data-testid="bring-back">
                      <SubmitButton className="btn btn-ghost btn-sm min-h-11 sm:min-h-9 pointer-coarse:min-h-11" pending="Bringing back…"
                        title={gone.length === 1 ? "Brings the file back where it was, in one change" : "Brings every file of this change back where it was, in one change; a name taken meanwhile gets (2)"}>
                        {gone.length === 1 ? "Bring it back" : "Bring them back"}
                      </SubmitButton>
                    </form>
                  );
                })()}
                {e.pages.length ? (
                  <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Pages changed">
                    {e.pages.map((p) => (
                      <li key={p.path ?? "settings"} className="inline-flex items-center gap-1">
                        {p.private ? <Lock aria-hidden className="size-3 text-accent" /> : null}
                        <a className="inline-flex min-h-6 items-center underline" href={p.path ? historyLink(packageId, p.path) : settingsHref}
                          title={p.path ? `${p.label}: its History` : "Settings"}>{p.label}</a>
                        {p.private ? <span className="sr-only">(Private)</span> : null}
                        {p.removed ? <span className="text-muted">{p.movedToPrivate ? "(moved to Private)" : "(removed)"}</span> : null}
                      </li>
                    ))}
                    {e.morePages ? <li className="text-muted">and {e.morePages} more</li> : null}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        )}
        {changes && (page > 1 || changes.more) ? (
          <nav className="flex gap-4 border-t border-edge-soft px-4 py-2.5 text-sm" aria-label="More changes">
            {page > 1 ? <a className="link-action inline-block py-1" href={pageHref(page - 1)}>← Newer changes</a> : null}
            {changes.more ? <a className="link-action inline-block py-1" href={pageHref(page + 1)}>Older changes →</a> : null}
          </nav>
        ) : <div className="pb-2" />}
      </section>
    </SectionMain>
  );
}

export default async function HistorySection(props: Parameters<typeof HistorySectionInner>[0]) {
  try {
    return await HistorySectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
