import Link from "next/link";
import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { combineSize } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb, v3Enabled } from "@/lib/db";
import { LocalTime } from "@/lib/local-time";
import { pageName } from "@/lib/page-name";
import { newKey, newPages, pendingUpdates, rebuildLink, refreshUpstream, suggestable, updateDifference, upstreamLink, type UpdateDifference } from "@/lib/upstream";
import { diffLines, licenceLabelOf, sha256Text } from "@alembic/package-ops";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { SubmitButton } from "../../../submit-button";
import { JOB_SIZES } from "../assistant/sizes";
import { addChapterAction, decideUpdateAction, sendSuggestionAction, withdrawSuggestionAction } from "./actions";

export const dynamic = "force-dynamic";

const STATE: Record<string, string> = { open: "waiting for the owner", accepted: "accepted", declined: "declined", withdrawn: "withdrawn" };

/**
 * Course sharing (design §6.6): where this course came from and what came of it — the original (credit, updates,
 * suggesting back, what was sent) and the copies others made of it. Suggestions received are decided on their own page.
 */
export default async function CourseSharingPage(props: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; suggest?: string; diff?: string; note?: string; keys?: string; sent?: string }> }) {
  // GitHub busy for a moment: the calm page used elsewhere, never "Something went wrong" (blind round A LOW).
  try {
    return await CourseSharing(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}

async function CourseSharing({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; suggest?: string; diff?: string; note?: string; keys?: string; sent?: string }> }) {
  const { packageId } = await params;
  const { m: message, suggest, diff: diffKey, note: keptNote, keys: keptKeys, sent: sentId } = await searchParams;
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
  const beingTaken = all.filter((r) => r.taking);
  const pending = all.filter((r) => !r.taking);
  const changed = pending.filter((r) => r.change === "changed");
  const removed = pending.filter((r) => r.change === "removed");
  const takeable = [...changed.filter((r) => !r.is_binary), ...addable];
  const size = JOB_SIZES.find((s) => s.id === combineSize(takeable.length)) ?? JOB_SIZES[0];
  const offered = link && decides && suggest ? await suggestable(packageId, link) : null;
  const sql = directDb();
  const difference = link && decides && diffKey ? await updateDifference(packageId, diffKey).catch(() => null) : null;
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
      {message ? <p className="notice mt-4" role="status">{message}</p> : null}

      {link ? (
        <section className="panel mt-6 p-4" data-testid="original">
          <h2 className="font-medium">Adapted from “{link.title}”</h2>
          <p className="mt-1 text-sm text-muted">
            By {link.ownerName || "its owner"} · {licenceLabelOf(link.licence)} · adapted <LocalTime at={link.adaptedAt} />{link.siteUrl && !link.archived ? <> · <a className="underline" href={link.siteUrl} target="_blank" rel="noreferrer">its website</a></> : null}
          </p>
          {link.archived ? <p className="mt-2 text-sm">The original was archived by its owner. Your course is unchanged; updates and suggestions between the two have stopped.</p> : null}

          <div id="updates" className="mt-4 border-t border-edge-soft pt-3">
            <h3 className="font-medium">Updates from the original</h3>
            {beingTaken.length ? <p className="mt-1 text-sm text-muted" role="status">Being taken: {beingTaken.map((r) => pageName(r.local_path)).join(", ")}.</p> : null}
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
                                <span>{pageName(p.upstream_path)}{p.exists && !p.starter ? " (your copy has its own page here: taking replaces it, yours stays in History)" : " — add to my copy"}</span>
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
                              <span>{pageName(r.local_path)}</span>
                            </label>
                            {r.is_binary ? <span className="text-xs text-muted">(a figure: see it on the original&apos;s website)</span>
                              : <Link prefetch={false} className="text-xs underline" href={`${base}/sharing?diff=${encodeURIComponent(r.file_key)}#updates`}>see the difference</Link>}
                          </li>
                        ))}
                      </ul>
                    </fieldset> : null}
                    {difference && diffKey ? <Difference d={difference} k={diffKey} /> : diffKey && (changed.some((r) => r.file_key === diffKey) || addable.some((p) => newKey(p.upstream_path) === diffKey)) ? <p className="text-muted">The difference can&apos;t be read right now. Please try again in a moment.</p> : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {takeable.length ? <SubmitButton className="btn btn-primary btn-sm" formAction={decideUpdateAction.bind(null, packageId, "take")} pending="Taking…">Take the original&apos;s text</SubmitButton> : null}
                      <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Keep mine</SubmitButton>
                      {takeable.length ? (
                        <span title={`${size.usually}; at most ${size.hold} credits set aside, paid by you`}>
                          <SubmitButton className="btn btn-ghost btn-sm" formAction={decideUpdateAction.bind(null, packageId, "assistant")} pending="Starting…">
                            Let the assistant combine ({size.usually}; at most {size.hold} credits)
                          </SubmitButton>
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
                    <p className="text-muted">Also new in the original: figures, which can&apos;t be taken here (see them on its website).</p>
                    <ul className="space-y-0.5">
                      {notAddable.map((p) => (
                        <li key={p.upstream_path}>{pageName(p.upstream_path)}<input type="hidden" name="key" value={newKey(p.upstream_path)} /><input type="hidden" name={`u:${newKey(p.upstream_path)}`} value={p.version ?? p.blob_sha} /></li>
                      ))}
                    </ul>
                    <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">OK</SubmitButton>
                  </form>
                ) : null}
                {removed.length ? (
                  <form action={decideUpdateAction.bind(null, packageId, "keep")} className="space-y-1">
                    <p className="text-muted">No longer on the original&apos;s website (your copy keeps {removed.length === 1 ? "it" : "them"}):</p>
                    <ul className="space-y-0.5">
                      {removed.map((r) => (
                        <li key={r.file_key}>{pageName(r.local_path)}<input type="hidden" name="key" value={r.file_key} /></li>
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
              {!offered ? (
                <p className="mt-1 text-sm">
                  <Link prefetch={false} className="underline" href={`${base}/sharing?suggest=1#suggest`}>Find what you changed</Link>
                  <span className="text-muted"> in documents that came from the original.</span>
                </p>
              ) : offered.length === 0 ? (
                <p className="mt-1 text-sm text-muted">You haven&apos;t changed any published document that came from the original.</p>
              ) : (
                <form action={sendSuggestionAction.bind(null, packageId)} className="mt-2 space-y-2 text-sm">
                  <ul className="space-y-1">
                    {offered.map(({ link: l }) => (
                      <li key={l.key}><label className="flex items-center gap-2"><input type="checkbox" name="key" value={l.key} defaultChecked={ticked.size ? ticked.has(l.key) : true} /> {pageName(l.localPath)}</label></li>
                    ))}
                  </ul>
                  <label className="block">
                    <span className="text-muted">A note for the original&apos;s owner: what you changed and why</span>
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
              <ul className="mt-2 space-y-2 text-sm">
                {sent.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span>{s.paths.map((p) => pageName(p)).join(", ")}</span>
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
                  <p className="text-xs uppercase tracking-wide text-muted">{pageName(f.path)}: {f.baseText ? "what you changed (−/+)" : "the page you sent"}</p>
                  {f.baseText ? <Lines a={f.baseText} b={f.text} fallback={f.text} /> : <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap text-xs leading-5">{f.text}</pre>}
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

/** "See the difference": this course's page now against the page after Take (blind re-check R2), markup muted. */
function Lines({ a, b, fallback }: { a: string; b: string; fallback: string }) {
  const x = diffLines(a, b);
  return x.ok ? (
    <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap text-xs leading-5">
      {x.lines.map((l, k) => l.op === "fold"
        ? <div key={k} className="text-muted">… {l.count} unchanged lines …</div>
        : <div key={k} className={`${l.op === "add" ? "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)] text-ink" : l.op === "remove" ? "bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] text-ink line-through" : ""} ${isMarkup(l.text) ? "opacity-50" : ""}`}>{l.op === "add" ? "+ " : l.op === "remove" ? "− " : "  "}{l.text}</div>)}
    </pre>
  ) : <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap text-xs leading-5">{fallback}</pre>;
}

/**
 * "See the difference" before Take (audit round 4 A1/A2): the page after taking, or, where you and the original
 * changed the same passage, both results and a choice; the version seen is sent with it, so a newer save is kept.
 */
function Difference({ d, k }: { d: UpdateDifference; k: string }) {
  return (
    <section className="rounded border border-edge-soft p-2" data-testid="update-difference">
      {d.version ? <input type="hidden" name={`v:${k}`} value={d.version} /> : null}
      {d.kind === "after" ? (
        <>
          <p className="text-xs uppercase tracking-wide text-muted">{pageName(d.localPath)}: {d.mine === null ? "the page as it will be added" : "your page now (−) and after taking (+)"}</p>
          {d.combined ? <p className="mt-1 text-xs text-muted">Your own changes to this page are kept, combined with the original&apos;s.</p> : null}
          {d.replaced ? <p className="mt-1 text-xs text-warn">Taking replaces your page with the original&apos;s (your version stays in History).</p> : null}
          <Lines a={d.mine ?? ""} b={d.after} fallback={d.after} />
        </>
      ) : d.whole ? (
        <>
          <p className="text-xs font-medium text-warn">Your page and the original&apos;s can&apos;t be combined passage by passage: choose which page to keep.</p>
          <p className="mt-2 text-xs uppercase tracking-wide text-muted">Keeping your page</p>
          <Lines a={d.mine ?? ""} b={d.keepMine} fallback={d.keepMine} />
          <p className="mt-2 text-xs uppercase tracking-wide text-muted">Taking the original&apos;s page (yours stays in History)</p>
          <Lines a={d.mine ?? ""} b={d.takeTheirs} fallback={d.takeTheirs} />
          {/* What the options write, exactly as shown (audit round 5 B1): anything else at Take asks again. */}
          <input type="hidden" name={`h:${k}`} value={d.hash} />
          <fieldset className="mt-2 flex flex-wrap gap-x-4 text-sm">
            <legend className="sr-only">For {pageName(d.localPath)}</legend>
            <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:0`} value="ours" defaultChecked /> Keep my page</label>
            <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:0`} value="theirs" /> Take the original&apos;s page</label>
          </fieldset>
          <p className="mt-1 text-xs text-muted">Then press “Take the original&apos;s text” below.</p>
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
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.ours || "(nothing)"}</pre>
              <p className="mt-1 text-xs text-muted">The original&apos;s</p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.theirs || "(nothing)"}</pre>
              <div className="mt-1 flex flex-wrap gap-x-4">
                <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:${n}`} value="ours" defaultChecked /> Keep mine</label>
                <label className="flex items-center gap-2"><input type="radio" name={`c:${k}:${n}`} value="theirs" /> Take the original&apos;s</label>
              </div>
            </fieldset>
          ))}
          <p className="mt-1 text-xs text-muted">Then press “Take the original&apos;s text” below.</p>
        </>
      )}
    </section>
  );
}

/** Page markup (slide breaks, comments) is shown muted in comparisons (blind re-check LOW). */
const isMarkup = (line: string) => /^\s*<!--.*-->\s*$/.test(line);
