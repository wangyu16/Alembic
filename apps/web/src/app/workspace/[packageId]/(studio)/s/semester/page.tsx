import Link from "next/link";
import { randomUUID } from "node:crypto";
import { can, canWritePath, privatePagesFolder, privateTermFiles, privateTermRecordPlaced, privateTermsOf, termItemFilesFolder, isTermPicture, termOverflow, termPlace, termStatusRead, termsWithItems, TERM_FILE_MAX_BYTES, TERM_ITEM_TITLE_MAX, type TermEntry } from "@alembic/package-contract";
import { othersLinks } from "@/lib/page-move-server";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { courseContext, docLink } from "@/lib/course-section-data";
import { sectionHref, settingsHref } from "@/lib/course-sections";
import { catalogueRows, linkersInto, looseTermFiles, semesterHref } from "@/lib/semester-view";
import { sizeLabel } from "@/lib/size-label";
import { stopwatch } from "@/lib/slow-log";
import { SubmitButton } from "../../../../submit-button";
import { RefreshWhile } from "../../publish/refresh-while";
import { Outcome, PublicNote, SectionHead, SectionMain, Unreachable } from "../section-ui";
import { addTermItemAction, completeTermPageAction, forgetPrivateTermAction, moveTermItemAction, moveTermOutOfPrivateAction, moveTermToPrivateAction, removeTermFileAction, removeTermItemAction, renameTermAction, renameTermItemAction, setCurrentTermAction, setTermItemAction, startTermAction } from "./actions";
import { AskFirst, RenameInPlace } from "./term-controls";
import { TermFileUpload } from "./term-file-upload";

export const dynamic = "force-dynamic";

/**
 * This semester as a catalogue (course-map-v3 §5, step 4; owner 2026-12-06; the agreed mock-up): no term home page;
 * the term's items in their order (the website's order), each switched on (public at the next Publish) or off (not
 * published; nothing deleted); the common items it doesn't list yet, to switch on; the teacher's own pages; the files
 * uploaded to items (public, in the term's folder); the terms: start one (from an earlier one's items, switched off),
 * rename, make current, move to Private. Earlier terms are a public archive; `?term=` opens one. Listed in the panel
 * only while the course website is on.
 */
