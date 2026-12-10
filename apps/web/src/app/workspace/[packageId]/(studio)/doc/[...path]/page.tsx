import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { addonOn, canWritePath, COURSE_WEBSITE, isOnWebsite, isPage, normalizePath, pageKindOf, SITE_TYPES, termPagesStatusWritten, termPlace, type TermFormKind, termsWithItems, websiteTheme, siteTypeKeyOf, statusOf, unitPartForPath, type AddonEntry, type StatusMap, type TermEntry } from "@alembic/package-contract";
import { semesterHref } from "@/lib/semester-view";
import { pageName } from "@alembic/package-ops";
import { chapterTitles } from "@/lib/chapter-titles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { pendingStatus } from "@/lib/pending-status";
import { relatedDocs } from "@/lib/related-docs";
import { BesideMenu } from "./beside-menu";
import { directDb } from "@/lib/db";
import { termFormsEnabled, v3Enabled } from "@/lib/db";
import { termFormFor } from "@/lib/term-form-gate";
import { courseRepo, freshHead, recordDocVersion } from "@/lib/course-v3";
import { assetSecret, assetUrlMap } from "@/lib/course-assets";
import { can, type Role } from "@alembic/package-contract";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { DocEditor } from "./doc-editor";
import { StatusControl } from "./status-control";
import { SharePanel, type ShareRow } from "./share-panel";
import { headingsWithoutId, shareablesOf } from "@alembic/package-ops";

export const dynamic = "force-dynamic";

