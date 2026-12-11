import "server-only";
/**
 * The file drive on the server (docs/specs/v3/file-drive-v3.md): the course read at its newest version, the plan made
 * again there (never what the page sent), the pages whose links follow (D5), the question between Private and a public
 * place (D6), and ONE queued change through the one write path (D1): moves by blob (`movedFrom` + the version seen),
 * deletes by the version seen, and the linking pages' rewritten text, with one History line.
 */
import { randomUUID } from "node:crypto";
import {
  can, canWritePath, driveBaseName, driveCrossing, driveParent, driveTargetFolder, fileKind, isPrivateFilesPath, isTermFilePath, MAX_UPLOAD_BYTES, planDriveBringBack, planDriveDelete,
  planDriveMove, planDriveRename, registeredSourcePaths, SITE_TYPES, siteTypeKeyOf, siteTypeOf, TERM_FILE_MAX_BYTES, type DriveItem, type DriveTree, type Role, type SiteType,
} from "@alembic/package-contract";
import { enqueueSync, pageName, privateFileLimitBytes, SqlQueueStore, syncQueueKey, SyncRefused, type RowFile } from "@alembic/package-ops";
import { courseRepo, freshHead, recordDocVersion } from "./course-v3";
import { directDb } from "./db";
import { githubBusy } from "./github-busy";
import { othersLinks } from "./page-move-server";
import { kindOfPath } from "./orz-editor/kit";
import { retargetLinks, rewriteLinksForMove } from "./page-move";
import { deletesOfRow, drivePlaces, driveSummary, placeFolderWords, linkDecision, pagesList, plainRefusal, sourcesMoved, type LabeledPlace } from "./file-drive-plan";
import type { DriveOp, DriveResult } from "./file-drive-types";

/** The course at its newest version, as the drive needs it. */
export interface DriveCourse {
  packageId: string;
  head: string;
  tree: Map<string, { sha: string; size: number | null }>;
  manifest: Record<string, unknown>;
  def: SiteType | undefined;
  places: Map<string, LabeledPlace>;
  read(sha: string): Promise<string>;
  readBytes(sha: string): Promise<Uint8Array>;
}

export async function driveCourse(packageId: string): Promise<DriveCourse | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.name };
  const head = await freshHead(packageId, c);
  const { entries } = await c.client.listTreeEntries(coords, head);
  const tree = new Map(entries.filter((e) => e.type === "blob").map((e) => [e.path, { sha: e.sha, size: typeof e.size === "number" ? e.size : null }]));
  let manifest: Record<string, unknown> = {};
  try { manifest = JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "{}") as Record<string, unknown>; } catch (e) { if (githubBusy(e)) throw e; manifest = {}; }
  const def = SITE_TYPES.has(siteTypeKeyOf(manifest)) ? siteTypeOf(manifest).definition : undefined;
  const sql = directDb();
  const privateLimitBytes = sql ? await privateFileLimitBytes(sql) : 25 * 1024 * 1024;
  const readBytes = async (sha: string) => c.client.getBlob(coords, sha);
  return {
    packageId, head, tree, manifest, def, places: drivePlaces({ def, manifest, privateLimitBytes, paths: tree.keys() }),
    readBytes, read: async (sha) => Buffer.from(await readBytes(sha)).toString("utf8"),
  };
}

/** How often a wait on the queue looks again (ms). */
export const DRIVE_POLL_MS = 350;

/**
 * Wait (up to `ms`) for a queued change to land: "done", "refused" (with the committer's reason: a refusal's is in
 * `result.reason`, a failure's in `last_error`; it was read from `last_error` only, so every refusal said "the course
 * didn't take it") or "waiting".
 */
