import { redirect } from "next/navigation";
import { canWritePath, fileKind, normalizePath, unitPartForPath, type Role } from "@alembic/package-contract";
import { CompareLines } from "../../compare-lines";
import { namePaths, pageName, type ChapterTitles } from "@alembic/package-ops";
import { chapterTitles } from "@/lib/chapter-titles";
import { keptAsideNote, undoMetLabel } from "@/lib/kept-aside-note";
import { yourComputer } from "@/lib/computer-owner";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb, v3Enabled } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { computerOwners, documentHistory } from "@/lib/history-v3";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { filesPlaceHref } from "@/lib/course-sections";
import { LocalTime } from "@/lib/local-time";
import { readRestored } from "@/lib/restored-line";
import { restoreVersionAction, undoAssistantChangeAction } from "../actions";
import { keptChangesBySha, type KeptChange } from "@/lib/assistant-panel";
import { SubmitButton } from "../../../../submit-button";
import { CompareButton, RefreshWhilePending, RestoreButton } from "../restore-ui";

export const dynamic = "force-dynamic";

/** A document's History (history-v3 §1–§3): every version, 50 at a time, newest first; compare any two, restore one as the newest. */
async function HistoryInner({ params, searchParams }: { params: Promise<{ packageId: string; path: string[] }>; searchParams: Promise<{ a?: string; b?: string; v?: string; m?: string; met?: string; w?: string; page?: string }> }) {
  const { packageId, path: parts } = await params;
  const { a, b, v, m, met, w, page: pageParam } = await searchParams;
  const page = Math.min(Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1), 200);
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  let path: string;
  try { path = normalizePath(parts.map(decodeURIComponent).join("/")); } catch { redirect(`/workspace/${packageId}/course`); }
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/history/${path}`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  // A restore on its way (its queue row, from the Restore just pressed): History says so and updates itself until it
  // lands, then says how it went (2026-11-12: the list looked unchanged for about a minute).
  const waiting = w && /^[0-9a-f-]{36}$/i.test(w)
    // (Its outcome is not readable by members, migration 0060: read here, for this person's own row of this course
    // only, never a co-author's: audit 1 LOW-3.)
    ? ((await directDb()?.query<{ status: string; result: { commits?: string[]; files?: Array<{ path: string; outcome: string }> } | null }>(
      `select status, result from public.write_queue where id = $1::uuid and package_id = $2 and actor_id = $3 and kind in ('restore', 'sync')`, [w, packageId, user!.id]).catch(() => null))?.rows[0] ?? null)
    : null;
  const h = await documentHistory(packageId, path, page);
  // Written, but GitHub's list of the page's versions may not show its commit for a moment yet: wait for that too.
  const madeCommit = waiting?.result?.commits?.slice(-1)[0];
  const pending = !!waiting && (["queued", "processing", "retry"].includes(waiting.status)
    || (waiting.status === "done" && !!madeCommit && !!h && !h.entries.some((e) => e.sha === madeCommit)));
  const outcome = waiting?.result?.files?.find((f) => f.path === path)?.outcome;
  const said = !waiting ? m
    : pending ? "Restoring… The list below updates by itself when it is done."
    : waiting.status === "done" ? (outcome === "both-changed" ? "The page changed meanwhile, so both versions are kept: the one in the page stays on top, and the other is in Needs you." : "Done: the version is back as the newest one.")
    : "That couldn't be done; nothing changed. Please try again.";
  if (!h) return <main className="p-6">This course can’t be reached right now.</main>;
  const isText = fileKind(path) === "text";
  const mayRestore = canWritePath(role as Role, path);
  const c = await courseRepo(packageId);
  const current = isText && c ? await c.repo.readFile(h.head, path) : null;
  // The version the person sees: a text's sha256, or a figure's blob id (audit r1 M-1).
  const seen = isText ? (current === null ? null : textVersion(current))
    : c ? ((await c.client.listTreeEntries({ owner: c.owner, repo: c.name }, h.head)).entries.find((e) => e.path === path)?.sha ?? null) : null;
  const valid = (x?: string) => (x && /^[0-9a-f]{40}$/.test(x) && h.entries.some((e) => e.sha === x) ? x : null);
  const ca = valid(a);
  const cb = b === "current" ? "current" : valid(b);
  // One version on its own ("View this version", G9 critic 4): its text as it was, read-only.
  const cv = isText && c ? valid(v) : null;
  const viewed = cv ? { entry: h.entries.find((e) => e.sha === cv)!, text: (await c!.repo.readFile(cv, path)) ?? "" } : null;
  let texts: { a: string; b: string } | null = null;
  if (isText && c && ca && cb) {
    const [ta, tb] = await Promise.all([c.repo.readFile(ca, path), cb === "current" ? Promise.resolve(current) : c.repo.readFile(cb, path)]);
    texts = { a: ta ?? "", b: tb ?? "" };
  }
  // The two sides in words (blind round 4 S4); from "Use the other version": the two versions that met (LOW).
  const twoMet = (met === "1" || met === "whole") && cb !== "current";
  const labels = twoMet
    ? { a: "the version in the page when the two changes met", b: "the other version" }
    : { a: "the version marked “from”", b: cb === "current" ? (kindOfPath(path) ? "the current text" : "the current version") : "the version marked “to”" };
  // File names in stored History lines are said as page names, with the chapters' titles (blind round 4 T3).
  // Also for the heading: the page's own name, "Introduction · Study guide" (final spot-check 3).
  const chapters = await chapterTitles(packageId);
  // Whose computer a hand-back's line means, so its owner reads "your computer" (final spot-check 1).
  const owners = h.entries.some((e) => /computer/i.test(e.summary)) ? await computerOwners(packageId) : [];
  // A kept-aside note points to Needs you only while the two versions there are still waiting for a choice.
  const { data: waitingTwo } = h.entries.some((e) => e.keptAside)
    ? await supabase.from("needs_you").select("id").eq("package_id", packageId).eq("kind", "both-changed").in("state", ["waiting", "shown"]).eq("payload->>path", path).limit(1)
    : { data: [] };
  const stillWaiting = (waitingTwo ?? []).length > 0;
  // Versions one Keep of a conversation made: "Undo this assistant change" beside them (assistant-sessions-v3 §6), or,
  // once undone or while the undo is on its way, a quiet word instead (§19.3 #8: never offered twice).
  const sqlh = directDb();
  const undoable = mayRestore && sqlh && h.entries.some((e) => e.who.kind === "assistant")
    ? await keptChangesBySha(sqlh, packageId, h.entries.filter((e) => e.who.kind === "assistant").map((e) => e.sha)).catch(() => new Map<string, KeptChange>())
    : new Map<string, KeptChange>();
  const pageHref = (n: number) => `?${n > 1 ? `page=${n}` : ""}`;
  const first = (page - 1) * 50 + 1;
  // A page opens in its editor; any other file (a drive's: Private → Files, Pictures & media, This semester) is only
  // ever kept in its place's list, so "back" goes there, and it is never called "the document" (file-drive-v3).
  const isPage = !!kindOfPath(path);
  const docHref = isPage ? `/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}` : filesPlaceHref(packageId, path);
  const backWords = isPage ? "← Back to the document" : "← Back to the files";
  const currentWords = isPage ? "the current text" : "the current version";
  const who = (w: (typeof h.entries)[number]["who"]) =>
    w.kind === "member" ? w.name : w.kind === "assistant" ? `the assistant, for ${w.forName}` : w.kind === "github" ? `edited on GitHub${w.login ? ` (${w.login})` : ""}` : "Alembic";

  return (
    <main className="mx-auto max-w-4xl p-6">
      {/* The bar's trail links the page from a tablet up (G9 blind run: the same link twice); a phone shows only "History" there. */}
      <p className={`text-sm ${isPage ? "sm:hidden" : ""}`}><a className="underline" href={docHref} data-testid="history-back">{backWords}</a></p>
      <h1 className="page-title mt-2">History</h1>
      <p className="mt-1 text-sm text-muted">{unitPartForPath(path) ? pageName(path, chapters) : pageTitle(current, path)}: {page > 1
        ? `versions ${first} to ${first + h.entries.length - 1}, newest first`
        : h.more ? `the newest ${h.entries.length} versions; older ones are on the next pages`
        : h.entries.length === 1 ? "its only version" : `all ${h.entries.length} versions, newest first`}. Restoring brings a version back as the newest one; nothing is lost.</p>
      {said ? <p className="mt-3 notice" role="status" data-testid="history-message">{said}</p> : null}
      {pending ? <RefreshWhilePending /> : null}
      {viewed ? (
        <section className="panel mt-4 p-4" data-testid="version-view">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-medium">This version, <LocalTime at={viewed.entry.date} /></h2>
            <span className="flex gap-3 text-sm">
              <a className="link-action" href={`?${new URLSearchParams({ ...(page > 1 ? { page: String(page) } : {}), a: viewed.entry.sha, b: "current" })}`}>Compare with {currentWords}</a>
              <a className="link-action" href={pageHref(page)}>Close</a>
            </span>
          </div>
          <pre className="mt-3 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded border border-edge bg-elevated p-3 font-mono text-xs text-ink">{viewed.text}</pre>
        </section>
      ) : null}
      {texts ? (
        <section className="panel mt-4 p-4" data-testid="diff">
          <h2 className="font-medium">{twoMet ? "The two versions that met" : "Compared"}</h2>
          {/* What the button does, said the same way as the button (blind round 4 T3 LOW: older whole-page items). */}
          {twoMet ? <p className="mt-1 text-sm text-muted">{met === "whole"
            ? "“Use the other version (the whole page)” replaces the whole page with the other version; the page now stays in History."
            : "“Use the other version” brings the other version in only where the two changes met; everything else in the page now stays."}</p> : null}
          <CompareLines before={texts.a} after={texts.b} beforeLabel={labels.a} afterLabel={labels.b} tall />
        </section>
      ) : null}
      {/* Compare is a plain GET form of its own with only "from", "to" (and the page): the Restore buttons are in forms
          of their own, so their hidden fields never reach the address (G9 critic 4: "?$ACTION_0:1=…"). The radios join
          it by its id. */}
      <form id="history-compare" method="get">
        {page > 1 ? <input type="hidden" name="page" value={page} /> : null}
      </form>
      <div className="mt-4">
        {/* Comparing two versions is a larger-screen task; on a phone the list keeps When, Who, What and Restore. */}
        <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="history">
          <thead><tr className="text-left"><th className="py-1">When</th><th>Who</th><th>What</th>{isText ? <th className="hidden sm:table-cell">Compare</th> : null}<th /></tr></thead>
          <tbody className="divide-y">
            {/* The current text as a "to" of its own, in the Compare column with the others (blind read 2: it sat alone below). */}
            {isText && page === 1 ? (
              <tr className="hidden align-middle sm:table-row">
                <td className="py-2 pr-2 text-muted">Now</td>
                <td className="py-2 pr-2" />
                <td className="py-2 pr-2 text-muted">{isPage ? "The current text" : "The current version"}</td>
                <td className="py-2 pr-2 whitespace-nowrap"><span className="invisible mr-2 inline-flex items-center gap-1" aria-hidden><input type="radio" disabled tabIndex={-1} /> from</span><label className="inline-flex items-center gap-1"><input type="radio" form="history-compare" name="b" value="current" defaultChecked={cb === "current"} /> to</label></td>
                <td />
              </tr>
            ) : null}
            {h.entries.map((e, k) => (
              <tr key={e.sha} className="align-middle">
                <td className="py-2 pr-2"><LocalTime at={e.date} /></td>
                <td className="py-2 pr-2">{who(e.who)}</td>
                <td className="py-2 pr-2">{/* A kept version reads as one plain phrase, never "Kept version (both changed) kept version" (blind round 3 P5). */}
                  {e.kept ? <span className="badge badge-warn">The other version, kept when two changes met</span> : (() => {
                    // A restore says which version came back, by its date in the reader's time (blind read 2).
                    const r = readRestored(e.summary);
                    const met = undoMetLabel(e.summary, !!e.keptAside);
                    if (met) return met;
                    return r === "undated" ? "Restored an earlier version" : r ? <>Restored the version of <LocalTime at={r.at} /></> : yourComputer(plainSummary(e.summary, chapters), owners, user.id);
                  })()}{e.keptAside ? <span className="mt-0.5 block text-xs text-warn">{yourComputer(keptAsideNote(e.summary, e.actorId, user.id, stillWaiting), owners, user.id)}</span> : null}{e.published ? <>{" "}<span className="text-muted" aria-hidden="true">·</span>{" "}<span className="sr-only">; </span><span className="badge badge-ok" title="This is the version people see on the course website">the version on the website</span></> : null}</td>
                {isText ? <td className="hidden py-2 pr-2 whitespace-nowrap sm:table-cell"><label className="mr-2 inline-flex items-center gap-1"><input type="radio" form="history-compare" name="a" value={e.sha} defaultChecked={e.sha === ca} /> from</label><label className="inline-flex items-center gap-1"><input type="radio" form="history-compare" name="b" value={e.sha} defaultChecked={e.sha === cb} /> to</label></td> : null}
                <td className="py-2">
                  <span className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                    {isText ? <a className="link-action whitespace-nowrap py-1 text-sm" href={`?${new URLSearchParams({ ...(page > 1 ? { page: String(page) } : {}), v: e.sha })}`} data-testid="view-version">View this version</a> : null}
                    {(() => {
                      const kc = undoable.get(e.sha);
                      if (!kc) return null;
                      if (kc.undo === "undone") return <span className="whitespace-nowrap py-1 text-xs text-muted" data-testid="assistant-change-undone">Undone</span>;
                      if (kc.undo === "undoing") return <span className="whitespace-nowrap py-1 text-xs text-muted" data-testid="assistant-change-undoing">Undoing…</span>;
                      return (
                        <form>
                          <SubmitButton className="link-action whitespace-nowrap py-1 text-sm" pending="Undoing…" formAction={undoAssistantChangeAction.bind(null, packageId, path, kc.id)}
                            title="Every page this change saved comes back as it was before it; a later edit by someone stays beside it.">Undo this assistant change</SubmitButton>
                        </form>
                      );
                    })()}
                    {(k > 0 || page > 1) && mayRestore ? <form><RestoreButton action={restoreVersionAction.bind(null, packageId, path, e.sha, seen, null)} /></form> : k === 0 && page === 1 ? <span className="inline-block px-3 text-xs text-muted">current</span> : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {isText ? (
          <p className="mt-3 hidden items-center justify-end gap-3 text-sm text-muted sm:flex">
            Choose a “from” and a “to”, then
            <CompareButton form="history-compare" className="btn btn-ghost btn-sm">Compare</CompareButton>
          </p>
        ) : null}
      </div>
      {page > 1 || h.more ? (
        <nav className="mt-4 flex gap-4 text-sm" aria-label="More versions">
          {page > 1 ? <a className="link-action inline-block py-1" href={pageHref(page - 1)}>← Newer versions</a> : null}
          {h.more ? <a className="link-action inline-block py-1" href={pageHref(page + 1)}>Older versions →</a> : null}
        </nav>
      ) : null}
    </main>
  );
}

export default async function HistoryPage(props: Parameters<typeof HistoryInner>[0]) {
  try {
    return await HistoryInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={"/workspace"} />;
  }
}

/**
 * The page's own name for people: its title (FC-18 header or first heading), else its file name in words. Any other
 * file (a drive's) by its own name, exactly as it is (file-drive-v3: never re-cased, never a space for a hyphen).
 */
function pageTitle(text: string | null, path: string): string {
  if (!kindOfPath(path)) return path.split("/").pop() ?? path;
  const t = text ? (/^\{\{nyml[\s\S]*?\ntitle:\s*(.+)\r?\n[\s\S]*?\}\}/.exec(text)?.[1] ?? /^#\s+(.+)$/m.exec(text)?.[1]) : undefined;
  if (t) return t.replace(/^["']|["']$/g, "").trim();
  const f = path.split("/").pop() ?? path;
  return f.replace(/\.(slides|paged)?\.?md$/i, "").replace(/[-_]+/g, " ");
}

/** A saved version reads "Saved", not "Saved gases.md": the page is already named above. */
const plainSummary = (s: string, chapters: ChapterTitles) => namePaths(s.replace(/^(Saved|Restored|Updated)\s+\S+\.md\b/, "$1"), chapters);