async function SemesterSectionInner({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; term?: string }> }) {
  const sw = stopwatch("section semester");
  const { packageId } = await params;
  const { m: message, term: asked } = await searchParams;
  const ctx = await courseContext(packageId, sectionHref(packageId, "semester"));
  if (!ctx) return <Unreachable />;
  const { site, paths, role, supabase, tree } = ctx;
  const mayLead = can(role, "edit.course-files");
  // The public copy's paths: an older term's item that is on the website now starts on (course-map-v3 §7).
  const { data: pubRows } = await supabase.from("published_files").select("path").eq("package_id", packageId).like("path", "current/%");
  const published = new Set(((pubRows ?? []) as Array<{ path: string }>).map((r) => r.path));
  const settings = ctx.settings as { terms?: TermEntry[]; currentTerm?: string; status?: Record<string, "completed" | "withdrawn">; privateTerms?: unknown; options?: { termPagesStatus?: unknown } };
  // Statuses as Publish reads them: pages of items switched on before term pages kept a status count as completed until
  // the first term operation writes them (closed-loop round 2, L5).
  const status = termStatusRead({ terms: settings.terms, currentTerm: settings.currentTerm, status: ctx.status, options: settings.options }, paths, published);
  // Item titles from their pages' headers (one title, one home, owner 2026-12-07), read once per version.
  const terms = termsWithItems({ terms: settings.terms, currentTerm: settings.currentTerm, status }, paths, published, (p) => ctx.pageTitles.get(p));
  // Terms moved to Private (their record in the settings), with what is still in their folders there.
  // A record only comes back from the places Alembic made for it (closed-loop round 1, P-L2); its files are listed.
  const pagesFolder = ctx.def ? privatePagesFolder(ctx.def) : null;
  const inPrivate = privateTermsOf(settings.privateTerms).map((r) => {
    const files = privateTermFiles(r, paths);
    return { ...r, count: files.length, fileList: files.map((f) => f.to.slice(`current/${r.slug}/`.length)), placed: pagesFolder !== null && privateTermRecordPlaced(r, pagesFolder) };
  }).reverse();
  const term = terms.find((t) => t.slug === (asked ?? site.current)) ?? terms.find((t) => t.slug === site.current) ?? null;
  const isCurrent = !!term && term.slug === site.current;
  const upcoming = term?.standing === "upcoming";
  // A term page that is a draft inside an item that is on (O-H1): marked in its row.
  const rows = term ? catalogueRows(term.slug, term.items, paths, status, published) : [];
  // An older term with more pages than a term lists (O-L2): said plainly, never dropped silently.
  const stored = (settings.terms ?? []).find((t) => t.slug === term?.slug);
  const overflow = term && stored && !Array.isArray(stored.items) ? termOverflow(stored, paths) : [];
  // The pages that link into each term (and each term in Private): a whole term's move names the public ones (O-M3).
  const links = mayLead && (terms.length > 1 || inPrivate.length) ? await othersLinks(async (sha) => Buffer.from(await ctx.client.client.getBlob(ctx.coords, sha)).toString("utf8"), new Map(tree.map((e) => [e.path, e.sha])), "").catch(() => null) : null;
  const linkers = (folders: string[]) => (links ? linkersInto(links, folders) : { all: [], publicLinkers: [], unknown: true });
  const listOf = (ps: readonly string[], max = 8) => `${ps.slice(0, max).join(", ")}${ps.length > max ? ` and ${ps.length - max} more` : ""}`;
  const listed = rows.filter((r) => r.listed);
  const loose = term ? looseTermFiles(term.slug, term.items, paths) : [];
  const sizes = new Map(tree.map((e) => [e.path, e.size ?? 0]));
  const shas = new Map(tree.map((e) => [e.path, e.sha]));
  const mayUpload = term ? canWritePath(role, `${termItemFilesFolder(term.slug, "page")}x.pdf`) : false;
  const nonce = randomUUID();
  const busy = ctx.queued;
  const here = term?.slug ?? null;
  const fileName = (p: string) => p.split("/").pop() ?? p;
  sw.done();

  if (!site.on) {
    return (
      <SectionMain>
        <SectionHead title="This semester" lead="What students see for one semester (syllabus, schedule, announcements, past exams …) goes here while the course website is on." />
        <Outcome message={message} />
        <p className="text-sm text-muted">The course website is off. {mayLead ? <>Turn it on in <Link prefetch={false} className="underline" href={settingsHref(packageId, "website")}>Settings → Website</Link>.</> : "The owner or deputy turns it on."}</p>
      </SectionMain>
    );
  }

  const startForm = mayLead ? (
    <form action={startTermAction.bind(null, packageId, nonce)} className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="start-term">
      <input name="title" required maxLength={100} placeholder="New term, e.g. Spring 2027" aria-label="Name of the new term" className="input min-w-0 flex-1 basis-48" />
      {terms.length ? (
        <label className="flex items-center gap-1.5">start from
          <select name="from" defaultValue={site.current ?? ""} className="input py-1" aria-label="Start from the items of">
            <option value="">nothing (empty)</option>
            {terms.map((t) => <option key={t.slug} value={t.slug}>{t.title}’s items</option>)}
          </select>
        </label>
      ) : null}
      <label className="flex items-center gap-1"><input type="checkbox" name="current" defaultChecked /> make it the current term</label>
      <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…" disabled={busy}>Start term</SubmitButton>
      <p className="w-full text-xs text-muted">A term started from another gets its items’ titles, order and pages, all switched off until you switch each on; uploaded files are not copied.</p>
    </form>
  ) : null;

  return (
    <SectionMain>
      <SectionHead title={term ? `${isCurrent ? "This semester" : upcoming ? "Upcoming semester" : "Earlier semester"} · ${term.title}` : "This semester"}
        lead={isCurrent || !term
          ? "What students see for this term. Switch common items on or off, add your own pages, and put them in any order: the website shows them in this order. Switching an item off hides it; nothing is deleted."
          : upcoming
            ? "An upcoming term (started after the current one): never public until you make it current. Prepare its items here; switch on what students should see when it starts."
            : "An earlier term: a public archive. Its items that are on stay on the website under “Earlier semesters”; switch any off, or move the whole term to Private."} />
      <PublicNote>Items that are on — their pages and the files you upload to them — are on the website and in your course’s public GitHub repository from your next Publish{term ? <> (files in this term’s own folder, current/{term.slug}/files/)</> : null}. Only Private is private.</PublicNote>
      <RefreshWhile active={busy} everyMs={3000} />
      <Outcome message={message} />
      {busy ? <p className="mb-3 text-sm text-muted" role="status" data-testid="term-busy">A change is on its way; this page updates by itself.</p> : null}

      {!term ? (
        <section className="panel p-4" data-testid="no-term">
          <p className="text-sm text-muted">{mayLead ? "No term yet. Start one: its items are listed here to switch on." : "No term yet. The owner or deputy starts one."}</p>
          {startForm}
        </section>
      ) : (<>
        {overflow.length ? (
          <p className="notice mb-3 text-sm" role="status" data-testid="term-overflow">
            This term’s folder has {overflow.length} more {overflow.length === 1 ? "page or folder" : "pages or folders"} than a term lists (60): {listOf(overflow)}. {overflow.length === 1 ? "It stays" : "They stay"} in the course, not listed and not published. Remove or move some pages to list the rest.
          </p>
        ) : null}
        <section id="catalogue" className="panel p-0" data-testid="term-catalogue">
          <ul>
            {rows.map((r) => {
              const k = listed.findIndex((x) => x.id === r.id);
              const prev = k > 0 ? listed[k - 1]!.id : null;
              const nxt = k >= 0 && k < listed.length - 1 ? listed[k + 1]!.id : null;
              const name = `“${r.title}”`;
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-edge-soft px-4 py-2.5 first:border-t-0" data-testid="term-item" data-item={r.id} data-on={r.on ? "on" : "off"}>
                  {mayLead && r.listed ? (
                    <span className="flex shrink-0 items-center gap-1" role="group" aria-label={`Order of ${name}`}>
                      <form action={moveTermItemAction.bind(null, packageId, term.slug, r.id, "up", prev ?? "", nonce)}>
                        <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Moving…" disabled={busy || !prev} title={`Move ${name} up`}>↑<span className="sr-only">{`Move ${name} up`}</span></SubmitButton>
                      </form>
                      <form action={moveTermItemAction.bind(null, packageId, term.slug, r.id, "down", nxt ?? "", nonce)}>
                        <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Moving…" disabled={busy || !nxt} title={`Move ${name} down`}>↓<span className="sr-only">{`Move ${name} down`}</span></SubmitButton>
                      </form>
                    </span>
                  ) : null}
                  <span className={`min-w-0 flex-1 basis-56 ${r.on ? "" : "text-muted"}`}>
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className={`font-medium [overflow-wrap:anywhere] ${r.on ? "text-ink" : ""}`}>{r.title}{r.kind === "past-exams" ? " (public)" : ""}</span>
                      <span className="badge">{r.kind === "page" ? "your page" : `common · ${r.form}`}</span>
                      <span className={`badge ${r.on && !upcoming ? "badge-ok" : ""}`} data-testid="term-item-state">{r.on ? (upcoming ? "On · public when this term is current" : "On · public") : r.listed ? "Off · not published" : "Off · not started"}</span>
                    </span>
                    {r.what ? <span className="mt-0.5 block text-xs text-muted">{r.what}</span> : null}
                    {r.files.length || r.pages.length ? <span className="mt-0.5 block text-xs text-muted">{[r.pages.length ? `${r.pages.length} more page${r.pages.length === 1 ? "" : "s"}` : null, r.files.length ? `${r.files.length} file${r.files.length === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ")}</span> : null}
                    {r.drafts.length ? (
                      <span className="mt-1 block space-y-1" data-testid="term-item-drafts">
                        {r.drafts.map((d) => (
                          <span key={d.path} className="flex flex-wrap items-center gap-2 text-xs" data-testid="term-page-draft" data-state={d.state}>
                            <a className="underline [overflow-wrap:anywhere]" href={docLink(packageId, d.path)}>{d.path.slice(`current/${term.slug}/`.length)}</a>
                            <span className="badge">{d.state === "kept" ? "Draft: the website keeps the last published version" : "Draft: not published until marked completed"}</span>
                            {mayLead ? (
                              <form action={completeTermPageAction.bind(null, packageId, term.slug, d.path, r.on, nonce)}>
                                <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Marking…" disabled={busy}>Mark completed</SubmitButton>
                              </form>
                            ) : null}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-1">
                    {r.page ? <a className="btn btn-ghost btn-sm pointer-coarse:min-h-11" href={docLink(packageId, r.page)}>Open</a> : null}
                    {mayLead ? (
                      <form action={setTermItemAction.bind(null, packageId, term.slug, r.id, !r.on, nonce)}>
                        <SubmitButton className={`btn btn-sm pointer-coarse:min-h-11 ${r.on ? "btn-ghost" : "btn-primary"}`} pending={r.on ? "Switching off…" : "Switching on…"} disabled={busy}>{r.on ? "Switch off" : "Switch on"}</SubmitButton>
                      </form>
                    ) : null}
                    {mayLead && r.listed ? <RenameInPlace action={renameTermItemAction.bind(null, packageId, term.slug, r.id, nonce)} title={r.title} label={name} max={TERM_ITEM_TITLE_MAX} busy={busy} note="This is the page’s own title: changing it here or in the page is the same. Its address stays; the website shows it after your next Publish." testId="rename-term-item" /> : null}
                    {mayLead && r.listed ? (
                      <AskFirst action={removeTermItemAction.bind(null, packageId, term.slug, r.id, nonce)} opener="Remove…" was={r.title} busy={busy} testId="remove-term-item"
                        question={`Remove ${name} from ${term.title}?`} confirm="Remove" pending="Removing…"
                        lines={[
                          `Its page${r.files.length || r.pages.length ? ", its other pages and its files" : ""} go from the course for everyone. If it is on the website, it comes off at your next Publish.`,
                          "Its versions stay in History. To keep it but hide it, switch it off instead.",
                        ]} />
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        {mayLead ? (
          <section id="own" className="mt-4" data-testid="term-own-page">
            <h2 className="text-sm font-medium">✎ Your own page</h2>
            <p className="text-xs text-muted">Any information you want students to have this term: a plain page with your title. It starts on (public at your next Publish).</p>
            <form action={addTermItemAction.bind(null, packageId, term.slug, nonce)} className="mt-2 flex flex-wrap gap-2 text-sm">
              <input name="title" required maxLength={TERM_ITEM_TITLE_MAX} placeholder="e.g. Field trip, Project guidelines" aria-label="Title of your own page for this term" className="input min-w-0 flex-1" />
              <SubmitButton className="btn btn-ghost btn-sm" pending="Adding…" disabled={busy}>Add page</SubmitButton>
            </form>
          </section>
        ) : null}

        <section id="files" className="mt-5" data-testid="term-files">
          <h2 className="text-sm font-medium">Files for students: Past exams (public), assignments and more</h2>
          {listed.some((r) => r.files.length) || loose.length ? (
            <ul className="mt-1 space-y-1 text-sm">
              {listed.flatMap((r) => r.files.map((p) => (
                <li key={p} className="flex flex-wrap items-center gap-2" data-testid="term-file">
                  <span className="[overflow-wrap:anywhere]">{fileName(p)}</span>
                  <span className="text-xs text-muted">{r.title} · {sizeLabel(sizes.get(p) ?? 0)}{r.on ? " · public" : " · not published (item off)"}</span>
                  {mayUpload && shas.get(p) ? (
                    <AskFirst action={removeTermFileAction.bind(null, packageId, term.slug, p, shas.get(p)!)} opener="Remove…" busy={busy}
                      question={`Remove the file “${fileName(p)}”?`} confirm="Remove file" pending="Removing…"
                      lines={["It goes from the course for everyone; if it is on the website, it comes off at your next Publish.", "Earlier published versions stay in your course’s public history on GitHub."]} />
                  ) : null}
                </li>
              )))}
              {loose.map((p) => (
                <li key={p} className="flex flex-wrap items-center gap-2 text-muted" data-testid="term-loose-file">
                  <span className="[overflow-wrap:anywhere]">{p.slice(`current/${term.slug}/`.length)}</span>
                  <span className="text-xs">in this term’s folder, no item’s{/\.(md)$/i.test(p) ? " (a page without a place: not published)" : isTermPicture(p) && termPlace(p)?.how !== "files" ? " (a picture: public only while a page of an item that is on shows it)" : " (not published)"}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mt-1 text-xs text-muted">No files yet.</p>}
          {mayUpload ? <TermFileUpload packageId={packageId} term={term.slug} items={listed.map((r) => ({ id: r.id, title: r.title }))} maxLabel={sizeLabel(TERM_FILE_MAX_BYTES)} folderLabel={`current/${term.slug}/files/`} /> : null}
          <p className="mt-2 text-xs text-muted">Exams you’re preparing, and answer keys, are private: they’re under <Link prefetch={false} className="underline" href={sectionHref(packageId, "private/exams")}>Private → Exams</Link>, never published.</p>
        </section>

        <section id="terms" className="mt-6" data-testid="term-list">
          <h2 className="text-sm font-medium">Terms</h2>
          <p className="text-xs text-muted">Only one term is current; earlier terms stay public as an archive (an “Earlier semesters” link at the bottom of the website’s menu); terms started after it are upcoming and not public until made current. A term you don’t want public: Move to Private.</p>
          <ul className="mt-2 panel p-0">
            {[...terms].reverse().map((t) => {
              const current = t.slug === site.current;
              const on = t.items.filter((i) => i.on).length;
              const lk = !current ? linkers([`current/${t.slug}/`]) : null;
              return (
                <li key={t.slug} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-edge-soft px-4 py-2.5 first:border-t-0" data-testid="term-row" data-term={t.slug}>
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="font-medium">{t.title}</span>
                    <span className="ml-2 text-xs text-muted" data-testid="term-standing">{current ? "current" : t.standing === "upcoming" ? "upcoming · not public until current" : "earlier · public archive"} · {on === 1 ? "1 item on" : `${on} items on`}</span>
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-1">
                    {t.slug !== term.slug ? <Link prefetch={false} className="btn btn-ghost btn-sm pointer-coarse:min-h-11" href={semesterHref(packageId, current ? null : t.slug)}>Open</Link> : <span className="text-xs text-muted">shown above</span>}
                    {mayLead && !current ? (
                      <form action={setCurrentTermAction.bind(null, packageId, t.slug, nonce)}>
                        <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Saving…" disabled={busy}>Make current</SubmitButton>
                      </form>
                    ) : null}
                    {mayLead ? <RenameInPlace action={renameTermAction.bind(null, packageId, t.slug, nonce)} title={t.title} label={`the term “${t.title}”`} max={100} busy={busy} note="Its folder and addresses stay as they are." testId="rename-term" /> : null}
                    {mayLead && !current ? (
                      <AskFirst action={moveTermToPrivateAction.bind(null, packageId, t.slug, nonce)} opener="Move to Private…" was={t.title} busy={busy} testId="term-to-private"
                        question={`Move “${t.title}” to Private?`} confirm="Move to Private" pending="Moving…"
                        lines={[
                          "Its pages move to Private → Pages (a folder for the term), where you still open and edit them; its uploaded files move to Private → Files → semesters. The term leaves This semester. Nothing in Private is ever published.",
                          "It leaves the website at your next Publish. Earlier published versions stay in your course’s public history on GitHub. You can move it back out of Private later.",
                          ...(lk && lk.all.length > lk.publicLinkers.length ? [`Links to it in ${lk.all.length - lk.publicLinkers.length === 1 ? "1 private page follow" : `${lk.all.length - lk.publicLinkers.length} private pages follow`} it.`] : []),
                          ...(lk?.publicLinkers.length ? [`Public pages that link to it: ${listOf(lk.publicLinkers)}. Their links are not changed and will stop working on the website; edit them (a page linking into Private isn't published as it is).`] : []),
                          ...(lk?.unknown ? ["Some pages couldn't be read just now, so a link to it may be missing from this list."] : []),
                        ]} />
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
          {inPrivate.length ? (
            <div className="mt-3" data-testid="terms-in-private">
              <h3 className="text-xs font-medium text-muted">In Private (never published)</h3>
              <ul className="mt-1 panel p-0">
                {inPrivate.map((r) => {
                  const taken = terms.find((t) => t.slug === r.slug);
                  return (
                    <li key={r.place} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-edge-soft px-4 py-2.5 first:border-t-0" data-testid="private-term-row" data-place={r.place}>
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="font-medium text-muted">{r.title}</span>
                        <span className="ml-2 text-xs text-muted">{r.count === 0 ? "its pages and files are no longer in Private" : `${r.count === 1 ? "1 file" : `${r.count} files`} · pages in ${r.pages.replace(/\/$/, "")}`}</span>
                      </span>
                      {mayLead ? (
                        r.count === 0 ? (
                          // Its folders are gone (deleted or moved by hand): nothing to bring back; the owner or deputy may forget it.
                          <AskFirst action={forgetPrivateTermAction.bind(null, packageId, r.place, nonce)} opener="Forget this term…" busy={busy} testId="forget-private-term"
                            question={`Forget “${r.title}”?`} confirm="Forget it" pending="Forgetting…" danger={false}
                            lines={["Its pages and files are no longer in Private, so there is nothing to bring back. It is taken off this list; nothing else changes.", "Its earlier versions stay in History."]} />
                        ) : !r.placed ? <span className="text-xs text-muted">Its record names other places in Private than the ones Alembic made for it, so it can’t be moved back as a whole; move its pages back one by one.</span>
                        : taken ? <span className="text-xs text-muted">“{taken.title}” uses its place now: move that term to Private first to bring this one back.</span>
                        : (
                          <AskFirst action={moveTermOutOfPrivateAction.bind(null, packageId, r.place, nonce)} opener="Move back out of Private…" busy={busy} testId="term-out-of-private"
                            question={`Move “${r.title}” back out of Private?`} confirm="Move back" pending="Moving…" danger={false}
                            lines={[
                              "It comes back as an earlier term: its pages and files return to its folder in This semester, its items in their order.",
                              `What comes back (${r.count === 1 ? "1 file" : `${r.count} files`}): ${listOf(r.fileList, 12)}.`,
                              "Its items come back switched off: nothing is published until you switch an item on and Publish.",
                              ...(() => { const lk = linkers([r.pages, r.files]); return lk.all.length ? [`Links to it in ${lk.all.length === 1 ? "1 other page follow" : `${lk.all.length} other pages follow`} it back.`] : []; })(),
                            ]} />
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          {startForm}
          {here && !isCurrent ? <p className="mt-2 text-xs"><Link prefetch={false} className="underline" href={semesterHref(packageId, null)}>Back to the current term</Link></p> : null}
        </section>
      </>)}
    </SectionMain>
  );
}

export default async function SemesterSection(props: Parameters<typeof SemesterSectionInner>[0]) {
  try {
    return await SemesterSectionInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
