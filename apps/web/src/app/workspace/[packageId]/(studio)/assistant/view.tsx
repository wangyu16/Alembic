import { ReportText } from "@/components/report-text";
import { stopwatch } from "@/lib/slow-log";
import Link from "next/link";
import { redirect } from "next/navigation";
import { assistantReleaseFor, can, jobTaskTitle, siteTypeKeyOf, SITE_TYPES, taskScopeOf, tasksFor, type Role, type SiteType } from "@alembic/package-contract";
import { chapterOfPage } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { assistantConversationsEnabled, directDb, v3Enabled } from "@/lib/db";
import { LocalTime } from "@/lib/local-time";
import { settingsHref } from "@/lib/course-sections";
import { SubmitButton } from "../../../submit-button";
import { RefreshWhile } from "../publish/refresh-while";
import { stopAssistantAction } from "./actions";
import { AskForm } from "./ask-form";
import { TaskShortcuts } from "./task-shortcuts";
import { pageName } from "@/lib/page-name";
import { openHandout } from "@/lib/handout";
import { Since } from "../handout-banner";
import { afterReportLine, jobChanges, type ChangeRow } from "@/lib/assistant-changes";
import { jobCreditsText, liveProgress, progressLines } from "@/lib/assistant-progress";
import { meteredCredits } from "@/lib/job-meter";
import { chapterTitles } from "@/lib/chapter-titles";
import { jobCreditFor } from "@/lib/job-credit";
import { panelSnapshot } from "@/lib/assistant-panel";
import { ConversationPanel } from "./conversation/conversation-panel";

type Job = { kind?: string; invoker_id?: string | null; id: string; task: string; task_id?: string | null; task_source?: string | null; status: string; summary: string | null; spent_credits: number; budget_credits: number; started_at: string; ended_at: string | null; settled_at: string | null; max_minutes?: number | null };
const STATUS: Record<string, string> = {
  starting: "Getting ready…", running: "Working…", done: "Finished", failed: "Didn't finish", cancelled: "Stopped", paused: "Paused",
};

/**
 * The course assistant (C4 step 4): ask, see the cost first, watch it work, see what it did. As a page, or inside the
 * studio's side panel (`panel`), where it also knows the page it was called from (`from`) for its scope.
 */
