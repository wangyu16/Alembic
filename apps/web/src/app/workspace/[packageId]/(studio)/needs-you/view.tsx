import Link from "next/link";
import { redirect } from "next/navigation";
import { labelOfKind } from "@alembic/notify";
import { genericChoices, isKnownNeedsYouKind, jobTaskTitle, mayDecideKind, needsYouKind, rendersGeneric } from "@alembic/package-contract";
import { retireOldOffers } from "@/lib/update-offer";
import { LocalTime } from "@/lib/local-time";
import { directDb } from "@/lib/db";
import { refreshUpstream } from "@/lib/upstream";
import { pageName } from "@/lib/page-name";
import { computerForViewer } from "@alembic/package-ops";
import { itemText } from "@/lib/item-text";
import { cardsOf } from "@/lib/needs-you-cards";
import { computerOwners } from "@/lib/history-v3";
import { chapterTitles } from "@/lib/chapter-titles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { answerItemAction, markBroughtInReadyAction, restoreChapterFromItemAction } from "./actions";
import { restoreVersionAction } from "../history/actions";
import { parseCourseOp } from "@alembic/package-ops";
import { DigestItem, ProposalItem } from "./assistant-items";
import { ConversationQuestionItem, UnsavedChangesItem } from "./conversation-items";
import { AnswerForm } from "./answer-form";
import { SubmitButton } from "../../../submit-button";
import { startAssistantAction, startTaskAction } from "../assistant/actions";
import { jobCreditFor } from "@/lib/job-credit";

