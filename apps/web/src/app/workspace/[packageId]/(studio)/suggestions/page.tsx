import Link from "next/link";
import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { diffLines, type SuggestionFile } from "@alembic/package-ops";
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
  const c = rows.length ? await courseRepo(packageId).catch(() => null) : null;
  const head = c ? await c.repo.head().catch(() => null) : null;
  // The course can't be reached: said plainly, and nothing is offered to accept (audit r2 LOW 6).
  const unreachable = rows.length > 0 && (!c || !head);
  const current = new Map<string, string | null>();
  // At most MAX_READS pages are read for one view (audit r2 LOW 4); the rest show on the next one.
  const paths = [...new Set(rows.flatMap((r) => r.files.map((f) => f.path)))].slice(0, MAX_READS);
  if (c && head) for (const p of paths) current.set(p, await c.repo.readFile(head, p));
  // The version each suggestion started from, when this course changed the file since (audit r1 L11): their own
  // changes are shown against it, so the owner sees what they changed, not what the owner changed meanwhile.
  const baseText = new Map<string, string | null>();
  if (c && sql) {
    for (const f of rows.flatMap((r) => r.files).filter((x) => current.has(x.path)).slice(0, MAX_READS)) {
      const now = current.get(f.path);
      const key = `${f.path}\0${f.baseVersion}`;
      if (baseText.has(key) || (now != null && textVersion(now) === f.baseVersion)) continue;
      const { rows: v } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [packageId, f.path, f.baseVersion]);
      const t = v[0] ? await c.repo.readFile(v[0].commit_sha, f.path).catch(() => null) : null;
      baseText.set(key, t !== null && textVersion(t) === f.baseVersion ? t : null);
    }
  }
  const mutedPeople = isOwner && sql ? (await sql.query<{ id: string; name: string }>(
    `select m.muted_user as id, coalesce(pr.display_name, pr.github_username, 'someone') as name from public.suggestion_mutes m
       left join public.profiles pr on pr.id = m.muted_user where m.package_id = $1 order by m.muted_at`, [packageId])).rows.map((x) => [x.id, x.name] as const) : [];

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Suggestions received</h1>
      <p className="mt-1 text-sm text-muted">Changes suggested back by people who adapted this course. Accepting one brings it in as your change, credited to them; if you changed the same passage since, both versions are kept.</p>
      {message ? <p className="notice mt-4" role="status">{message}</p> : null}
      {unreachable ? <p className="notice mt-4" role="alert">This course can&apos;t be reached right now, so the suggestions can&apos;t be compared with it. Please try again in a moment.</p> : null}
      {rows.length === 0 ? <p className="mt-6">No suggestions are waiting. <Link className="underline" href={`/workspace/${packageId}/sharing`}>Course sharing</Link></p> : null}
      {!unreachable && rows.some((r) => !r.files.every((f) => current.has(f.path))) ? <p className="mt-4 text-sm text-muted">More suggestions are waiting: decide these first, and the next ones show.</p> : null}
      <ul className="mt-6 space-y-6">
        {(unreachable ? [] : rows.filter((r) => r.files.every((f) => current.has(f.path)))).map((r) => (
          <li key={r.id} className="panel p-4" data-testid="suggestion">
            <p className="font-medium">{r.author} <span className="font-normal text-muted">from “{r.from_title}” · <LocalTime at={r.created_at} />{r.muted ? " · muted" : ""}</span></p>
            {r.note ? <p className="mt-2 whitespace-pre-wrap text-sm">{r.note}</p> : null}
            {r.files.map((f) => {
              const now = current.get(f.path) ?? null;
              const changedSince = now !== null && textVersion(now) !== f.baseVersion;
              const base = changedSince ? baseText.get(`${f.path}\0${f.baseVersion}`) ?? null : null;
              const theirs = base !== null ? diffLines(base, f.text) : null;
              const d = diffLines(now ?? "", f.text);
              return (
                <section key={f.path} className="mt-3">
                  <h2 className="text-sm font-medium">{pageName(f.path)} {now === null ? <span className="font-normal text-muted">(not in this course now: accepting adds it)</span> : null}</h2>
                  {changedSince ? <p className="mt-1 text-sm text-muted">This course changed this page since they copied it. {theirs?.ok ? "Their changes first, then the page as accepting would leave it compared with yours now." : "Compared with your page now, so your own later changes show as removed; where you both changed the same passage, accepting keeps both versions."}</p> : null}
                  {theirs?.ok ? <Diff d={theirs} label="Their changes" /> : null}
                  {d.ok ? <Diff d={d} label={changedSince ? "Compared with your page now" : undefined} /> : (
                    // Too large to compare: the whole suggested page is shown, so nothing is accepted unseen (audit r1 M4).
                    <details className="mt-1 text-sm" open>
                      <summary className="cursor-pointer">Too different or too large to compare here: their whole page</summary>
                      <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded border border-edge-soft p-2 text-xs leading-5">{f.text}</pre>
                    </details>
                  )}
                </section>
              );
            })}
            {decides ? (
              <div className="mt-3 flex flex-wrap items-start gap-3">
                <form action={acceptSuggestionAction.bind(null, packageId, r.id)}><SubmitButton className="btn btn-primary btn-sm" pending="Accepting…">Accept</SubmitButton></form>
                <form action={declineSuggestionAction.bind(null, packageId, r.id)} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <input name="note" maxLength={2000} placeholder="A note for them (optional)" className="input min-w-0 flex-1 text-sm" />
                  <SubmitButton className="btn btn-ghost btn-sm" pending="Declining…">Decline</SubmitButton>
                </form>
                {isOwner && !r.muted ? <form action={muteAction.bind(null, packageId, r.author_id, true)}><SubmitButton className="underline text-sm" pending="Muting…">Mute {r.author}</SubmitButton></form> : null}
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

function Diff({ d, label }: { d: Extract<ReturnType<typeof diffLines>, { ok: true }>; label?: string }) {
  return (
    <>
      {label ? <p className="mt-2 text-xs uppercase tracking-wide text-muted">{label}</p> : null}
      <pre className="mt-1 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded border border-edge-soft p-2 text-xs leading-5">
        {d.lines.map((l, k) => l.op === "fold"
          ? <div key={k} className="text-muted">… {l.count} unchanged lines …</div>
          : <div key={k} className={l.op === "add" ? "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)] text-ink" : l.op === "remove" ? "bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] text-ink line-through" : ""}>{l.op === "add" ? "+ " : l.op === "remove" ? "− " : "  "}{l.text}</div>)}
      </pre>
    </>
  );
}
