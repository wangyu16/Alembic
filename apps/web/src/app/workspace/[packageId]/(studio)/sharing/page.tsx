import Link from "next/link";
import { PendingLink } from "@/components/pending-link";
import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb, v3Enabled } from "@/lib/db";
import { LocalTime } from "@/lib/local-time";
import { pageName, pageName as pageNameOf } from "@/lib/page-name";
import { newKey, newPages, pendingUpdates, rebuildLink, refreshUpstream, suggestable, updateDifference, upstreamLink, type UpdateDifference } from "@/lib/upstream";
import { licenceLabelOf, sha256Text, type ChapterTitles } from "@alembic/package-ops";
import { renderDocument } from "@alembic/renderer";
import { getRenderTheme } from "@/lib/theme";
import { chapterTitles } from "@/lib/chapter-titles";
import { CompareLines, ReadableText } from "../compare-lines";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { SubmitButton } from "../../../submit-button";
import { jobCreditFor } from "@/lib/job-credit";
import { addChapterAction, decideUpdateAction, sendSuggestionAction, withdrawSuggestionAction } from "./actions";

export const dynamic = "force-dynamic";

const STATE: Record<string, string> = { open: "waiting for the owner", accepted: "accepted", declined: "declined", withdrawn: "withdrawn" };

/**
 * Course sharing (design §6.6): where this course came from and what came of it — the original (credit, updates,
 * suggesting back, what was sent) and the copies others made of it. Suggestions received are decided on their own page.
 */