export async function AssistantView({ packageId, message, panel = false, from = null, open = null }: { packageId: string; message?: string | undefined; panel?: boolean; from?: string | null; open?: string | null }) {
  const sw = stopwatch("assistant panel");
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/assistant`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  sw.mark("role");
  if (!role) redirect("/workspace");
  const mayAsk = can(role as Role, "agent.talk");
  // Conversations with the assistant (assistant-sessions-v3 phase 3), where the deployment switches them on.
  const convOn = assistantConversationsEnabled();
  // The panel's snapshot is read alongside the rest (§22.5: reopening the panel was 6–12 s), used when a conversation shows.
  const snapDb = convOn && mayAsk ? directDb() : null;
  const early = snapDb ? panelSnapshot(snapDb, { packageId, userId: user!.id }).catch(() => null) : null;
  const [{ data: course }, { data: jobRows }, { data: account }] = await Promise.all([
    supabase.from("packages").select("title, type:manifest->>type").eq("id", packageId).maybeSingle(),
    supabase.from("agent_jobs").select(`id, task, task_id, task_source, status, summary, spent_credits, budget_credits, started_at, ended_at, settled_at, max_minutes${convOn ? ", kind, invoker_id" : ""}`).eq("package_id", packageId).order("started_at", { ascending: false }).limit(convOn ? 20 : 10),
    supabase.from("ledger_accounts").select("id, debt").eq("kind", "user").eq("user_id", user.id).maybeSingle(),
  ]);
  sw.mark("jobs");
  // Requests and ready-made tasks (jobs) as before; a conversation's job is shown as a conversation, never as a request
  // (its Stop is the conversation's own, its content its starter's alone, §7.1).
  const allJobs = (jobRows ?? []) as unknown as Job[];
  const jobs = allJobs.filter((j) => j.kind !== "conversation").slice(0, 10);
  const ownConvJobs = allJobs.filter((j) => j.kind === "conversation" && !["starting", "running"].includes(j.status));
  // Someone else's conversation: its job row is its starter's alone (0114, §7.1), so that there was one (and when) is
  // read on the server, nothing more (no credits, no state of it beyond ended).
  const othersConv: Job[] = convOn ? await (async () => {
    const sql = directDb();
    if (!sql) return [];
    const { rows } = await sql.query<{ id: string; started_at: string }>(
      `select id, started_at::text as started_at from public.agent_jobs where package_id = $1 and kind = 'conversation' and invoker_id is distinct from $2::uuid
          and status not in ('starting', 'running') order by started_at desc limit 10`, [packageId, user.id]).catch(() => ({ rows: [] as Array<{ id: string; started_at: string }> }));
    return rows.map((r) => ({ id: r.id, kind: "conversation", invoker_id: null, task: "", status: "done", summary: null, spent_credits: 0, budget_credits: 0, started_at: r.started_at, ended_at: null, settled_at: null }));
  })() : [];
  const convJobs = [...ownConvJobs, ...othersConv.filter((o) => !ownConvJobs.some((j) => j.id === o.id))];
  // The course on its owner's computer (design §7.5 b): nothing can be asked; a request would be refused, never queued.
  const out = await openHandout(packageId).catch(() => null);
  sw.mark("handout");
  const live = jobs.find((j) => j.status === "starting" || j.status === "running" || (j.status === "cancelled" && !j.ended_at));
  // A request that finished in the last 15 minutes shows first, with its report (the panel would otherwise reset to
  // an empty form and leave the answer below, out of sight).
  const recent = !live ? jobs.find((j) => j.ended_at && Date.now() - new Date(j.ended_at).getTime() < 15 * 60_000 && j.status !== "starting") ?? null : null;
  const { data: events } = live
    ? await supabase.from("agent_session_events").select("seq, kind, payload, at").eq("job_id", live.id).order("seq", { ascending: false }).limit(12)
    : { data: [] as Array<{ seq: number; kind: string; payload: { text?: string }; at: string }> };
  // The job's own progress lines (`alembic progress`, owner 2026-12-01): the whole growing list, for the job in view
  // (running, or just finished). Read as any of its events are (members of the course; a conversation's: its starter).
  const shownJob = live ?? recent;
  const { data: lineRows } = shownJob
    ? await supabase.from("agent_session_events").select("seq, kind, payload").eq("job_id", shownJob.id).eq("kind", "progress").eq("payload->>line", "true").order("seq", { ascending: true }).limit(500)
    : { data: [] as Array<{ seq: number; kind: string; payload: unknown }> };
  const lines = progressLines(lineRows ?? []);
  // What each job has used, from the meter (owner 2026-12-01: the shown figure is the metered one, however it ended).
  const metered = await meteredCredits(packageId, [...jobs, ...ownConvJobs].map((j) => j.id)).catch(() => new Map<string, number>());
  sw.mark("metered");
  const creditsOf = (j: Job) => jobCreditsText(j, metered.get(j.id));
  let balance = 0;
  if (account) {
    const { data: lots } = await supabase.from("credit_lots").select("remaining, expires_at").eq("account_id", account.id).gt("remaining", 0);
    const now = Date.now();
    balance = (lots ?? []).filter((l) => !l.expires_at || new Date(l.expires_at).getTime() > now).reduce((n, l) => n + Number(l.remaining), 0) - Number(account.debt ?? 0);
  }
  // The most a job may use now (one ceiling, or the free credit when lower), said the same way everywhere.
  const credit = await jobCreditFor(supabase, user.id, balance);
  sw.mark("credit");
  const { data: changeRows } = jobs.length
    ? await supabase.from("agent_changesets").select("job_id, status, queue_row_id").in("job_id", jobs.map((j) => j.id))
    : { data: [] as ChangeRow[] };
  const changes = (changeRows ?? []) as ChangeRow[];
  // A change handed to the course's queue is read through its queue row: the registry copies the outcome only while
  // the assistant asks, so one that landed after the job ended stayed "queued" there (G9 re-check).
  const queueIds = [...new Set(changes.filter((c) => c.status === "queued" && c.queue_row_id).map((c) => c.queue_row_id!))];
  const { data: queueRows } = queueIds.length
    ? await supabase.from("write_queue").select("id, status").in("id", queueIds)
    : { data: [] as Array<{ id: string; status: string }> };
  const queue = new Map((queueRows ?? []).map((q) => [q.id as string, q.status as string]));
  const changesOf = (job: string) => jobChanges(job, changes, queue);
  const landed = (job: string) => changesOf(job).landed;
  // How long it has worked and its latest reported step, refreshed with the page (G9 critic 4).
  const progress = live && live.status !== "cancelled" ? liveProgress({ startedAt: live.started_at, now: new Date(), events: events ?? [], landed: landed(live.id) }) : null;
  // Changes still waiting to go in (someone typing in their pages, or on their way into the course): the report was
  // written when it ended, so what has landed since is said from the changes as they are now (G9 blind run).
  // The page refreshes itself while a job of the last hour still has one on its way (one refresh after it lands).
  const anyWaiting = jobs.some((j) => j !== live && j.ended_at && Date.now() - new Date(j.ended_at).getTime() < 60 * 60_000 && changesOf(j.id).waiting > 0);

  // The offered task (the update) only while the course isn't up to date with the pinned release (round U, 3).
  // The studio raises the offer (or marks it obsolete) from the course's own settings each time the course opens: an
  // offer for the pinned release that isn't obsolete (waiting, or answered with Not now) means the course isn't current.
  // The course's own type (its projected settings; none recorded: the default type): its tasks and its release. A type
  // this Alembic doesn't carry offers none (extension-seams-v3 §6).
  const typeKey = siteTypeKeyOf(course as { type?: unknown } | null);
  const def = SITE_TYPES.get(typeKey)?.definition ?? null;
  const release = def ? assistantReleaseFor(typeKey, process.env["ALEMBIC_ASSISTANT_PINS"]) : null;
  const { data: offerRows } = release
    ? await supabase.from("needs_you").select("state").eq("package_id", packageId).eq("kind", "update").eq("dedupe_key", `update:${release.version}`).neq("state", "obsolete").limit(1)
    : { data: [] as Array<{ state: string }> };
  const stale = (offerRows ?? []).length > 0;
  const shortcuts = def ? tasksFor(role as Role, def).filter((t) => !t.offer || stale) : [];
  // The course's chapters, for a task that may run on one; from a chapter's page, that chapter is picked already.
  const chapters = shortcuts.some((t) => t.scopes?.includes("chapter")) ? await chapterTitles(packageId) : [];
  sw.mark("chapters");
  const here = chapterOfPage(from, chapters, course as { type?: unknown } | null);
  // A job waits its turn when the assistant is busy with another course's work (round U, 5).
  // Waiting = the assistant is busy with another course's job right now (one runs at a time).
  let waiting = false;
  if (live?.status === "starting") {
    const sql = directDb();
    if (sql) waiting = Number((await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where status = 'running' and package_id <> $1`, [packageId])).rows[0]?.n ?? 0) > 0;
  }

  // The request that finished in the last 15 minutes, with its report.
  const recentSection = (
    <>
      {recent ? (
        <section className="panel mt-4 border-accent/40 p-4" data-testid="assistant-finished" aria-live="polite">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className={`font-medium ${recent.status === "done" ? "text-ok" : "text-muted"}`}>{STATUS[recent.status] ?? recent.status}</h2>
            <span className="text-xs text-muted" data-testid="assistant-job-credits"><LocalTime at={recent.ended_at!} /> · {creditsOf(recent)}{landed(recent.id) ? ` · ${landed(recent.id)} change${landed(recent.id) === 1 ? "" : "s"} saved` : ""}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-sm text-muted">{shownTask(recent, def)}</p>
          {recent.summary ? <ReportText className="mt-2 text-sm" text={recent.summary} /> : null}
          {lines.length ? <ProgressList lines={lines} open={false} /> : null}
          <AfterReport line={afterReportLine(changesOf(recent.id), recent.summary)} />
        </section>
      ) : null}
    </>
  );
  // Earlier requests and ready-made tasks, and conversations (a conversation's job: its starter sees it as theirs, with
  // its credits; anyone else only that there was one, §7.1).
  // With the conversation panel, conversations are listed once, by the panel ("Your earlier conversations (only you see
  // them)"); this list keeps the requests made in the background (blind check 2026-12-08, §22: a second list repeated
  // every conversation).
  const earlierOf = (withConversations: boolean) => {
  const earlierJobs = [...jobs.filter((j) => j !== live && j !== recent), ...(withConversations ? convJobs : [])].sort((x, y) => y.started_at.localeCompare(x.started_at));
  return earlierJobs.length ? (
    <section className="mt-8" data-testid="assistant-history">
      <h2 className="font-medium">{withConversations ? "Earlier" : "Earlier requests in the background"}</h2>
      <ul className="panel mt-3 divide-y divide-edge-soft">
        {earlierJobs.map((j) => j.kind === "conversation" ? (
          <li key={j.id} className="p-4 text-sm" data-testid="assistant-history-conversation">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-muted">{j.invoker_id === user!.id ? "Your conversation with the assistant" : "A conversation with the assistant"}</span>
              <span className="text-xs text-muted"><LocalTime at={j.started_at} />{j.invoker_id === user!.id ? ` · ${creditsOf(j)}` : ""}</span>
            </div>
            <p className="mt-1 text-xs text-muted">{j.invoker_id === user!.id ? "Read it again or continue it under Your earlier conversations." : "Only the person who had it sees what was said; what they kept is in History."}</p>
          </li>
        ) : (
          <li key={j.id} className="p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className={j.status === "done" ? "text-ok" : "text-muted"}>{STATUS[j.status] ?? j.status}</span>
              <span className="text-xs text-muted"><LocalTime at={j.started_at} /> · {creditsOf(j)}{landed(j.id) ? ` · ${landed(j.id)} change${landed(j.id) === 1 ? "" : "s"} saved` : ""}</span>
            </div>
            <p className="mt-1 line-clamp-2 text-muted">{shownTask(j, def)}</p>
            {j.summary ? <ReportText className="mt-2" text={j.summary} /> : null}
            <AfterReport line={afterReportLine(changesOf(j.id), j.summary)} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted">See exactly what changed in <Link href={`/workspace/${packageId}/history`}>History</Link>.</p>
    </section>
  ) : null;
  };
  const earlier = earlierOf(true);

  // A conversation (phase 3): an editor, no request on its way (one live job per course), the course not handed out.
  const sqlc = convOn && mayAsk && !live && !out ? directDb() : null;
  if (sqlc) {
    const snapshot = (await early) ?? await panelSnapshot(sqlc, { packageId, userId: user!.id });
    const openId = open && /^ac-[a-z0-9]{12}$/.test(open) ? open : null;
    sw.done();
    return (
      <main className={panel ? "flex h-full min-h-0 flex-col" : "mx-auto flex h-[calc(100dvh-7.5rem)] min-h-[28rem] max-w-3xl flex-col px-4 pt-4 sm:px-6"} data-testid="assistant-conversations">
        <p className="studio-hide text-sm text-muted"><Link prefetch={false} href={`/workspace/${packageId}/course`}>← {(course?.title as string | undefined) ?? "Course"}</Link></p>
        {panel ? null : <h1 className="page-title mb-2 mt-2">Assistant</h1>}
        {message ? <p className={`notice text-sm ${panel ? "mx-4 mt-3" : "mb-2"}`} role="status">{message}</p> : null}
        <div className={`min-h-0 flex-1 ${panel ? "" : "panel overflow-hidden"}`}>
          <ConversationPanel
            packageId={packageId} from={from} fromLabel={from ? pageName(from) : null} initial={snapshot} openId={openId}
            noCredit={credit.limit === null ? credit.line : null}
            extras={(
              <>
                <RefreshWhile active={anyWaiting} everyMs={4000} />
                {recentSection}
                <TaskShortcuts packageId={packageId} from={from} panel={panel} tasks={shortcuts} credit={credit} chapters={chapters} here={here} unit={(def?.names.unit ?? "chapter").toLowerCase()} />
                {/* Long work in the background (§11: "check every unit tonight"): a request, as before; its changes land directly. */}
                <details className="mt-4" data-testid="assistant-background">
                  <summary className="cursor-pointer text-sm text-muted">A long task in the background instead</summary>
                  <p className="mt-2 text-xs text-muted">It works on its own and saves as it goes (no Keep): you see what it did here and in each page’s History.</p>
                  <div className="mt-2"><AskForm packageId={packageId} from={from} panel={panel} fromLabel={from ? pageName(from) : null} credit={credit} /></div>
                </details>
                {earlierOf(false)}
              </>
            )}
          />
        </div>
      </main>
    );
  }

  sw.done();
  return (
    <main className={panel ? "px-4 py-4" : "mx-auto max-w-3xl px-4 py-6 sm:px-6"}>
      <p className="studio-hide text-sm text-muted"><Link prefetch={false} href={`/workspace/${packageId}/course`}>← {(course?.title as string | undefined) ?? "Course"}</Link></p>
      {panel ? null : <h1 className="page-title mt-2">Assistant</h1>}
      <p className={`text-sm text-muted ${panel ? "" : "mt-1"}`}>Ask for work on this course. Everything it changes is saved like anyone’s edit: you see it in each page's History (the Page menu), and nothing is published until someone publishes.</p>
      <RefreshWhile active={Boolean(live) || anyWaiting} everyMs={4000} />
      {message ? <p className="notice mt-4" role="status">{message}</p> : null}

      {recentSection}
      {live ? (
        <section className="panel mt-6 p-4" data-testid="assistant-live" aria-live="polite">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-medium">{waiting ? "Waiting its turn…" : STATUS[live.status] ?? live.status}{progress && live.status === "running" ? <span className="font-normal text-muted" data-testid="assistant-elapsed"> · {progress.working}</span> : null}</h2>
            <span className="text-xs text-muted">{live.status === "running" && creditsOf(live) ? <span data-testid="assistant-job-credits">{creditsOf(live)} · </span> : null}up to {Number(live.budget_credits).toFixed(0)} credits set aside{live.max_minutes ? ` · at most ${live.max_minutes} min` : ""} · started <LocalTime at={live.started_at} /></span>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-sm">{shownTask(live, def)}</p>
          {waiting ? <p className="mt-1 text-sm text-muted">The assistant is finishing other work first; this starts as soon as it is free. Nothing is spent while it waits.</p> : null}
          {/* How long it has worked and its latest reported step, refreshed with the page (G9 critic 4). */}
          {progress ? (
              <div className="mt-3 text-sm" data-testid="assistant-progress">
                {progress.latest ? <p className="text-muted">{progress.latest}</p> : null}
                {(events ?? []).length > 1 ? (
                  <details className="mt-1 text-muted">
                    <summary className="cursor-pointer text-xs">The latest steps ({(events ?? []).length})</summary>
                    <ol className="mt-1 space-y-1">
                      {[...(events ?? [])].reverse().map((e) => <li key={e.seq}>{String((e.payload as { text?: unknown })?.text ?? "").slice(0, 300) || e.kind}</li>)}
                    </ol>
                  </details>
                ) : null}
              </div>
          ) : null}
          {lines.length ? <ProgressList lines={lines} open /> : null}
          {mayAsk && live.status !== "cancelled" ? (
            <form action={stopAssistantAction} className="mt-4">
              {panel ? <input type="hidden" name="panel" value="1" /> : null}
              <input type="hidden" name="packageId" value={packageId} />
              <SubmitButton className="btn btn-ghost btn-sm" pending="Stopping…">Stop</SubmitButton>
            </form>
          ) : null}
        </section>
      ) : mayAsk && out ? (
        <section className="notice mt-6 text-sm" data-testid="assistant-handed-out">
          <p className="font-medium">The course is on {out.by === user!.id ? "your" : out.name ? `${out.name}’s` : "its owner’s"} computer since <Since at={out.at} />.</p>
          <p className="mt-1">The assistant waits until it comes back: nothing can be asked now, so nothing is started or charged. Editing works as usual.</p>
          <p className="mt-2"><Link prefetch={false} className="underline" href={settingsHref(packageId, "computer")}>See the course</Link></p>
        </section>
      ) : mayAsk ? (
        <div className="mt-6">
          <AskForm packageId={packageId} from={from} panel={panel} fromLabel={from ? pageName(from) : null} credit={credit} />
          <TaskShortcuts packageId={packageId} from={from} panel={panel} tasks={shortcuts} credit={credit} chapters={chapters} here={here} unit={(def?.names.unit ?? "chapter").toLowerCase()} />
        </div>
      ) : (
        <p className="notice mt-6">Only the course’s editors can ask the assistant.</p>
      )}

      {earlier}
    </main>
  );
}

/** The job's own progress lines, oldest first, as a growing list (owner 2026-12-01). */
function ProgressList({ lines, open }: { lines: Array<{ seq: number; text: string }>; open: boolean }) {
  return (
    <details className="mt-3 text-sm" open={open} data-testid="assistant-progress-lines">
      <summary className="cursor-pointer text-xs text-muted">Progress ({lines.length})</summary>
      <ol className="mt-1 max-h-64 space-y-0.5 overflow-auto">
        {lines.map((l) => <li key={l.seq}>{l.text}</li>)}
      </ol>
    </details>
  );
}

/** Alembic's own line under a report: where its changes are now (the report above is the assistant's words). */
function AfterReport({ line }: { line: ReturnType<typeof afterReportLine> }) {
  if (!line) return null;
  return <p className={`mt-2 text-sm ${line.tone === "ok" ? "text-ok" : line.tone === "warn" ? "text-warn" : "text-muted"}`} role="status" data-testid="assistant-after-report">{line.text}</p>;
}

/** A request as the person wrote it, with its scope line in words (the page's file stays for the assistant only). */
// A ready-made task shows its title (its instruction is the course type's, not the person's words: round U, 1).
/** A ready-made task by its recorded identity (extension-seams-v3 §2; older jobs by their request), else the request. */
// A ready-made task started on one chapter or on the whole course says where (its request's scope line).
const shownTask = (j: Pick<Job, "task" | "task_id" | "task_source">, def: SiteType | null) => {
  const title = def ? jobTaskTitle(j, def) : jobTaskTitle({ task: j.task });
  if (!title) return j.task.replace(/^(Scope: [^\n]*?) \([^)\n]*\.md\)/, "$1");
  const scope = taskScopeOf(j.task);
  const where = scope?.kind === "chapter" ? ` on ${(def?.names.unit ?? "chapter").toLowerCase()} “${scope.title}”`
    : scope?.kind === "files" ? (scope.path.endsWith("/") ? ` on the folder “${scope.path.slice(0, -1).split("/").pop()}”` : ` on “${scope.path.split("/").pop()}”`)
    : scope ? " on the whole course" : "";
  return `${title}${where} (a ready-made task)`;
};