export async function landed(packageId: string, syncId: string, ms: number): Promise<{ state: "done" | "refused" | "waiting"; why?: string }> {
  const sql = directDb();
  if (!sql) return { state: "waiting" };
  for (let waited = 0; waited < ms; waited += DRIVE_POLL_MS) {
    await new Promise((r) => setTimeout(r, DRIVE_POLL_MS));
    const { rows } = await sql.query<{ status: string; reason: string | null }>(
      `select status, coalesce(result->>'reason', last_error) as reason from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
    const st = rows[0]?.status;
    if (st === "done") return { state: "done" };
    if (st === "failed" || st === "refused" || st === "bounced") return { state: "refused", ...(rows[0]?.reason ? { why: rows[0].reason } : {}) };
  }
  return { state: "waiting" };
}

/**
 * Wait (up to `ms`) until no earlier change of this course that adds, moves or deletes files is still on its way: a
 * plan is made on the course as it is, and a change still queued (a move just made, an upload, a delete) would
 * otherwise be planned around and refused when it lands ("moved or deleted meanwhile": the intermittent rename refusal,
 * 2026-12-10). A page's save (text) never holds it up. True: none left.
 */
export async function earlierLanded(packageId: string, ms: number): Promise<boolean> {
  const sql = directDb();
  if (!sql) return true;
  for (let waited = 0; ; waited += DRIVE_POLL_MS) {
    const { rows } = await sql.query<{ n: number }>(
      `select count(*)::int as n from public.write_queue w
        where w.package_id = $1 and w.kind in ('sync', 'restore') and w.status in ('queued', 'processing', 'retry')
          and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(w.payload->'files') = 'array' then w.payload->'files' else '[]'::jsonb end) f
                       where f ? 'blob' or f ? 'movedFrom' or coalesce(jsonb_typeof(f->'text'), 'null') = 'null')`,
      [packageId]);
    if (!rows[0]?.n) return true;
    if (waited >= ms) return false;
    await new Promise((r) => setTimeout(r, DRIVE_POLL_MS));
  }
}

/** Items as sent: plain shapes only (anything else is dropped, never trusted). */
function cleanItems(raw: unknown): DriveItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DriveItem[] = [];
  for (const x of raw.slice(0, 1001)) {
    if (!x || typeof x !== "object") continue;
    const { kind, path, sha } = x as { kind?: unknown; path?: unknown; sha?: unknown };
    if (typeof path !== "string" || path.length > 1024) continue;
    if (kind === "file" && typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha)) out.push({ kind, path, sha });
    else if (kind === "folder") out.push({ kind, path });
  }
  return out;
}

const no = (message: string): DriveResult => ({ ok: false, message });

/**
 * Do one drive operation for this person (already signed in; `role` their role in the course). Never throws for a
 * refusal: the result says it in words. Throws only what is unexpected (and GitHub being busy, as `githubBusy`).
 */
export async function runDriveOp(packageId: string, actor: { id: string; role: Role }, op: DriveOp): Promise<DriveResult> {
  const sql = directDb();
  if (!sql) return no("That can't be done right now; try again in a few minutes.");
  // An earlier change to the course's files still on its way lands first, so the plan is made on the course as it will be.
  if (op?.op !== "delete" || op.check !== true) await earlierLanded(packageId, 12_000);
  const course = await driveCourse(packageId);
  if (!course) return no("This course can't be reached right now; try again in a few minutes.");
  const place = course.places.get(String(op?.place ?? ""));
  if (!place) return no("That place isn't in this course (any more). Reload the page.");
  const tree: DriveTree = course.tree;
  const role = actor.role;
  const isPrivate = (p: string) => p.startsWith("private/");

  // The plan, made here at the newest version.
  let to: LabeledPlace = place;
  let plan;
  let crossing: ReturnType<typeof driveCrossing> = null;
  let targetFolder = place.root;
  if (op.op === "move") {
    const target = course.places.get(String(op.to?.place ?? ""));
    if (!target) return no("That place isn't in this course (any more). Reload the page.");
    to = target;
    crossing = driveCrossing(place, to);
    plan = planDriveMove({ tree, from: place, to, items: cleanItems(op.items), folder: String(op.to?.folder ?? "") });
    const t = driveTargetFolder(to, tree, String(op.to?.folder ?? ""));
    targetFolder = t.ok ? t.folder : to.root;
  } else if (op.op === "rename") {
    const [item] = cleanItems([op.item]);
    if (!item) return no("Choose one file or folder to rename.");
    plan = planDriveRename({ tree, place, item, name: String(op.name ?? "") });
  } else if (op.op === "delete") {
    plan = planDriveDelete({ tree, place, items: cleanItems(op.items) });
  } else return no("That can't be done here.");
  if (!plan.ok) return no(plan.message);
  // A folder deleted here never takes pages with it (they are Pages', listed there): said, nothing deleted.
  const pagesIn = plan.deletes.filter((d) => kindOfPath(d.path)).map((d) => d.path);
  if (pagesIn.length) return no(`That folder also holds ${pagesIn.length === 1 ? "a page" : "pages"} (${pagesList(pagesIn.map((p) => `“${pageName(p)}”`))}), listed under Pages. Move or delete ${pagesIn.length === 1 ? "it" : "them"} there first; nothing was deleted.`);

  // Who may: what leaves or changes in Private is the owner's or deputy's (as every private delete, V5); everything
  // else as the course's own rules for each place say (the committer checks again).
  const sources = [...plan.moves.map((m) => m.from), ...plan.deletes.map((d) => d.path)];
  if (sources.some(isPrivate) && !can(role, "delete.private")) return no(op.op === "delete" ? "Only the owner or deputy deletes private files." : "Only the owner or deputy moves or renames private files.");
  if (plan.moves.some((m) => isPrivate(m.to)) && !can(role, "edit.private")) return no("Only the people working on this course's private part put files there.");
  const notAllowed = [...sources, ...plan.moves.map((m) => m.to)].find((p) => !canWritePath(role, p));
  if (notAllowed) return no(`You can't change files in ${place.key === to.key ? place.label : `${place.label} or ${to.label}`}.`);

  // The pages that link to these files (D5): every page's links, each version read once.
  const shaTree = new Map([...course.tree].map(([p, f]) => [p, f.sha]));
  const links = plan.moves.length || plan.deletes.length ? await othersLinks(course.read, shaTree, "") : new Map<string, Set<string> | null>();
  const decision = linkDecision({ moves: plan.moves, deletes: plan.deletes.map((d) => d.path), links, intoPrivate: crossing === "to-private", mayWrite: (p) => canWritePath(role, p) });
  const named = (ps: string[]) => pagesList(ps.map((p) => `“${pageName(p)}”`));
  if (decision.usedByDeleted.length) return no(`${decision.usedByDeleted.length === 1 ? "A page uses" : "Pages use"} ${plan.files === 1 ? "it" : "some of them"}: ${named(decision.usedByDeleted)}. Take ${plan.files === 1 ? "it" : "them"} out of ${decision.usedByDeleted.length === 1 ? "that page" : "those pages"} first; nothing was deleted.`);
  if (decision.publicLinkers.length) return no(`Public pages use ${plan.files === 1 ? "it" : "some of them"}: ${named(decision.publicLinkers)}. ${plan.files === 1 ? "It" : "They"} can't go into Private while they do (those links would stop working on the website); take ${plan.files === 1 ? "it" : "them"} out of those pages first. Nothing was moved.`);
  if (decision.notYours.length) return no(`Pages you can't change use ${plan.files === 1 ? "it" : "some of them"}: ${named(decision.notYours)}. Ask the owner or deputy to move ${plan.files === 1 ? "it" : "them"}. Nothing was moved.`);
  // Asked before the confirm dialog (D5): it may be deleted; nothing is queued.
  if (op.op === "delete" && op.check === true) return { ok: true, message: "" };

  // Between Private and a public place: asked first, naming what changes (D6), once nothing refuses it.
  if (op.op === "move" && crossing && op.confirmed !== true) {
    const names = plan.moves.filter((m) => !m.from.endsWith(".about.json")).map((m) => driveBaseName(m.from));
    const list = `${names.slice(0, 10).map((n) => `“${n}”`).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}`;
    const one = names.length === 1;
    const it = one ? "it" : "them";
    return {
      ok: false, message: "",
      ask: crossing === "to-public"
        ? {
          title: one ? `Make “${names[0]}” public?` : `Make ${names.length} files public?`,
          lines: [
            `Moving to ${placeFolderWords(to, targetFolder)} makes ${it} public: anyone can download ${it} from your course’s public GitHub repository once it is published${to.fixedFolders ? `, and students see ${it} on the website while ${one ? "its" : "their"} item is on` : ""}.`,
            `Will become public: ${list}.`,
            `The Publish dialog marks ${it} “came out of Private”.`,
          ],
          confirm: one ? "Move it and make it public" : "Move them and make them public",
          keep: one ? "Keep it where it is" : "Keep them where they are",
        }
        : {
          title: one ? `Make “${names[0]}” private?` : `Make ${names.length} files private?`,
          lines: [
            `Moving to ${placeFolderWords(to, targetFolder)} makes ${it} private: never published.`,
            `Will become private: ${list}.`,
            one ? "If it is on the website now, it leaves at your next Publish." : "If they are on the website now, they leave it at your next Publish.",
          ],
          confirm: one ? "Move it into Private" : "Move them into Private",
          keep: one ? "Keep it where it is" : "Keep them where they are",
        },
    };
  }

  const moved = new Map(plan.moves.map((m) => [m.from, m.to]));
  const rows: RowFile[] = [];
  // A moved page (a text page in a folder that moves) carries its own links written for its new place.
  for (const m of plan.moves) {
    let text: string | null = null;
    if (/\.md$/i.test(m.from) && fileKind(m.from) === "text") {
      const before = await course.read(m.sha);
      const after = rewriteLinksForMove(before, m.from, m.to, moved);
      if (after !== before) text = after;
    }
    rows.push({ path: m.to, baseVersion: null, text, movedFrom: m.from, baseBlob: m.sha });
  }
  // A delete goes by the version seen: a private or term file (any kind) by its blob; a text file elsewhere (a picture's
  // description) by its text's version, as Pictures & media's remove always did.
  for (const d of plan.deletes) {
    const byBlob = isPrivateFilesPath(d.path) || isTermFilePath(d.path) || (fileKind(d.path) !== null && fileKind(d.path) !== "text");
    if (byBlob) rows.push({ path: d.path, baseVersion: null, text: null, baseBlob: d.sha });
    else rows.push({ path: d.path, baseVersion: await recordDocVersion(packageId, d.path, await course.read(d.sha), course.head), text: null });
  }
  // The other pages' links follow, in the same change (D5).
  let followed = 0;
  for (const p of decision.rewrite) {
    const sha = course.tree.get(p)?.sha;
    if (!sha) continue;
    const base = await course.read(sha);
    const text = retargetLinks(base, p, moved);
    if (text === base) continue;
    rows.push({ path: p, baseVersion: await recordDocVersion(packageId, p, base, course.head), text });
    followed++;
  }

  // History's one line.
  const visible = plan.moves.filter((m) => !m.from.endsWith(".about.json"));
  const item0 = op.op === "rename" ? cleanItems([op.item])[0]! : null;
  const items = op.op === "rename" ? [item0!] : cleanItems(op.items);
  const folderItem = items.length === 1 && items[0]!.kind === "folder" ? items[0]!.path : null;
  // A folder moved on its own is named as the folder, with the name it got where its own was taken.
  const folderAs = folderItem ? plan.renamed.find((r) => r.folder && r.from === folderItem) ?? null : null;
  const parents = new Set(items.map((x) => driveParent(x.path)));
  const fromFolder = parents.size === 1 ? [...parents][0]! : null;
  const summary = op.op === "move"
    ? driveSummary({ op: "move", from: place, to, folder: targetFolder, items: items.length, files: plan.files, only: plan.files === 1 && visible[0] && !folderItem ? visible[0].from : null, links: followed, item: folderItem, as: folderAs ? folderAs.to : null, fromFolder })
    : op.op === "rename"
      ? driveSummary({ op: "rename", place, was: item0!.path, now: plan.name ?? String(op.name).normalize("NFC").replace(/[ \t]+/g, " ").trim(), folder: item0!.kind === "folder", files: plan.files, links: followed })
      : driveSummary({ op: "delete", place, files: plan.files, only: plan.files === 1 && !folderItem ? plan.deletes[0]!.path : null, folder: folderItem, fromFolder });

  const syncId = randomUUID();
  try {
    await enqueueSync(sql, { actorId: actor.id, packageId, syncId, files: rows, fromOpenEditor: false, summary });
  } catch (e) {
    if (e instanceof SyncRefused) return no(e.reason === "too many or no files" ? "That touches too many files or pages for one change; do it in parts." : `Not allowed: ${e.reason}.`);
    throw e;
  }

  // What the person is told (UI-3), and anything they should know. (The links followed are said once, in the line.)
  const notes: string[] = [];
  // A name taken there: said once (the folder moved on its own says its new name in the line already). A rename's
  // line names the name kept (its ending added back), so nothing more is said of it.
  if (folderAs) notes.push("A folder or file there already had its name; folders are never merged.");
  for (const r of plan.renamed.filter((x) => x !== folderAs).slice(0, 3)) notes.push(r.folder ? `The folder “${driveBaseName(r.from)}” is “${driveBaseName(r.to)}” there (a folder or file there already had its name; folders are never merged).` : `“${driveBaseName(r.from)}” is “${driveBaseName(r.to)}” there (a file there already had its name).`);
  // Whether a source moved (D8): read while the change lands, never after it.
  const sourcesNote = course.def?.sources && plan.moves.some((m) => isPrivate(m.from)) ? (async () => {
    let reg: string | null = null;
    try { const s = course.tree.get(course.def!.sources!.registry)?.sha; reg = s ? await course.read(s) : null; } catch { reg = null; }
    const left = sourcesMoved(registeredSourcePaths(reg) ?? [], plan.moves, course.tree.keys());
    return left.length ? `${left.length === 1 ? "It was a source" : "Some were sources"} for the assistant: use “Use as a source” again on the new place (the old one shows as missing until then).` : null;
  })() : Promise.resolve(null);
  const [out, sourceWords] = await Promise.all([landed(packageId, syncId, 15_000), sourcesNote]);
  if (sourceWords) notes.push(sourceWords);
  if (out.state === "refused") return no(`Nothing was changed: ${plainRefusal(out.why)}.`);
  const done = out.state === "done";
  let head: string;
  const landedHead = `${summary}.`;
  if (op.op === "delete") {
    head = done ? landedHead : `${summary.replace(/^Deleted/, "Deleting")}…`;
    notes.push(`Every version stays in History, where ${plan.files === 1 ? "it" : "they"} can be brought back.`);
    if (place.visibility === "public") notes.push(plan.files === 1 ? "If it is on the website now, it leaves at your next Publish." : "If they are on the website now, they leave it at your next Publish.");
  } else {
    head = done ? landedHead : `${summary.replace(/^Moved/, "Moving").replace(/^Renamed/, "Renaming")}…`;
    if (crossing === "to-public") notes.push("Public now: on the website and in the public repository from your next Publish.");
    if (crossing === "to-private") notes.push("Private now: never published; if it was on the website, it leaves at your next Publish.");
  }
  const doneWords = [landedHead, ...notes].join(" ");
  if (!done) notes.push("The list follows in a few seconds.");
  return { ok: true, pending: !done, ...(done ? {} : { syncId: syncQueueKey(syncId), done: doneWords }), message: [head, ...notes].join(" ") };
}

