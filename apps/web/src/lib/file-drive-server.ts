import "server-only";
/**
 * The file drive on the server (docs/specs/v3/file-drive-v3.md): the course read at its newest version, the plan made
 * again there (never what the page sent), the pages whose links follow (D5), the question between Private and a public
 * place (D6), and ONE queued change through the one write path (D1): moves by blob (`movedFrom` + the version seen),
 * deletes by the version seen, and the linking pages' rewritten text, with one History line.
 */
import { randomUUID } from "node:crypto";
import {
  can, canWritePath, driveBaseName, driveCrossing, driveTargetFolder, fileKind, isPrivateFilesPath, isTermFilePath, planDriveDelete, planDriveMove, planDriveRename,
  registeredSourcePaths, SITE_TYPES, siteTypeKeyOf, siteTypeOf, type DriveItem, type DriveTree, type Role, type SiteType,
} from "@alembic/package-contract";
import { enqueueSync, pageName, privateFileLimitBytes, syncQueueKey, SyncRefused, type RowFile } from "@alembic/package-ops";
import { courseRepo, freshHead, recordDocVersion } from "./course-v3";
import { directDb } from "./db";
import { githubBusy } from "./github-busy";
import { othersLinks } from "./page-move-server";
import { kindOfPath } from "./orz-editor/kit";
import { retargetLinks, rewriteLinksForMove } from "./page-move";
import { drivePlaces, driveSummary, folderWords, linkDecision, pagesList, sourcesMoved, type LabeledPlace } from "./file-drive-plan";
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

/** Wait (up to `ms`) for a queued change to land: "done", "refused" (with why) or "waiting". */
async function landed(packageId: string, syncId: string, ms: number): Promise<{ state: "done" | "refused" | "waiting"; why?: string }> {
  const sql = directDb();
  if (!sql) return { state: "waiting" };
  for (let waited = 0; waited < ms; waited += 700) {
    await new Promise((r) => setTimeout(r, 700));
    const { rows } = await sql.query<{ status: string; last_error: string | null }>(`select status, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
    const st = rows[0]?.status;
    if (st === "done") return { state: "done" };
    if (st === "failed" || st === "refused" || st === "bounced") return { state: "refused", ...(rows[0]?.last_error ? { why: rows[0].last_error } : {}) };
  }
  return { state: "waiting" };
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

  // Between Private and a public place: asked first, naming what changes (D6), once nothing refuses it.
  if (op.op === "move" && crossing && op.confirmed !== true) {
    const names = plan.moves.filter((m) => !m.from.endsWith(".about.json")).map((m) => driveBaseName(m.from));
    const list = `${names.slice(0, 10).map((n) => `“${n}”`).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}`;
    return {
      ok: false, message: "",
      ask: crossing === "to-public"
        ? {
          title: names.length === 1 ? `Make “${names[0]}” public?` : `Make ${names.length} files public?`,
          lines: [
            `Moving to ${folderWords(to, targetFolder)} makes ${names.length === 1 ? "it" : "them"} public: anyone can download ${names.length === 1 ? "it" : "them"} from your course’s public GitHub repository once it is published${to.fixedFolders ? ", and students see them on the website while their item is on" : ""}.`,
            `Public now: ${list}.`,
            "The Publish dialog marks them “came out of Private”.",
          ],
          confirm: names.length === 1 ? "Move it and make it public" : "Move them and make them public",
        }
        : {
          title: names.length === 1 ? `Make “${names[0]}” private?` : `Make ${names.length} files private?`,
          lines: [
            `Moving to ${folderWords(to, targetFolder)} makes ${names.length === 1 ? "it" : "them"} private: never published.`,
            `Private now: ${list}.`,
            "If they are on the website now, they leave it at your next Publish.",
          ],
          confirm: names.length === 1 ? "Move it into Private" : "Move them into Private",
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
  const summary = op.op === "move"
    ? driveSummary({ op: "move", from: place, to, folder: targetFolder, items: items.length, files: plan.files, only: plan.files === 1 && visible[0] ? visible[0].from : null, links: followed })
    : op.op === "rename"
      ? driveSummary({ op: "rename", place, was: item0!.path, now: String(op.name).normalize("NFC").replace(/[ \t]+/g, " ").trim(), folder: item0!.kind === "folder", files: plan.files, links: followed })
      : driveSummary({ op: "delete", place, files: plan.files, only: plan.files === 1 && !folderItem ? plan.deletes[0]!.path : null, folder: folderItem });

  const syncId = randomUUID();
  try {
    await enqueueSync(sql, { actorId: actor.id, packageId, syncId, files: rows, fromOpenEditor: false, summary });
  } catch (e) {
    if (e instanceof SyncRefused) return no(e.reason === "too many or no files" ? "That touches too many files or pages for one change; do it in parts." : `Not allowed: ${e.reason}.`);
    throw e;
  }

  // What the person is told (UI-3), and anything they should know.
  const notes: string[] = [];
  for (const r of plan.renamed.slice(0, 3)) notes.push(`“${driveBaseName(r.from)}” is “${driveBaseName(r.to)}” there (a file there already had its name).`);
  if (followed) notes.push(`Links to ${plan.files === 1 ? "it" : "them"} were updated in ${followed === 1 ? "1 page" : `${followed} pages`}.`);
  if (course.def?.sources && plan.moves.length) {
    let reg: string | null = null;
    try { const s = course.tree.get(course.def.sources.registry)?.sha; reg = s ? await course.read(s) : null; } catch { reg = null; }
    const left = sourcesMoved(registeredSourcePaths(reg) ?? [], plan.moves, course.tree.keys());
    if (left.length) notes.push(`${left.length === 1 ? "It was a source" : "Some were sources"} for the assistant: use “Use as a source” again on the new place (the old one shows as missing until then).`);
  }
  const out = await landed(packageId, syncId, 15_000);
  if (out.state === "refused") return no(`Nothing was changed: ${out.why ?? "the course didn't take it"}.`);
  const done = out.state === "done";
  let head: string;
  if (op.op === "delete") {
    head = done ? `${summary}.` : `${summary.replace(/^Deleted/, "Deleting")}…`;
    notes.push(`Every version stays in History, where ${plan.files === 1 ? "it" : "they"} can be brought back.`);
    if (place.visibility === "public") notes.push("If it is on the website now, it leaves at your next Publish.");
  } else {
    head = done ? `${summary}.` : `${summary.replace(/^Moved/, "Moving").replace(/^Renamed/, "Renaming")}…`;
    if (crossing === "to-public") notes.push("Public now: on the website and in the public repository from your next Publish.");
    if (crossing === "to-private") notes.push("Private now: never published; if it was on the website, it leaves at your next Publish.");
  }
  if (!done) notes.push("The list follows in a few seconds.");
  return { ok: true, pending: !done, message: [head, ...notes].join(" ") };
}