/** Suggestions from other teachers sit with the owner's own decisions, not at the bottom (blind round A M3). */
const rankOf = (i: { kind: string; payload: { from?: string } | null }) => (i.kind === "suggestion" && i.payload?.from === "adopter" ? needsYouKind("approve").rank : needsYouKind(i.kind).rank);
const listOf = (names: string[]) => { const n = [...new Set(names)]; return n.length <= 3 ? n.join(", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`; };

/** Kinds this page answers itself; the rest open where they are decided. */
const HERE = new Set(["question", "to-confirm", "update", "suggestion", "both-changed", "edited-elsewhere"]);

interface Item { id: string; kind: string; chapter: string | null; target_path?: string | null; payload: { v?: number; choices?: unknown; title?: string; detail?: string; action?: { op?: string }; path?: string; keptCommit?: string | null; topVersion?: string | null; from?: string; paths?: string[]; task?: string; digest?: boolean; conversationId?: string; changesetId?: string; files?: number; days?: number; questions?: Array<{ id: string; text: string; choices?: string[]; recommended?: string; detail?: string; refs?: string[]; words?: "required" | "optional"; wordsSuggested?: string; group?: { v: 1; places: Array<{ id: string; text: string; detail?: string; ref?: string }>; more: number } }> } | null; answer?: unknown; created_at: string; addressed_to: string[] }

/** Needs you, as a page or inside the studio's side panel (`panel`): the same items and answers. */
export async function NeedsYouView({ packageId, panel = false, message }: { packageId: string; panel?: boolean; message?: string }) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/needs-you`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const decides = role === "owner" || role === "deputy";

  // Fresh on every look (blind re-check R3, LOW): earlier offers retired for everyone, and the original's news checked
  // here too (the course's frame stays loaded while the person moves around, so it doesn't run again).
  await retireOldOffers(packageId);
  if (decides) await refreshUpstream(packageId, user.id).catch((e) => console.error("upstream:", (e as Error).message));
  const { data } = await supabase
    .from("needs_you")
    .select("id, kind, chapter, payload, answer, created_at, addressed_to, target_path")
    .eq("package_id", packageId)
    .in("state", ["waiting", "shown"]);
  // An update already waiting or running: the offer points to it instead of starting another (round U, 2).
  const { data: activeJobs } = await supabase.from("agent_jobs").select("task, task_id, task_source").eq("package_id", packageId).in("status", ["starting", "running"]).limit(3);
  const updateUnderWay = ((activeJobs ?? []) as Array<{ task: string; task_id?: string | null; task_source?: string | null }>).some((j) => jobTaskTitle(j) !== null);
  // At most one offer of the course type's update shows, the newest (a guard, should one not be retired yet).
  const offers = ((data ?? []) as Item[]).filter((i) => i.kind === "update" && i.payload?.from === "course-type").sort((a, b) => b.created_at.localeCompare(a.created_at));
  const items = ((data ?? []) as Item[])
    .filter((i) => !(i.kind === "update" && i.payload?.from === "course-type") || i === offers[0])
    .filter((i) => i.addressed_to.length === 0 || i.addressed_to.includes(user.id))
    .sort((a, b) => rankOf(a) - rankOf(b) || a.created_at.localeCompare(b.created_at));
  // What an assistant job started from here may use (one line, the same as the assistant's; owner 2026-12-01). Read
  // only when an item offers one.
  const offersJob = items.some((i) => (i.kind === "review" && i.payload?.from === "handback-late") || (i.kind === "update" && i.payload?.from === "course-type"));
  const credit = offersJob ? await jobCreditFor(supabase, user.id) : null;
  // Question sets answered in full since the assistant last started (G9 critic 4): still listed, folded and not counted,
  // so "Send answers" visibly lands; they leave once the assistant has started again and taken them.
  const { data: lastJob } = await supabase.from("agent_jobs").select("started_at").eq("package_id", packageId).order("started_at", { ascending: false }).limit(1).maybeSingle();
  const { data: answeredRows } = await supabase
    .from("needs_you")
    .select("id, kind, chapter, payload, answer, created_at, addressed_to, target_path")
    .eq("package_id", packageId).eq("kind", "question").eq("origin", "agent").eq("state", "answered").eq("payload->>digest", "true")
    .gt("answered_at", (lastJob?.started_at as string | undefined) ?? "1970-01-01T00:00:00Z")
    .order("answered_at", { ascending: false }).limit(5);
  const answeredSets = ((answeredRows ?? []) as Item[]).filter((i) => i.addressed_to.includes(user.id));
  // Two-version items whose common base is unknown: "Use the other version" then replaces the whole page, and says so.
  const wholeOf = new Set<string>();
  // The version that was put in the page when the two changes met, so "see the difference" compares the two
  // versions that met, not the page now with its later edits (blind round 4 LOW).
  const topCommitOf = new Map<string, string>();
  const sqlc = directDb();
  for (const i of items) {
    if (i.kind !== "both-changed" || !i.payload?.keptCommit || !i.payload.path) continue;
    if (i.payload.topVersion && sqlc) {
      const t = (await sqlc.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [packageId, i.payload.path, i.payload.topVersion])).rows[0];
      if (t) topCommitOf.set(i.id, t.commit_sha);
    }
    const bv = (i.payload as { baseVersion?: string | null }).baseVersion;
    const known = bv && sqlc ? (await sqlc.query<{ n: number }>(`select count(*)::int as n from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [packageId, i.payload.path, bv])).rows[0]!.n > 0 : false;
    if (!known) wholeOf.add(i.id);
  }
  // Pages named by their chapter's title as written (blind round 4 S5), read only when an item lists pages.
  // Also for texts stored with file names (older items, blind round 4 T3): said as page names at display time.
  const FILE_NAME = /[\w-]+\.(?:md|png|jpe?g|gif|svg|webp|pdf)\b/i;
  const chapters = items.some((i) => i.payload?.paths?.length || i.kind === "both-changed" || FILE_NAME.test(`${i.payload?.title ?? ""} ${i.payload?.detail ?? ""}`)) ? await chapterTitles(packageId) : [];
  // Stored texts read plainly when shown (final spot-check 1, 6): "your computer" for its owner, old items included.
  const owners = items.some((i) => /computer/i.test(`${i.payload?.title ?? ""} ${i.payload?.detail ?? ""}`)) ? await computerOwners(packageId) : [];
  const shownAs = { chapters, owners, viewerId: user.id };
  // A kind this build doesn't know (added as data, e.g. by an add-on) reads by the database's name for it (extension-seams-v3 §1).
  const unknownKinds = [...new Set(items.map((i) => i.kind).filter((k) => !isKnownNeedsYouKind(k)))];
  const dbLabels = new Map<string, string>();
  if (unknownKinds.length) {
    const { data: kinds } = await supabase.from("needs_you_kinds").select("id, label").in("id", unknownKinds);
    for (const k of (kinds ?? []) as Array<{ id: string; label: string }>) dbLabels.set(k.id, k.label);
  }
  const groups = new Map<string, Item[]>();
  for (const i of [...items, ...answeredSets]) groups.set(i.chapter ?? "Course", [...(groups.get(i.chapter ?? "Course") ?? []), i]);

  /** One item's words and buttons (the same for a card and for an earlier one inside it). */
  const itemBody = (i: Item) => {
    // A two-version item is named from its page and the course's chapters as they are now (blind round 4 T3:
    // a title stored before its chapter was listed, or an older "Two changes to x.md met"); others say
    // any file name in them as the page's name.
    const stored = i.payload?.title;
    const title = stored === undefined ? undefined
      : i.kind === "both-changed" && i.payload?.path && /^Two (versions of|changes to)\b/.test(stored) ? `Two versions of “${pageName(i.payload.path, chapters)}”`
      : itemText(computerForViewer(stored, i.payload as { computer?: unknown; computerOwner?: unknown }, user.id), shownAs);
    // Who may answer it comes from the kind registry; a kind it doesn't know is the owner's or deputy's.
    const canAct = mayDecideKind(i.kind, role as string);
    // A kind this build doesn't know, or a newer payload than it reads: the generic card (title, detail, choices).
    const generic = rendersGeneric(i.kind, i.payload);
    const label = labelOfKind(i.kind, dbLabels.get(i.kind));
    return (
      <>
      {/* Updates read by their own titles (blind round 3 P4): the original's news, or the course's checks. */}
      {generic ? <p><span className="font-medium">{label}</span>{title ? `: ${title}` : ""}</p>
        : i.kind === "update" && title ? <p><span className="font-medium">{i.payload?.from === "course-type" ? "Course checks can be brought up to date" : title}</span></p>
        // A two-version item's title says it all ("Two versions of “…”"), never prefixed again (blind round 4 LOW).
        : i.kind === "both-changed" && title ? <p><span className="font-medium">{title}</span></p>
        // A question asked in a conversation while its panel was closed: content-free (assistant-sessions-v3 §5 Q8).
        : i.kind === "question" && i.payload?.from === "conversation" ? <p><span className="font-medium">The assistant has a question for you</span></p>
        : <p><span className="font-medium">{label}</span>{title ? `: ${title}` : ""}</p>}
      {!generic && i.kind === "update" && i.payload?.from === "course-type"
        ? <div className="mt-1 space-y-1 text-muted">
            {/* D5 in a teacher's words (blind read 2): what improves, optional, what it costs and why, and what if ignored. */}
            <p>The assistant has a newer version of the checks it runs on courses like this one. Updating lets it read your course again with them, so its checks and suggestions follow the newer version.</p>
            <p><span className="text-ink">It’s optional.</span> Your pages stay exactly as they are: anything the assistant would change comes to you here as a question first.</p>
            <p>It uses credits because the assistant does the work, reading through the course as one task. The amount by the button is set aside when it starts; what isn’t used comes back.</p>
            <p>If you choose Not now, nothing breaks: the assistant keeps helping as it does today, only its checks may miss what the newer version would catch. The offer comes back with the next version.</p>
          </div>
        : i.payload?.detail ? <p className="mt-1 text-muted">{itemText(computerForViewer(i.payload.detail, i.payload as { computer?: unknown; computerOwner?: unknown }, user.id), shownAs)}{i.kind === "both-changed" && (i.payload as { at?: string }).at ? <> · <LocalTime at={(i.payload as { at: string }).at} /></> : null}</p> : null}
      {i.kind === "suggestion" && i.payload?.from === "adopter" && i.payload.paths?.length ? (
        // The pages by their titles, never file paths (blind round A M3).
        <p className="mt-1 text-muted">For {listOf(i.payload.paths.map((p) => pageName(p, chapters)))}.</p>
      ) : null}
      {generic ? (
        // The generic card (extension-seams-v3 §1): the item's own choices (or OK), answered as {choice}; the server
        // checks the choice against the item again.
        !canAct ? <p className="mt-1 text-muted">Waiting for the course owner.</p> : (
          <AnswerForm action={answerItemAction} className="mt-2 flex flex-wrap items-center gap-2" testId="generic-item">
            <input type="hidden" name="packageId" value={packageId} />
            <input type="hidden" name="id" value={i.id} />
            {genericChoices(i.payload).map((c, k) => (
              <SubmitButton key={c} name="choice" value={c} className={k === 0 ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm"} pending="Sending…">{c}</SubmitButton>
            ))}
          </AnswerForm>
        )
      ) : i.kind === "unsaved-changes" && i.payload?.conversationId && i.payload.changesetId ? (
        // A conversation ended with changes nobody kept (§6 Q7): its starter keeps or discards them here.
        <UnsavedChangesItem packageId={packageId} conversationId={i.payload.conversationId} changesetId={i.payload.changesetId} files={Number(i.payload.files ?? 0)}
          until={Number.isFinite(Date.parse(i.created_at)) ? new Date(Date.parse(i.created_at) + Number(i.payload.days ?? 7) * 86_400_000).toISOString() : null} />
      ) : i.kind === "question" && i.payload?.from === "conversation" ? (
        <ConversationQuestionItem packageId={packageId} />
      ) : i.kind === "question" && i.payload?.digest && i.payload.questions ? (
        <DigestItem packageId={packageId} id={i.id} questions={i.payload.questions} answered={(i.answer as { answers?: Record<string, { answer?: string; exceptions?: Record<string, string> } | string> } | null)?.answers ?? {}} />
      ) : i.kind === "approve" && i.payload?.from === "assistant" && parseCourseOp(i.payload.action) ? (
        <ProposalItem packageId={packageId} id={i.id} op={parseCourseOp(i.payload.action)!} mayDecide={decides && (parseCourseOp(i.payload.action)!.op !== "setLicense" || role === "owner")} />
      ) : i.kind === "review" && i.payload?.from === "handback-late" && i.payload.paths?.length ? (
        // Pages that came back after the course was taken back (Door E): each by its title, with a link, and
        // the assistant's check in one click, its cost shown first.
        (() => {
          const ps = i.payload!.paths!;
          const names = ps.map((p) => `${pageName(p, chapters)} (${p})`);
          const task = `Check ${ps.length === 1 ? "this page, which" : "these pages, which"} came back from my computer after I took the course back, against the rest of the course: ${names.join("; ")}. Fix only clear mistakes; ask me about anything else.`;
          return (
            <div className="mt-2 text-sm">
              <ul className="flex flex-wrap gap-x-3 gap-y-1">
                {ps.slice(0, 20).map((p) => <li key={p}><Link prefetch={false} className="link-action" href={`/workspace/${packageId}/doc/${p.split("/").map(encodeURIComponent).join("/")}`}>{pageName(p, chapters)}</Link></li>)}
                {ps.length > 20 ? <li className="text-muted">and {ps.length - 20} more</li> : null}
              </ul>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <form action={startAssistantAction}>
                  <input type="hidden" name="packageId" value={packageId} />
                  <input type="hidden" name="task" value={task.slice(0, 3900)} />
                  <input type="hidden" name="scope" value="course" />
                  <SubmitButton className="btn btn-primary btn-sm" pending="Starting…">{ps.length === 1 ? "Let the assistant check it" : "Let the assistant check them"}</SubmitButton>
                </form>
                <span className="text-xs text-muted">{credit?.line}</span>
                <AnswerForm action={answerItemAction}>
                  <input type="hidden" name="packageId" value={packageId} />
                  <input type="hidden" name="id" value={i.id} />
                  <SubmitButton className="link-action" pending="Saving…">{ps.length === 1 ? "I checked it" : "I checked them"}</SubmitButton>
                </AnswerForm>
              </div>
            </div>
          );
        })()
      ) : !canAct ? (
        <p className="mt-1 text-muted">Waiting for the course owner.</p>
      ) : HERE.has(i.kind) ? (
        <AnswerForm action={answerItemAction} className="mt-2 flex flex-wrap items-center gap-2">
          <input type="hidden" name="packageId" value={packageId} />
          <input type="hidden" name="id" value={i.id} />
          {i.kind === "question" ? (
            <>
              <label className="sr-only" htmlFor={`a-${i.id}`}>Your answer</label>
              <input id={`a-${i.id}`} name="text" required className="input min-w-0 flex-1" placeholder="Your answer" />
              <SubmitButton className="btn btn-primary btn-sm" pending="Sending…">Answer</SubmitButton>
            </>
          ) : i.kind === "to-confirm" ? (
            <SubmitButton className="btn btn-primary btn-sm" pending="Confirming…">Confirm</SubmitButton>
          ) : i.kind === "both-changed" && i.payload?.action?.op === "restoreChapter" ? (
            <>
              {decides ? <SubmitButton name="restore" className="btn btn-primary btn-sm" pending="Restoring…" formAction={restoreChapterFromItemAction.bind(null, packageId, i.id)}>Restore the chapter</SubmitButton> : null}
              <SubmitButton name="leave" className="link-action" pending="Saving…">Leave it removed</SubmitButton>
            </>
          ) : i.kind === "both-changed" ? (
            <>
              {i.payload?.keptCommit && i.payload.path ? (
                <>
                  {/* Shows it is working right after the click (blind round 3 LOW). */}
                  <SubmitButton name="use-other" className="btn btn-primary btn-sm" pending="Using the other version…" formAction={restoreVersionAction.bind(null, packageId, i.payload.path, i.payload.keptCommit, i.payload.topVersion ?? null, i.id)}>{wholeOf.has(i.id) ? "Use the other version (the whole page)" : "Use the other version"}</SubmitButton>
                  {/* Seen before chosen (audit round 3 LOW): the other version against the page now. */}
                  <Link className="link-action text-sm" href={`/workspace/${packageId}/history/${i.payload.path.split("/").map(encodeURIComponent).join("/")}?${topCommitOf.has(i.id) ? `a=${topCommitOf.get(i.id)}&b=${i.payload.keptCommit}&met=${wholeOf.has(i.id) ? "whole" : "1"}` : `a=${i.payload.keptCommit}&b=current`}`}>see the two versions</Link>
                </>
              ) : null}
              {/* Its own busy words, never the other button's (cleanup K4, as T2). */}
              <span title="Both versions are kept."><SubmitButton name="keep" className="link-action" pending="Keeping it…">Keep it as it is</SubmitButton></span>
            </>
          ) : i.kind === "edited-elsewhere" ? (
            // Changed outside Alembic (cleanup K3): decided here, in one click; the page's History shows what changed.
            (() => {
              const page = (typeof (i.payload as { path?: unknown } | null)?.path === "string" ? (i.payload as { path: string }).path : null) ?? i.target_path ?? null;
              return page && page !== "alembic.json" ? (
                <>
                  <SubmitButton name="keep" className="btn btn-primary btn-sm" pending="Keeping it…">Keep it as it is</SubmitButton>
                  <Link className="link-action text-sm" href={`/workspace/${packageId}/history/${page.split("/").map(encodeURIComponent).join("/")}`}>See what changed</Link>
                </>
              ) : <SubmitButton name="ok" className="btn btn-ghost btn-sm" pending="Saving…">OK</SubmitButton>;
            })()
          ) : i.kind === "suggestion" && i.payload?.from === "bring-in" ? (
            <>
              <SubmitButton name="mark" className="btn btn-primary btn-sm" pending="Marking…" formAction={markBroughtInReadyAction.bind(null, packageId, i.id)}>Mark them completed</SubmitButton>
              <SubmitButton name="not-now" className="link-action" title="They stay drafts; you can mark pages completed one by one." pending="Saving…">Not now</SubmitButton>
            </>
          ) : i.kind === "suggestion" && i.payload?.from === "adopter" ? (
            // Suggest back (§8.6 #29): opened and decided on its own page; nothing reads it before.
            <Link className="btn btn-primary btn-sm" href={`/workspace/${packageId}/suggestions`}>Review</Link>
          ) : i.kind === "update" && i.payload?.from === "upstream" ? (
            // Update available (§8.6 #30): take, keep mine, or let the assistant combine (its cost shown there).
            <Link className="btn btn-primary btn-sm" href={`/workspace/${packageId}/sharing#updates`}>Review</Link>
          ) : i.kind === "update" && i.payload?.from === "course-type" && i.payload.task && updateUnderWay ? (
            <Link className="link-action" href={`/workspace/${packageId}/assistant`}>The update has been started: see the assistant</Link>
          ) : i.kind === "update" && i.payload?.from === "course-type" && i.payload.task ? (
            <>
              {/* The course type's update (D5): one button; the cost line shown before it starts, as for any job. */}
              <input type="hidden" name="task" value={i.payload.task} />
              <SubmitButton className="btn btn-primary btn-sm" pending="Getting ready…" name="start" formAction={startTaskAction}>Start the update</SubmitButton>
              <span className="text-xs text-muted">{credit?.line}</span>
              <SubmitButton name="not-now" className="link-action" title="It comes back with the next release." pending="Saving…">Not now</SubmitButton>
            </>
          ) : (
            <SubmitButton className="link-action" title="It won't come back unless it changes." pending="Dismissing…">Dismiss</SubmitButton>
          )}
        </AnswerForm>
      ) : (
        <p className="mt-1"><Link className="link-action" href={`/workspace/${packageId}`}>Open the course to decide</Link></p>
      )}
      </>
    );
  };

  return (
    <main className={panel ? "px-4 py-4" : "mx-auto max-w-2xl p-6"}>
      <p className="studio-hide text-sm"><Link href="/workspace">← Your courses</Link></p>
      {panel ? null : <h1 className="page-title mt-2">Needs you</h1>}
      <p className="studio-hide mt-1 text-sm"><Link className="link-action" href={`/workspace/${packageId}/people`}>People</Link></p>
      {message ? <p className="notice mt-4" role="status">{message.slice(0, 300)}</p> : null}
      {items.length === 0 ? <p className="mt-4">Nothing needs you right now.</p> : null}
      {[...groups].map(([chapter, list]) => (
        <section key={chapter} className={panel ? "mt-4 first-of-type:mt-0" : "mt-6"}>
          <h2 className="font-medium">{chapter}</h2>
          <ul className="mt-2 divide-y rounded border">
            {cardsOf(list).map(({ lead: i, earlier }) => (
                <li key={i.id} id={`item-${i.id}`} className="scroll-mt-20 p-3 text-sm target:bg-elevated">
                  {itemBody(i)}
                  {earlier.length ? (
                    // The same page's earlier two-version items, folded under the newest (blind read 2: one card per page).
                    <details className="mt-3" data-testid="earlier-items">
                      <summary className="cursor-pointer text-xs text-muted">{earlier.length} earlier {earlier.length === 1 ? "one" : "ones"} for this page</summary>
                      <ul className="mt-2 divide-y border-l border-edge pl-3">
                        {earlier.map((e) => <li key={e.id} id={`item-${e.id}`} className="scroll-mt-20 py-2 target:bg-elevated">{itemBody(e)}</li>)}
                      </ul>
                    </details>
                  ) : null}
                </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