export default async function CourseSharingPage(props: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; at?: string; suggest?: string; diff?: string; note?: string; keys?: string; sent?: string }> }) {
  // GitHub busy for a moment: the calm page used elsewhere, never "Something went wrong" (blind round A LOW).
  try {
    return await CourseSharing(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}

async function CourseSharing({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; at?: string; suggest?: string; diff?: string; note?: string; keys?: string; sent?: string }> }) {
  const { packageId } = await params;
  const { m: message, at, suggest, diff: diffKey, note: keptNote, keys: keptKeys, sent: sentId } = await searchParams;
  const noticeAt = (section: string) => (message && at === section ? <p className="notice mt-2 text-sm" role="status">{message}</p> : null);
  const ticked = new Set((keptKeys ?? "").split("\n").filter(Boolean));
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/sharing`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const decides = can(role as Role, "update.take");
  const base = `/workspace/${packageId}`;

  // A link lost from the database is rebuilt from the course's own record of its original (audit r1 L9).
  let link = await upstreamLink(packageId);
  if (!link && role === "owner" && (await rebuildLink(packageId, user.id))) link = await upstreamLink(packageId);
  // The original's news and notices are brought up to date here too (blind re-check LOW: not only lazily elsewhere).
  if (link && decides) await refreshUpstream(packageId, user.id).catch((e) => console.error("upstream:", (e as Error).message));
  const all = link && !link.archived ? await pendingUpdates(packageId) : [];
  // Pages new in the original (blind re-check R1): those of chapters this course has can be added; others are counted.
  const fresh = link && !link.archived ? await newPages(packageId).catch(() => null) : null;
  const addable = (fresh?.addable ?? []).filter((p) => !p.is_binary);
  const missing = fresh?.missing ?? [];
  const notAddable = (fresh?.addable ?? []).filter((p) => p.is_binary);
  const beingTakenRows = all.filter((r) => r.taking);
  const pending = all.filter((r) => !r.taking);
  const changed = pending.filter((r) => r.change === "changed");
  const removed = pending.filter((r) => r.change === "removed");
  const takeable = [...changed.filter((r) => !r.is_binary), ...addable];
  // Combining is an assistant job like any other: the one cost line (owner 2026-12-01), read only when it is offered.
  const credit = takeable.length && decides ? await jobCreditFor(supabase, user!.id) : null;
  const offered = link && decides && suggest ? await suggestable(packageId, link) : null;
  const sql = directDb();
  // Every page being taken, pages being added included (blind round 4 LOW).
  const beingTaken = link && sql
    ? (await sql.query<{ p: string }>(`select local_path as p from public.upstream_files where package_id = $1 and taking is not null order by local_path`, [packageId]).catch(() => ({ rows: [] as Array<{ p: string }> }))).rows.map((r) => r.p)
    : beingTakenRows.map((r) => r.local_path);
  const difference = link && decides && diffKey ? await updateDifference(packageId, diffKey).catch(() => null) : null;
  // Pages named by their chapter's title as written (blind round 4 S5).
  const chapters = link ? await chapterTitles(packageId) : [];
  // A page being added is shown as it will look, never as source (blind round 4 S4).
  const addedHtml = difference && difference.kind === "after" && difference.mine === null
    ? renderDocument(pageName(difference.localPath, chapters), difference.after, await getRenderTheme()).replace(/<script\b[\s\S]*?<\/script>/gi, "") : null;
  // "Accepted" only once the change landed in the original (blind round 3 P1): the write's own outcome decides.
  const sent = link && sql ? (await sql.query<{ id: string; state: string; note: string; decision_note: string | null; paths: string[]; created_at: string; author_id: string; files: Array<{ path: string; text: string; baseText?: string }>; wstatus: string | null; wfiles: Array<{ outcome: string }> | null }>(
    `select s.id, s.state, s.note, s.decision_note, s.paths, s.created_at::text, s.author_id, s.files, q.status as wstatus, q.result -> 'files' as wfiles
       from public.course_suggestions s left join public.write_queue q on q.id::text = s.write_id
      where s.from_package = $1 order by s.created_at desc limit 50`, [packageId])).rows : [];
  const stateOf = (s: (typeof sent)[number]) => {
    if (s.state !== "accepted") return STATE[s.state] ?? s.state;
    if (s.wstatus === null) return "accepted";
    if (s.wstatus === "done") return (s.wfiles ?? []).every((f) => f.outcome === "landed" || f.outcome === "combined") ? "accepted" : "accepted, but kept beside the owner's page (it changed at the same moment)";
    return s.wstatus === "queued" || s.wstatus === "processing" || s.wstatus === "retry" ? "accepted, being brought in" : "accepted, but it couldn't be brought in";
  };
  const shown = sentId ? sent.find((s) => s.id === sentId) : undefined;
  const { data: copies } = await supabase.rpc("course_copies", { p: packageId });
  const { count: received } = await supabase.from("course_suggestions").select("id", { count: "exact", head: true }).eq("upstream_id", packageId).eq("state", "open");

  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Course sharing</h1>
      <p className="mt-1 text-sm text-muted">Where this course came from, and the courses adapted from it.</p>
      {message && !["updates", "suggest", "sent"].includes(at ?? "") ? <p className="notice mt-4" role="status">{message}</p> : null}

      {link ? (
        <section className="panel mt-6 p-4" data-testid="original">
          <h2 className="font-medium">Adapted from “{link.title}”</h2>
          <p className="mt-1 text-sm text-muted">
            By {link.ownerName || "its owner"} · {licenceLabelOf(link.licence)} · adapted <LocalTime at={link.adaptedAt} />{link.siteUrl && !link.archived ? <> · <a className="underline" href={link.siteUrl} target="_blank" rel="noreferrer">its website</a></> : null}
          </p>
          {link.archived ? <p className="mt-2 text-sm">The original was archived by its owner. Your course is unchanged; updates and suggestions between the two have stopped.</p> : null}

          <div id="updates" className="mt-4 border-t border-edge-soft pt-3">
            <h3 className="font-medium">Updates from the original</h3>
            {noticeAt("updates")}
            {beingTaken.length ? <p className="mt-1 text-sm text-muted" role="status">Being taken: {beingTaken.map((p) => pageName(p, chapters)).join(", ")}.</p> : null}
            {pending.length + addable.length + notAddable.length + missing.length === 0 ? <p className="mt-1 text-sm text-muted">Nothing new since you adapted it or last took its updates.</p> : !decides ? (
              <p className="mt-1 text-sm text-muted">The original has {pending.length + addable.length + notAddable.length} change{pending.length + addable.length + notAddable.length === 1 ? "" : "s"}; the owner or deputy decides what to take.</p>
            ) : (
              <div className="mt-2 space-y-3 text-sm">
                {changed.length || addable.length ? (
                  <form action={decideUpdateAction.bind(null, packageId, "keep")} className="space-y-2">
                    {addable.length ? (
                      <fieldset>
                        <legend className="text-muted">New in the original (added to your copy as drafts):</legend>
                        <ul className="mt-1 space-y-1">
                          {addable.map((p) => (
                            <li key={p.upstream_path} className="flex flex-wrap items-center gap-x-2">
                              <label className="flex items-center gap-2">
                                {/* A page this course already has at that place on its own: a change to it, not ticked. */}
                                {/* New pages start ticked, also over the empty page started for a chapter added by hand (P3). */}
                                <input type="checkbox" name="key" value={newKey(p.upstream_path)} defaultChecked={!p.exists || p.starter === true} />
                                {/* What was shown (audit round 6 A, H): the original's version, and this course's page it would replace. */}
                                <input type="hidden" name={`u:${newKey(p.upstream_path)}`} value={p.version ?? p.blob_sha} />
                                {p.mineVersion && diffKey !== newKey(p.upstream_path) ? <input type="hidden" name={`v:${newKey(p.upstream_path)}`} value={p.mineVersion} /> : null}
                                <span>{pageName(p.upstream_path, chapters)}{p.exists && !p.starter ? " (your copy has its own page here: taking replaces it, yours stays in History)" : " — add to my copy"}</span>
                              </label>
                              <Link prefetch={false} className="text-xs underline" href={`${base}/sharing?diff=${encodeURIComponent(newKey(p.upstream_path))}#updates`}>{p.exists ? "see the difference" : "see it"}</Link>
                            </li>
                          ))}
                        </ul>
                      </fieldset>
                    ) : null}
                    {changed.length ? <fieldset>
                      <legend className="text-muted">New text in the original (your own changes elsewhere in the page are kept; your version stays in History):</legend>
                      <ul className="mt-1 space-y-1">
                        {changed.map((r) => (
                          <li key={r.file_key} className="flex flex-wrap items-center gap-x-2">
                            <label className="flex items-center gap-2">
                              {/* Only pages with new text start ticked (blind round A M4); a figure can't be taken here. */}
                              <input type="checkbox" name="key" value={r.file_key} defaultChecked={!r.is_binary} />
                              {r.upstream_version ? <input type="hidden" name={`u:${r.file_key}`} value={r.upstream_version} /> : null}
                              <span>{pageName(r.local_path, chapters)}</span>
                            </label>
                            {r.is_binary ? <span className="text-xs text-muted">(a figure: see it on the original’s website)</span>
                              : <Link prefetch={false} className="text-xs underline" href={`${base}/sharing?diff=${encodeURIComponent(r.file_key)}#updates`}>see the difference</Link>}
                          </li>
                        ))}
                      </ul>
                    </fieldset> : null}
                    {difference && diffKey ? <Difference d={difference} k={diffKey} chapters={chapters} addedHtml={addedHtml} /> : diffKey && (changed.some((r) => r.file_key === diffKey) || addable.some((p) => newKey(p.upstream_path) === diffKey)) ? <p className="text-muted">The difference can’t be read right now. Please try again in a moment.</p> : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {takeable.length ? <SubmitButton name="take" className="btn btn-primary btn-sm" formAction={decideUpdateAction.bind(null, packageId, "take")} pending="Taking…">Take the original’s text</SubmitButton> : null}
                      <SubmitButton name="keep" className="btn btn-ghost btn-sm" pending="Saving…">Keep mine</SubmitButton>
                      {takeable.length ? (
                        <span className="flex flex-wrap items-center gap-2">
                          <SubmitButton name="assistant" className="btn btn-ghost btn-sm" formAction={decideUpdateAction.bind(null, packageId, "assistant")} pending="Starting…" disabled={!credit || credit.limit === null}>
                            Let the assistant combine
                          </SubmitButton>
                          {credit ? <span className="text-xs text-muted">{credit.line}</span> : null}
                        </span>
                      ) : null}
                    </div>
                  </form>
                ) : null}
                {/* A chapter the original added, in one click with its pages (blind round 3 P3), by its own title. */}
                {missing.map((m) => (
                  <form key={m.slug} action={addChapterAction.bind(null, packageId, m.slug)} className="flex flex-wrap items-center gap-2">
                    <span className="text-muted">New chapter in the original:</span>
                    <SubmitButton className="btn btn-ghost btn-sm" pending="Adding…">Add the chapter “{m.title}” with its {m.pages.length === 1 ? "page" : `${m.pages.length} pages`}</SubmitButton>
                  </form>
                ))}
                {notAddable.length ? (
                  <form action={decideUpdateAction.bind(null, packageId, "keep")} className="space-y-1">
                    <p className="text-muted">Also new in the original: figures, which can’t be taken here (see them on its website).</p>
                    <ul className="space-y-0.5">
                      {notAddable.map((p) => (
                        <li key={p.upstream_path}>{pageName(p.upstream_path, chapters)}<input type="hidden" name="key" value={newKey(p.upstream_path)} /><input type="hidden" name={`u:${newKey(p.upstream_path)}`} value={p.version ?? p.blob_sha} /></li>
                      ))}
                    </ul>
                    <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">OK</SubmitButton>
                  </form>
                ) : null}
                {removed.length ? (
                  <form action={decideUpdateAction.bind(null, packageId, "keep")} className="space-y-1">
                    <p className="text-muted">No longer on the original’s website (your copy keeps {removed.length === 1 ? "it" : "them"}):</p>
                    <ul className="space-y-0.5">
                      {removed.map((r) => (
                        <li key={r.file_key}>{pageName(r.local_path, chapters)}<input type="hidden" name="key" value={r.file_key} /></li>
                      ))}
                    </ul>
                    <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">OK</SubmitButton>
                  </form>
                ) : null}
              </div>
            )}
          </div>

          {!link.archived && decides ? (
            <div id="suggest" className="mt-4 border-t border-edge-soft pt-3">
              <h3 className="font-medium">Suggest back to the original</h3>
              {noticeAt("suggest")}
              {!offered ? (
                <p className="mt-1 text-sm">
                  <PendingLink className="underline" href={`${base}/sharing?suggest=1#suggest`} pending="Looking for what you changed…">Find what you changed</PendingLink>
                  <span className="text-muted"> in documents that came from the original.</span>
                </p>
              ) : offered.length === 0 ? (
                <p className="mt-1 text-sm text-muted">You haven’t changed any published document that came from the original.</p>
              ) : (
                <form action={sendSuggestionAction.bind(null, packageId)} className="mt-2 space-y-2 text-sm">
                  <ul className="space-y-1">
                    {offered.map(({ link: l, sent: already, waiting }) => (
                      <li key={l.key}><label className="flex items-center gap-2"><input type="checkbox" name="key" value={l.key} defaultChecked={ticked.size ? ticked.has(l.key) : !already} /> {pageName(l.localPath, chapters)}{already ? <span className="text-xs text-muted">{waiting ? "(already sent as it is now, waiting for the owner: it isn't sent again)" : "(already sent as it is now)"}</span> : null}</label></li>
                    ))}
                  </ul>
                  <label className="block">
                    <span className="text-muted">A note for the original’s owner: what you changed and why</span>
                    <textarea name="note" rows={3} maxLength={2000} className="input mt-1 w-full" defaultValue={keptNote?.slice(0, 2000) ?? ""} />
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" name="confirm" className="mt-1" required />
                    <span>Send these documents as they are now, with my name and this note, to the owner of “{link.title}”. They decide whether to bring the changes in.</span>
                  </label>
                  <SubmitButton className="btn btn-primary btn-sm" pending="Sending…">Suggest back</SubmitButton>
                </form>
              )}
            </div>
          ) : null}

          {sent.length ? (
            <div id="sent" className="mt-4 border-t border-edge-soft pt-3">
              <h3 className="font-medium">Sent to the original</h3>
              {noticeAt("sent")}
              <ul className="mt-2 space-y-2 text-sm">
                {sent.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span>{s.paths.map((p) => pageName(p, chapters)).join(", ")}</span>
                    <span className="text-muted">· <LocalTime at={s.created_at} /> · {stateOf(s)}</span>
                    {s.files.length ? <Link prefetch={false} className="text-xs underline" href={`${base}/sharing?sent=${s.id}#sent`}>see what you sent</Link> : null}
                    {s.note ? <span className="w-full text-muted">Your note: {s.note}</span> : null}
                    {s.decision_note ? <span className="w-full text-muted">Their note: {s.decision_note}</span> : null}
                    {s.state === "open" && s.author_id === user.id ? (
                      <form action={withdrawSuggestionAction.bind(null, packageId, s.id)}><SubmitButton className="underline" pending="Withdrawing…">Withdraw</SubmitButton></form>
                    ) : null}
                  </li>
                ))}
              </ul>
              {/* What was sent (blind round 3 LOW): each page against the version it started from. */}
              {shown ? shown.files.map((f) => (
                <section key={f.path} className="mt-2 rounded border border-edge-soft p-2" data-testid="sent-difference">
                  <p className="text-xs uppercase tracking-wide text-muted">{pageName(f.path, chapters)}: {f.baseText ? "what you changed" : "the page you sent"}</p>
                  {f.baseText ? <CompareLines before={f.baseText} after={f.text} beforeLabel="the page as it was" afterLabel="what you sent" /> : <ReadableText text={f.text} className="mt-1 max-h-[50vh]" />}
                </section>
              )) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="panel mt-6 p-4" data-testid="copies">
        <h2 className="font-medium">Courses adapted from this one</h2>
        {(copies ?? []).length === 0 ? <p className="mt-1 text-sm text-muted">None yet. When someone adapts this course, their copy and its owner show here; nothing changes in yours.</p> : (
          <ul className="mt-2 space-y-1 text-sm">
            {((copies ?? []) as Array<{ package_id: string; title: string; owner_name: string; adapted_at: string }>).map((c) => (
              <li key={c.package_id}>“{c.title}” · {c.owner_name} · <LocalTime at={c.adapted_at} /></li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm">
          <Link prefetch={false} className="underline" href={`${base}/suggestions`}>Suggestions received{received ? ` (${received} waiting)` : ""}</Link>
        </p>
      </section>
    </main>
  );
}

/**
 * "See the difference" before Take (audit round 4 A1/A2): the page after taking, or, where you and the original
 * changed the same passage, both results and a choice; the version seen is sent with it, so a newer save is kept.
 */
function Difference({ d, k, chapters, addedHtml }: { d: UpdateDifference; k: string; chapters: ChapterTitles; addedHtml: string | null }) {
  const pageName = (p: string) => pageNameOf(p, chapters);
  return (
    <section className="rounded border border-edge-soft p-2" data-testid="update-difference">
      {d.version ? <input type="hidden" name={`v:${k}`} value={d.version} /> : null}
      {d.kind === "after" ? (
        <>
          <p className="text-xs uppercase tracking-wide text-muted">{pageName(d.localPath)}: {d.mine === null ? "the page as it will be added" : "what taking changes"}</p>
          {d.combined ? <p className="mt-1 text-xs text-muted">Your own changes to this page are kept, combined with the original’s.</p> : null}
          {d.replaced ? <p className="mt-1 text-xs text-warn">Taking replaces your page with the original’s (your version stays in History).</p> : null}
          {d.mine === null
            ? (addedHtml ? <iframe title={pageName(d.localPath)} sandbox="" srcDoc={addedHtml} className="mt-1 h-[50vh] w-full rounded border border-edge-soft bg-canvas" data-testid="added-preview" /> : <ReadableText text={d.after} className="mt-1 max-h-[50vh]" />)
            : <CompareLines before={d.mine} after={d.after} beforeLabel="your page now" afterLabel="your page after taking" />}
        </>
      ) : d.whole ? (
        <>
          <p className="text-xs font-medium text-warn">Your page and the original’s can’t be combined passage by passage: choose which page to keep.</p>
          <CompareLines before={d.keepMine} after={d.takeTheirs} beforeLabel="your page" afterLabel="the original's page (yours stays in History)" />
          {/* What the options write, exactly as shown (audit round 5 B1): anything else at Take asks again. */}
          <input type="hidden" name={`h:${k}`} value={d.hash} />
          <fieldset className="mt-2 flex flex-wrap gap-x-4 text-sm">
            <legend className="sr-only">For {pageName(d.localPath)}</legend>
            <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:0`} value="ours" defaultChecked /> Keep my page</label>
            <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:0`} value="theirs" /> Take the original’s page</label>
          </fieldset>
          <p className="mt-1 text-xs text-muted">Then press “Take the original’s text” below.</p>
        </>
      ) : (
        <>
          {/* One choice per passage you and the original both changed (blind round 3 P2); everything else is combined. */}
          <p className="text-xs font-medium text-warn">{d.passages.length === 1 ? "You and the original changed the same passage: choose which to keep." : `You and the original changed ${d.passages.length} passages: choose for each.`} Everything else is combined either way.</p>
          <input type="hidden" name={`h:${k}`} value={d.hash} />
          {d.passages.map((p, n) => (
            <fieldset key={n} className="mt-2 rounded border border-edge-soft p-2 text-sm">
              <legend className="px-1 text-xs uppercase tracking-wide text-muted">Passage {n + 1}</legend>
              <p className="text-xs text-muted">Yours</p>
              <ReadableText text={p.ours} className="max-h-48" />
              <p className="mt-1 text-xs text-muted">The original’s</p>
              <ReadableText text={p.theirs} className="max-h-48" />
              <div className="mt-1 flex flex-wrap gap-x-4">
                <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:${n}`} value="ours" defaultChecked /> Keep mine</label>
                <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:${n}`} value="theirs" /> Take the original’s</label>
              </div>
            </fieldset>
          ))}
          <p className="mt-1 text-xs text-muted">Then press “Take the original’s text” below.</p>
        </>
      )}
    </section>
  );
}
