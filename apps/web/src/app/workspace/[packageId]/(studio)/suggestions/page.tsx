import Link from "next/link";
import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { diffLines, sha256Text, type SuggestionFile } from "@alembic/package-ops";
import { githubBusyMessage, manyFiles, planSuggestion, previewHash, type PlannedFile } from "@/lib/upstream";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb, v3Enabled } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { LocalTime } from "@/lib/local-time";
import { pageName } from "@/lib/page-name";
import { SubmitButton } from "../../../submit-button";
import { acceptSuggestionAction, declineSuggestionAction, muteAction } from "../sharing/actions";

export const dynamic = "force-dynamic";

/** Suggestions shown, and pages read, per view (audit r2 LOW 4). */
const MAX_SHOWN = 20;
const MAX_READS = 40;

interface Row { id: string; author_id: string; author: string; from_title: string; note: string; files: SuggestionFile[]; created_at: string; muted: boolean }

/**
 * Suggestions received (design §8.6 #29): what adopters suggested back, each compared with this course as it is now.
 * Opening this page is what "opening a suggestion" means: nothing reads them before (no assistant work starts).
 * Accepting brings a suggestion in as the decider's own change under the version rule, credited to its author.
 */
export default async function SuggestionsPage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const { packageId } = await params;
  const { m: message } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/suggestions`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const decides = can(role as Role, "suggestion.decide");
  const isOwner = role === "owner";
  const sql = directDb();
  const rows = sql ? (await sql.query<Row>(
    `select s.id, s.author_id, coalesce(pr.display_name, pr.github_username, 'someone') as author, coalesce(fp.title, 'a course') as from_title, s.note, s.files,
            s.created_at::text, exists (select 1 from public.suggestion_mutes m where m.package_id = s.upstream_id and m.muted_user = s.author_id) as muted
       from public.course_suggestions s left join public.profiles pr on pr.id = s.author_id left join public.packages fp on fp.id = s.from_package
      where s.upstream_id = $1 and s.state = 'open' order by muted, s.created_at limit ${MAX_SHOWN}`, [packageId])).rows : [];
  // Each suggestion planned exactly as Accept would apply it (blind round A H2), at one head, at most MAX_READS pages.
  const c = rows.length ? await courseRepo(packageId).catch(() => null) : null;
  let head: string | null = null;
  let busy: string | null = null;
  try { head = c ? await c.repo.head() : null; } catch (e) { busy = githubBusyMessage(e); }
  const read = c ? (rows.flatMap((r) => r.files).length <= 20 ? (sha: string, p: string) => c.repo.readFile(sha, p) : manyFiles(c.client, { owner: c.owner, repo: c.name }).text) : null;
  const plans = new Map<string, PlannedFile[]>();
  let reads = 0;
  if (c && head && read) {
    for (const r of rows) {
      if (reads + r.files.length > MAX_READS) break;
      reads += r.files.length;
      try {
        const p = await planSuggestion(packageId, r.files, { head, read });
        if (p) plans.set(r.id, p);
      } catch (e) { busy ??= githubBusyMessage(e); break; }
    }
  }
  // The course can't be reached: said plainly, and nothing is offered to accept (audit r2 LOW 6).
  const unreachable = rows.length > 0 && (!c || !head || (plans.size === 0 && rows.length > 0));
  const mutedPeople = isOwner && sql ? (await sql.query<{ id: string; name: string }>(
    `select m.muted_user as id, coalesce(pr.display_name, pr.github_username, 'someone') as name from public.suggestion_mutes m
       left join public.profiles pr on pr.id = m.muted_user where m.package_id = $1 order by m.muted_at`, [packageId])).rows.map((x) => [x.id, x.name] as const) : [];

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Suggestions received</h1>
      <p className="mt-1 text-sm text-muted">{decides
        ? "Changes suggested back by people who adapted this course. Accepting one brings it in as your change, credited to them, combined with any changes you made since; where you both changed the same passage, you choose which to keep."
        : "Changes suggested back by people who adapted this course. The owner or deputy decides whether to bring them in."}</p>
      {message ? <p className="notice mt-4" role="status">{message}</p> : null}
      {unreachable ? <p className="notice mt-4" role="alert">{busy ?? "This course can't be reached right now, so the suggestions can't be compared with it. Please try again in a moment."}</p> : null}
      {rows.length === 0 ? <p className="mt-6">No suggestions are waiting. <Link className="underline" href={`/workspace/${packageId}/sharing`}>Course sharing</Link></p> : null}
      {!unreachable && rows.some((r) => !plans.has(r.id)) ? <p className="mt-4 text-sm text-muted">More suggestions are waiting: decide these first, and the next ones show.</p> : null}
      <ul className="mt-6 space-y-6">
        {(unreachable ? [] : rows.filter((r) => plans.has(r.id))).map((r) => (
          <li key={r.id} className="panel p-4" data-testid="suggestion">
            <p className="font-medium">{r.author} <span className="font-normal text-muted">from “{r.from_title}” · <LocalTime at={r.created_at} />{r.muted ? " · muted" : ""}</span></p>
            {r.note ? <p className="mt-2 whitespace-pre-wrap text-sm">{r.note}</p> : null}
            {plans.get(r.id)!.some((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base") ? (
              <p className="mt-2 text-sm font-medium text-warn">
                A suggestion from {r.author} for {listOf(plans.get(r.id)!.filter((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base").map((p) => `“${pageName(p.file.path)}”`))} touches a passage {decides ? "you" : "the owner"} also changed: {decides ? "choose which to keep" : "the owner or deputy chooses which to keep"}.
              </p>
            ) : null}
            {plans.get(r.id)!.map(({ file: f, current: now, base, plan }) => {
              // What Accept will do, shown before it is done: the page now against the page after accepting.
              const after = plan.kind === "clean" || plan.kind === "add" ? plan.text : null;
              const d = after !== null ? diffLines(now ?? "", after) : null;
              const theirs = base !== null ? diffLines(base, f.text) : diffLines(now ?? "", f.text);
              const changedSince = now !== null && textVersion(now) !== f.baseVersion;
              return (
                <section key={f.path} className="mt-3">
                  <h2 className="text-sm font-medium">{pageName(f.path)}</h2>
                  {plan.kind === "unchanged" ? <p className="mt-1 text-sm text-muted">The page already has this change.</p>
                    : plan.kind === "add" ? <p className="mt-1 text-sm text-muted">This page isn&apos;t in the course now: accepting adds it as shown.</p>
                    : plan.kind === "clean" ? <p className="mt-1 text-sm text-muted">{changedSince ? (decides ? "You changed this page since they copied it, in other places: accepting combines both, keeping your changes." : "The owner's page has changed since they copied it, in other places: accepting combines both.") : (decides ? "Accepting changes your page as shown." : "Accepting changes the page as shown.")}</p>
                    : plan.kind === "overlap" ? <p className="mt-1 text-sm text-muted">Their changes elsewhere are combined with {decides ? "yours" : "the owner's"} either way. For the {plan.overlaps === 1 ? "passage" : `${plan.overlaps} passages`} {decides ? "you both changed" : "both changed"}, {decides ? "choose" : "the owner chooses"}:</p>
                    : <p className="mt-1 text-sm text-muted">The version they started from can&apos;t be found, so their page can&apos;t be combined with {decides ? "yours" : "the owner's"}: it can only be taken as a whole ({decides ? "your" : "the"} version stays in History). Their page compared with {decides ? "yours" : "the page now"}:</p>}
                  {d ? (d.ok ? <Diff d={d} label={decides ? "Your page after accepting" : "The page after accepting"} /> : <Whole text={after!} />) : null}
                  {plan.kind === "no-base" ? (theirs.ok ? <Diff d={theirs} label="Their page compared with yours" /> : <Whole text={f.text} />) : null}
                  {/* What is at stake, as shown (audit round 5 B2): anything else at Accept asks again. */}
                  {decides && (plan.kind === "overlap" || plan.kind === "no-base") ? (
                    <input type="hidden" form={`accept-${r.id}`} name={`h:${f.path}`}
                      value={plan.kind === "overlap" ? previewHash({ passages: plan.passages }) : previewHash({ passages: [], whole: true, keepMine: now ?? "", takeTheirs: f.text })} />
                  ) : null}
                  {/* One choice per passage both changed (blind round 3 P2), each shown; everything else is combined. */}
                  {plan.kind === "overlap" ? plan.passages.map((p, n) => (
                    <fieldset key={n} className="mt-2 rounded border border-edge-soft p-2 text-sm">
                      <legend className="px-1 text-xs uppercase tracking-wide text-muted">Passage {n + 1}{plan.passages.length > 1 ? ` of ${plan.passages.length}` : ""}</legend>
                      <p className="text-xs text-muted">{decides ? "Yours" : "The owner's"}</p>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.ours || "(nothing)"}</pre>
                      <p className="mt-1 text-xs text-muted">Theirs</p>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.theirs || "(nothing)"}</pre>
                      {decides ? (
                        <div className="mt-1 flex flex-wrap gap-x-4">
                          <label className="flex items-center gap-2"><input type="radio" form={`accept-${r.id}`} name={`c:${f.path}:${n}`} value="ours" required /> Keep mine</label>
                          <label className="flex items-center gap-2"><input type="radio" form={`accept-${r.id}`} name={`c:${f.path}:${n}`} value="theirs" required /> Take theirs</label>
                        </div>
                      ) : null}
                    </fieldset>
                  )) : null}
                  {decides && plan.kind === "no-base" ? (
                    <fieldset className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      <legend className="sr-only">For {pageName(f.path)}</legend>
                      <label className="flex items-center gap-2"><input type="radio" form={`accept-${r.id}`} name={`c:${f.path}`} value="ours" required /> Leave my page as it is</label>
                      <label className="flex items-center gap-2"><input type="radio" form={`accept-${r.id}`} name={`c:${f.path}`} value="theirs" required /> Take their whole page</label>
                    </fieldset>
                  ) : null}
                </section>
              );
            })}
            {decides ? (
              <div className="mt-3 flex flex-wrap items-start gap-3">
                {/* The page versions previewed go with the choice (audit round 4 A2): a newer save is kept, not overwritten. */}
                <form id={`accept-${r.id}`} action={acceptSuggestionAction.bind(null, packageId, r.id, plans.get(r.id)!.some((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base") ? "pages" : "none")}>
                  {plans.get(r.id)!.filter((p) => p.current !== null).map((p) => <input key={p.file.path} type="hidden" name={`v:${p.file.path}`} value={textVersion(p.current!)} />)}
                  <SubmitButton className="btn btn-primary btn-sm" pending="Accepting…">{plans.get(r.id)!.some((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base") ? "Accept with these choices" : "Accept"}</SubmitButton>
                </form>
                {/* Two steps (blind round A LOW): opening Decline offers the note before anything is sent. */}
                <details className="min-w-0 flex-1">
                  <summary className="btn btn-ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden">Decline…</summary>
                  <form action={declineSuggestionAction.bind(null, packageId, r.id)} className="mt-2 flex flex-col gap-2">
                    <label className="text-sm text-muted" htmlFor={`note-${r.id}`}>A note for {r.author} (optional): why, or what would work better</label>
                    <textarea id={`note-${r.id}`} name="note" rows={2} maxLength={2000} className="input w-full text-sm" />
                    <div><SubmitButton className="btn btn-ghost btn-sm" pending="Declining…">Send the decline</SubmitButton></div>
                  </form>
                </details>
                {isOwner && !r.muted && r.author_id !== user.id ? <form action={muteAction.bind(null, packageId, r.author_id, true)}><SubmitButton className="underline text-sm" pending="Muting…">Mute {r.author}</SubmitButton></form> : null}
              </div>
            ) : <p className="mt-3 text-sm text-muted">Waiting for the course owner.</p>}
          </li>
        ))}
      </ul>
      {isOwner && mutedPeople.length ? (
        <section className="mt-8 text-sm">
          <h2 className="font-medium">Muted</h2>
          <p className="text-muted">Their suggestions are kept here but don&apos;t reach Needs you. They aren&apos;t told.</p>
          <ul className="mt-2 space-y-1">
            {mutedPeople.map(([id, name]) => (
              <li key={id} className="flex items-center gap-2">{name} <form action={muteAction.bind(null, packageId, id, false)}><SubmitButton className="underline" pending="Unmuting…">Unmute</SubmitButton></form></li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}

/** Too large to compare: the whole page is shown, so nothing is accepted unseen (audit r1 M4). */
function Whole({ text }: { text: string }) {
  return (
    <details className="mt-1 text-sm" open>
      <summary className="cursor-pointer">Too different or too large to compare here: the whole page</summary>
      <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded border border-edge-soft p-2 text-xs leading-5">{text}</pre>
    </details>
  );
}

function Diff({ d, label }: { d: Extract<ReturnType<typeof diffLines>, { ok: true }>; label?: string }) {
  return (
    <>
      {label ? <p className="mt-2 text-xs uppercase tracking-wide text-muted">{label}</p> : null}
      <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded border border-edge-soft p-2 text-xs leading-5">
        {d.lines.map((l, k) => l.op === "fold"
          ? <div key={k} className="text-muted">… {l.count} unchanged lines …</div>
          : <div key={k} className={`${l.op === "add" ? "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)] text-ink" : l.op === "remove" ? "bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] text-ink line-through" : ""} ${/^\s*<!--.*-->\s*$/.test(l.text) ? "opacity-50" : ""}`}>{l.op === "add" ? "+ " : l.op === "remove" ? "− " : "  "}{l.text}</div>)}
      </pre>
    </>
  );
}

const listOf = (names: string[]) => { const n = [...new Set(names)]; return n.length <= 2 ? n.join(" and ") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`; };