/** One course document in the embedded 1.x editor (K4), read from the working repo's head. */
async function DocPageInner({ params, searchParams }: { params: Promise<{ packageId: string; path: string[] }>; searchParams?: Promise<{ m?: string }> }) {
  const message = (await searchParams)?.m?.slice(0, 300);
  const { packageId, path: parts } = await params;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  let path: string;
  try { path = normalizePath(parts.map(decodeURIComponent).join("/")); } catch { redirect(`/workspace/${packageId}/course`); }
  const kind = kindOfPath(path);
  if (!kind) redirect(`/workspace/${packageId}/course`);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/doc/${path}`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const c = await courseRepo(packageId);
  if (!c) return <main className="p-6">GitHub, where this course is kept, can't be reached right now. Please try again in a few minutes.</main>;
  // Versions recorded after this moment are caught up by the editor once it listens (audit r5 MEDIUM-2; 2 s for clock skew).
  const renderedAt = new Date(Date.now() - 2000).toISOString();
  const head = await freshHead(packageId, c);
  const text = await c.repo.readFile(head, path);
  if (text === null) {
    // Moved (course-map-v3 V6: moves are by the document): an address of its old place opens it where it went.
    const to = await movedTo(packageId, path);
    if (to && (await c.repo.readFile(head, to)) !== null) redirect(`/workspace/${packageId}/doc/${to.split("/").map(encodeURIComponent).join("/")}?m=${encodeURIComponent(to.startsWith("private/") ? "This page moved into Private." : "This page moved.")}`);
    redirect(`/workspace/${packageId}/course`);
  }
  const version = await recordDocVersion(packageId, path, text, head);
  // When this page's newest version landed in the course: the same source as History's newest row (its newest
  // version in the course, however it came: saved here, brought back from a computer, restored, the assistant;
  // blind read 2). If GitHub can't list it right now, the newest save from the workspace that landed.
  const newest = await c.client.listCommits({ owner: c.owner, repo: c.name }, { path, perPage: 1, sha: head }).catch(() => null);
  const savedRow = newest?.[0] ? { at: newest[0].date } : (await directDb()?.query<{ at: string }>(
    `select finished_at as at from public.write_queue
      where package_id = $1 and kind = 'sync' and status = 'done' and payload->'files' @> jsonb_build_array(jsonb_build_object('path', $2::text))
      order by finished_at desc limit 1`, [packageId, path]).catch(() => null))?.rows[0];
  const savedAt = savedRow?.at ? Date.parse(String(savedRow.at)) : null;
  // The course's images, for the editor's preview (one tree listing; RC.9).
  const tree = await c.client.listTreeEntries({ owner: c.owner, repo: c.name }, head).catch((e) => {
    if (githubBusy(e)) throw e;
    return { entries: [] as Array<{ path: string; type: string; sha: string }> };
  });
  // The page's status (family SITE-TYPE-CONTRACT §7) and whether it is on the website.
  let statusMap: StatusMap | undefined;
  let editReturnsToDraft = false;
  let typeKey: string | undefined;
  let courseThemes: Record<string, unknown> | undefined;
  // A term item's page (course-map-v3 §5): its item is on (public at the next Publish) or off; while on, the page's own
  // status decides what goes out (closed-loop round 1, O-H1: a draft keeps its last published version).
  let termItem: { term: string; title: string; on: boolean; current: boolean; kind: string } | null = null;
  // The one-time rule for items switched on before term pages kept a status (closed-loop round 2, L5).
  let termRuleReads = false;
  try {
    const m = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "{}") as { status?: StatusMap; options?: { editReturnsToDraft?: boolean; themes?: Record<string, unknown>; termPagesStatus?: unknown }; type?: unknown; terms?: TermEntry[]; currentTerm?: string; addons?: AddonEntry[] };
    termRuleReads = !termPagesStatusWritten(m);
    courseThemes = m.options?.themes;
    const at = termPlace(path);
    if (at?.id && at.how === "page" && addonOn(m, COURSE_WEBSITE)) {
      const t = termsWithItems(m, tree.entries.filter((e) => e.type === "blob").map((e) => e.path)).find((x) => x.slug === at.term);
      const item = t?.items.find((i) => i.id === at.id);
      if (t && item) termItem = { term: t.slug, title: t.title, on: item.on, current: t.slug === m.currentTerm, kind: item.kind };
    }
    statusMap = m.status;
    typeKey = siteTypeKeyOf(m); // the course's own type, for its related pages
    editReturnsToDraft = m.options?.editReturnsToDraft === true;
  } catch { statusMap = undefined; }
  // A working document of a plain kind (contract draft 16, owner 2026-12-04): shown in Plain, no theme menu.
  const typeDef = typeKey ? SITE_TYPES.get(typeKey)?.definition : undefined;
  const look = typeDef ? pageKindOf(typeDef, path)?.look : undefined;
  const plain = look === "plain";
  // A page that takes the website's theme (contract draft 17, owner 2026-12-05): the course's theme of website.theme.
  const front = look === "front" ? { theme: websiteTheme(typeDef, courseThemes) ?? null } : undefined;
  // A status change the worker has not applied yet is what the page shows (a reload never seems to undo it).
  const { data: waiting } = await supabase.from("write_queue").select("idem_key").eq("package_id", packageId).eq("kind", "courseop")
    .in("status", ["queued", "processing", "retry"]).like("idem_key", "%status:%").order("seq", { ascending: true }).limit(50);
  const { data: pubRow } = await supabase.from("published_files").select("path").eq("package_id", packageId).eq("path", path).maybeSingle();
  // An on item's own page already public with no status, before the first term operation wrote it (L5): completed.
  const legacyCompleted = termRuleReads && !!termItem?.on && !!pubRow && statusMap?.[path] === undefined;
  const pageStatus = pendingStatus(((waiting ?? []) as Array<{ idem_key: string }>).map((w) => w.idem_key), path) ?? (legacyCompleted ? "completed" : statusOf(statusMap, path));
  // What of this page can be shared on its own (element-sharing-v3): its figures and its sections with a block id.
  const shareables = isPage(path) ? shareablesOf(path, text) : [];
  let shareRows: ShareRow[] = [];
  if (shareables.length) {
    const figurePaths = shareables.filter((x) => x.kind === "figure").map((x) => x.path);
    const [{ data: pubFigures }, { data: shared }] = await Promise.all([
      figurePaths.length ? supabase.from("published_files").select("path").eq("package_id", packageId).in("path", figurePaths) : Promise.resolve({ data: [] as Array<{ path: string }> }),
      supabase.from("shared_elements").select("id, path, anchor").eq("package_id", packageId).is("stopped_at", null).in("path", [path, ...figurePaths]),
    ]);
    const onSite = new Set(((pubFigures ?? []) as Array<{ path: string }>).map((r) => r.path));
    const active = new Map(((shared ?? []) as Array<{ id: string; path: string; anchor: string | null }>).map((r) => [`${r.path}#${r.anchor ?? ""}`, r.id]));
    shareRows = shareables.map((x) => ({
      kind: x.kind, path: x.path, anchor: x.anchor ?? null, title: x.title, ...(x.caption ? { caption: x.caption } : {}),
      published: x.kind === "figure" ? onSite.has(x.path) : !!pubRow,
      id: active.get(`${x.path}#${x.anchor ?? ""}`) ?? null,
    }));
  }
  // A common item with a form (owner 2026-12-09): its page opens as the form, for those who may change it (term-forms.ts).
  // Only where the forms are switched on (ALEMBIC_TERM_FORMS): else the page editor, as before the forms.
  const form: TermFormKind | undefined = termFormFor({ item: termItem, kind, mayWrite: canWritePath(role as Role, path), enabled: termFormsEnabled() });
  const secret = assetSecret();
  const assets = secret ? assetUrlMap(packageId, tree.entries.filter((e) => e.type === "blob"), can(role as Role, "edit.private"), secret) : new Map<string, string>();

  return (
    <main className="flex h-full flex-col">
      {message ? <p className="notice mx-3 mt-2 text-sm" role="status" data-testid="doc-message">{message}</p> : null}
      <div className="min-h-0 flex-1">
        <DocEditor kind={kind} packageId={packageId} path={path} text={text} version={version} userId={user.id} commit={head} renderedAt={renderedAt} isPrivate={path.startsWith("private/")} plain={plain} {...(front ? { front } : {})} assets={[...assets]} nonce={(await headers()).get("x-nonce") ?? undefined}
          savedAt={savedAt} {...(form ? { form } : {})}
          historyHref={`/workspace/${packageId}/history/${path.split("/").map(encodeURIComponent).join("/")}`}
          bar={<>
            {/* The page's own controls: in the studio they sit in its bar, after where the page is. */}
            {/* The page by its name, as History and the bar say it ("Gases · Study guide"), never its file (G9 blind run). */}
            <h1 className="sr-only">{unitPartForPath(path) ? pageName(path, await chapterTitles(packageId)) : docTitle(text) ?? pageName(path)}</h1>
            {termItem ? (<>
              <a className={`badge min-h-6 shrink-0 pointer-coarse:min-h-11 ${termItem.on ? "badge-ok" : ""}`} href={semesterHref(packageId, termItem.current ? null : termItem.term, undefined, "catalogue")} data-testid="term-item-status"
                title="A semester item is switched on or off on This semester. While it is on, its page goes out when completed; a draft keeps its last published version.">
                {termItem.current ? "This semester" : termItem.title} · {termItem.on ? "On" : "Off: not published"}
              </a>
              {/* An item that is on: its page's status decides what goes out (closed-loop round 1, O-H1). */}
              {termItem.on ? (
                <StatusControl packageId={packageId} path={path} status={pageStatus} published={!!pubRow}
                  canEdit={canWritePath(role as Role, path)} lead={can(role as Role, "edit.course-files")} editReturnsToDraft={editReturnsToDraft} planning={false} />
              ) : null}
            </>) : isPage(path) ? (
              <StatusControl packageId={packageId} path={path} status={pageStatus} published={!!pubRow}
                canEdit={canWritePath(role as Role, path)} lead={can(role as Role, "edit.course-files")} editReturnsToDraft={editReturnsToDraft}
                planning={(() => { const d = typeKey ? SITE_TYPES.get(typeKey)?.definition : undefined; return d ? !isOnWebsite(path, d) : false; })()} />
            ) : null}
            {/* A private page out of Private (course-map-v3 V6): the owner or deputy, from its confirmation page. */}
            {path.startsWith("private/") && /\.md$/i.test(path) && can(role as Role, "edit.course-files") ? (
              <a className="btn btn-ghost btn-sm shrink-0" href={`/workspace/${packageId}/move/${path.split("/").map(encodeURIComponent).join("/")}`} data-testid="move-out-of-private">Move out of Private…</a>
            ) : null}
            <BesideMenu packageId={packageId} from={path} related={relatedDocs(path, (x) => tree.entries.some((e) => e.path === x), typeKey)} />
            <SharePanel packageId={packageId} page={path} rows={shareRows} canEdit={canWritePath(role as Role, path)} unnamed={isPage(path) ? headingsWithoutId(text).slice(0, 40) : []} />
          </>} />
      </div>
    </main>
  );
}