/**
 * What "Bring them back" says of files it left out because their very bytes are in the course now: where they are, never
 * a guess at how (2026-12-10 browser check: a file deleted and added again with the same content was called "moved or
 * renamed since"). The same place: it is there again; another name: it is there as that.
 */
export function alreadyWords(list: ReadonlyArray<{ from: string; at: string }>): string | null {
  if (!list.length) return null;
  const one = (x: { from: string; at: string }) => (x.at === x.from
    ? `“${driveBaseName(x.from)}” is in the course again already`
    : driveBaseName(x.at) === driveBaseName(x.from) ? `“${driveBaseName(x.from)}” is in the course already, in another folder`
      : `“${driveBaseName(x.from)}” is in the course already as “${driveBaseName(x.at)}”`);
  if (list.length <= 3) return `${list.map(one).join("; ")}, so ${list.length === 1 ? "it was" : "they were"} left as ${list.length === 1 ? "it is" : "they are"}.`;
  return `${list.length} of them are in the course already (the same content), so they were left as they are.`;
}

/** The course's finished changes that deleted something under `root` (newest first, at most `limit`), as queued. */
export async function deleteRows(packageId: string, root: string, limit = 300): Promise<Array<{ payload: unknown; result: unknown; at: string }>> {
  const sql = directDb();
  if (!sql) return [];
  const { rows } = await sql.query<{ payload: unknown; result: unknown; at: string }>(
    `select w.payload, w.result, w.finished_at::text as at from public.write_queue w
      where w.package_id = $1 and w.kind = 'sync' and w.status = 'done'
        and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(w.payload->'files') = 'array' then w.payload->'files' else '[]'::jsonb end) f
                     where left(f->>'path', length($2)) = $2 and coalesce(jsonb_typeof(f->'text'), 'null') = 'null' and not (f ? 'blob') and not (f ? 'movedFrom'))
      order by w.finished_at desc limit $3`, [packageId, `${root}/`, limit]).catch(() => ({ rows: [] as Array<{ payload: unknown; result: unknown; at: string }> }));
  return rows;
}

/**
 * The drive deletes among some of the course's commits (History's lines): commit → the files it deleted in a drive
 * place, for "Bring them back". Only Alembic's own finished changes; never a page.
 */
export async function driveDeletesByCommit(packageId: string, commits: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const sql = directDb();
  if (!sql || !commits.length) return out;
  const { rows } = await sql.query<{ sha: string; payload: unknown; result: unknown }>(
    `select x.sha, w.payload, w.result from public.write_queue w
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(w.result->'commits') = 'array' then w.result->'commits' else '[]'::jsonb end) x(sha)
      where w.package_id = $1 and w.kind = 'sync' and w.status = 'done' and x.sha = any($2::text[])`, [packageId, [...commits]]).catch(() => ({ rows: [] as Array<{ sha: string; payload: unknown; result: unknown }> }));
  for (const r of rows) {
    const paths = deletesOfRow(r.payload, r.result).map((d) => d.path).filter((p) => !kindOfPath(p) && !p.endsWith(".about.json") && (p.startsWith("private/") ? isPrivateFilesPath(p) || p.startsWith("private/instructor/figures/") : true));
    if (paths.length) out.set(r.sha, paths);
  }
  return out;
}

/**
 * "Bring them back" (History's line of a drive delete): every file that change deleted, back in its folder, as ONE
 * restore (each the blob it had just before, `restoreOf` its parent commit; a name taken now: "name (2)" by
 * `restoreFrom`, which the committer allows only in the same folder and of the same kind). A file whose bytes are in the
 * course now (brought back already, or moved or renamed since) is never made twice. Who may: whoever may change files
 * there (each path, as any restore; the committer checks again).
 */