/** A GitHub rate limit shows as a calm page, not an error (RC.12). */
export default async function DocPage(props: Parameters<typeof DocPageInner>[0]) {
  try {
    return await DocPageInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}

/** Where a page moved from `path` went (the newest move recorded in the course's saves), if it is still there. */
async function movedTo(packageId: string, path: string): Promise<string | null> {
  const sql = directDb();
  if (!sql) return null;
  const { rows } = await sql.query<{ to: string }>(
    `select r.x ->> 'path' as to from public.write_queue w
       cross join lateral jsonb_array_elements(case when jsonb_typeof(w.result -> 'files') = 'array' then w.result -> 'files' else '[]'::jsonb end) r(x)
      where w.package_id = $1 and w.kind = 'sync' and w.status = 'done' and r.x ->> 'movedFrom' = $2
      order by w.finished_at desc limit 1`, [packageId, path]).catch(() => ({ rows: [] as Array<{ to: string }> }));
  const to = rows[0]?.to;
  return typeof to === "string" && to !== path ? to : null;
}

/** The document's own title (its FC-18 header), shown instead of the file path. */
function docTitle(text: string): string | null {
  const header = /^\{\{nyml[ \t]*\r?\n([\s\S]*?)\r?\n\}\}/.exec(text)?.[1] ?? "";
  const t = /^title:[ \t]*(.+)$/m.exec(header)?.[1]?.trim();
  return t ? t.slice(0, 200) : null;
}