export async function bringBack(packageId: string, actor: { id: string; role: Role }, commit: string): Promise<DriveResult> {
  const sql = directDb();
  if (!sql || !/^[0-9a-f]{40}$/.test(commit)) return no("That change can't be found.");
  const paths = (await driveDeletesByCommit(packageId, [commit])).get(commit);
  if (!paths?.length) return no("That change deleted no files that can be brought back here.");
  const c = await courseRepo(packageId);
  if (!c) return no("This course can't be reached right now; try again in a few minutes.");
  const coords = { owner: c.owner, repo: c.name };
  await earlierLanded(packageId, 12_000);
  const [log, head] = await Promise.all([c.client.listCommits(coords, { sha: commit, perPage: 2 }), freshHead(packageId, c)]);
  const parent = log[0]?.sha === commit ? log[1]?.sha : undefined;
  if (!parent) return no("The version before that change can't be read; nothing was brought back.");
  const [before, now] = await Promise.all([c.client.listTreeEntries(coords, parent), c.client.listTreeEntries(coords, head)]);
  const was = new Map(before.entries.filter((e) => e.type === "blob").map((e) => [e.path, e]));
  const deleted = [...paths, ...paths.map((p) => `${p}.about.json`)].flatMap((p) => { const e = was.get(p); return e ? [{ path: p, sha: e.sha, size: typeof e.size === "number" ? e.size : null }] : []; });
  const tree = new Map(now.entries.filter((e) => e.type === "blob").map((e) => [e.path, { sha: e.sha, size: typeof e.size === "number" ? e.size : null }]));
  const plan = planDriveBringBack({ deleted, tree, isPage: (p) => !!kindOfPath(p) });
  if (!plan.ok) return no(plan.message);
  const notYours = plan.files.find((f) => !canWritePath(actor.role, f.path) || (f.path.startsWith("private/") && !can(actor.role, "edit.private")));
  if (notYours) return no(`You can't change files in that place, so nothing was brought back.`);
  const limit = await privateFileLimitBytes(sql);
  const big = plan.files.find((f) => (f.size ?? 0) > (isPrivateFilesPath(f.path) ? limit : isTermFilePath(f.path) ? TERM_FILE_MAX_BYTES : MAX_UPLOAD_BYTES));
  if (big) return no(`“${driveBaseName(big.path)}” is larger than a file there may be now; nothing was brought back.`);
  const rows: RowFile[] = [];
  for (const f of plan.files) {
    const byBlob = isPrivateFilesPath(f.path) || isTermFilePath(f.path) || (fileKind(f.path) !== null && fileKind(f.path) !== "text");
    if (byBlob) rows.push({ path: f.path, baseVersion: null, text: null, blob: { sha: f.sha, size: f.size ?? 0 }, baseBlob: null, restoreOf: parent, ...(f.from !== f.path ? { restoreFrom: f.from } : {}) });
    else rows.push({ path: f.path, baseVersion: null, text: Buffer.from(await c.client.getBlob(coords, f.sha)).toString("utf8") });
  }
  const shown = plan.files.filter((f) => !f.path.endsWith(".about.json"));
  const summary = shown.length === 1 ? `Brought back “${driveBaseName(shown[0]!.from)}”` : `Brought back ${shown.length} deleted files`;
  const id = randomUUID();
  try {
    await new SqlQueueStore(sql).insert({ packageId, kind: "restore", idem: id, actorId: actor.id, payload: { files: rows, fromOpenEditor: false, summary } });
  } catch {
    return no("That couldn't be done just now; nothing changed. Please try again.");
  }
  const notes: string[] = [];
  for (const r of plan.renamed.slice(0, 3)) notes.push(`“${driveBaseName(r.from)}” is back as “${driveBaseName(r.to)}” (a file there has its name now).`);
  const kept = alreadyWords(plan.alreadyAs);
  if (kept) notes.push(kept);
  return { ok: true, pending: true, syncId: `restore:${id}`, message: [`Bringing back ${shown.length === 1 ? `“${driveBaseName(shown[0]!.from)}”` : `${shown.length} files`}…`, ...notes].join(" ") };
}
