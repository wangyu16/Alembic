/**
 * Door C on the worker (B1; queue-and-jobs-v3 §4): process recorded GitHub
 * pushes to course working repos.
 * - Alembic's own commits (recorded planned/committed SHAs) are skipped.
 * - Forbidden content (links, submodules, Alembic's files, source records,
 *   Coursewerk records, unclassifiable paths) is undone by ONE system row per
 *   head, `undo:<head>`, priority 1, restoring the state before the push.
 * - Ordinary edits are recorded as the new versions (merge bases for later
 *   syncs) and raise an "Edited elsewhere" item naming the pusher.
 * - `.github/` changes raise an informational item only.
 * - Every push to `main` is judged only by the course's line (line_head, the
 *   accepted current version; door-c-v3 §2, G5 r3): is the line in the new
 *   head's history? Yes: an ordinary push (checked as above), and the line moves
 *   to it. No: a rewrite, handled exactly once: the course as it was is kept as
 *   a snapshot and written forward again by one row over the new head (§4
 *   force-push restore), or, when that can't be done, reported and the new head
 *   taken as the line.
 * - Pushes to the PUBLIC repo (door-c-v3 §3): a private-space file there is a
 *   leak (Publish stops, website builds wait, the owner gets the steps); Alembic
 *   removes it from every branch's current version at once (owner decision
 *   O-DC1: a new commit, never a history rewrite; the only write to the public
 *   repo besides Publish); a person's edits to public folders are reported
 *   (Publish brings them in).
 * - The catch-up sweep (door-c-v3 §4) records pushes no webhook reported as
 *   events this same code handles.
 */
import { createHash } from "node:crypto";
import { CompareIncompleteError, getAppBotLogin, GitHubClient, GitHubError, HeadMovedError, installationTokenSource, MoveOverturnedError, removePrivateFiles, treeReader, type RepoCoords } from "@alembic/github-bridge";
import { editActionForPath } from "@alembic/package-contract";
import { pageName, classifyOutside, classifyPushedContent, mapLimit, outsideCommits, privateFileLimitBytes, READ_CONCURRENCY, recordLandedVersion, SqlQueueStore, undoKey, WAITING_FOR_DOOR_C, type PushedFile, type RowFile, type SqlClient } from "@alembic/package-ops";
import { fileKind, inPrivateSpace, isPrivateFilesPath, MB, isProjectable, isSvgPath, licenceFileNames, MAX_UPLOAD_BYTES, privateSpaceFolders, profileFor, siteTypeKeyOf, SITE_TYPES } from "@alembic/package-contract";

/** At most this many pushed files are fetched to check per push (the rest are checked again at Publish). */
const MAX_PUSH_CHECKS = 50;
/** A push that fails this many times is set aside (marked processed with its error) instead of blocking the line. */
export const MAX_EVENT_ATTEMPTS = 10;

/** What Door C asks of GitHub (a fake in tests). */
export type DoorCClient = Pick<GitHubClient,
  "compareCommits" | "listTreeEntries" | "getFileAtRef" | "getBlob" | "getTreeArchive" | "isAncestor" | "getRefSha" | "listCommits" | "createTag" | "listBranchActivity" | "listBranches" | "listTags" | "getCommitFiles" | "commitChain">;

export interface DoorCConfig {
  sql: SqlClient; appId: string; privateKey: string; log?: (m: string) => void;
  /** The App's own push login (`<slug>[bot]`); asked of GitHub once when not given. */
  appBotLogin?: string;
  /** A client for the course's repos (tests pass a fake); by default the owner's installation, scoped to them. */
  clientFor?: (installationId: number, repositories: string[]) => DoorCClient;
  /** The clock (tests). */
  now?: () => Date;
}

function clientOf(cfg: DoorCConfig, installationId: number, repositories: string[]): DoorCClient {
  return cfg.clientFor?.(installationId, repositories)
    ?? new GitHubClient(installationTokenSource({ appId: cfg.appId, privateKey: cfg.privateKey, installationId, repositories }));
}

let botLogin: Promise<string | null> | null = null;
/** The App's own push login, asked once per process (null when GitHub can't say now: asked again next time). */
async function appBot(cfg: DoorCConfig): Promise<string | null> {
  if (cfg.appBotLogin) return cfg.appBotLogin;
  botLogin ??= getAppBotLogin({ appId: cfg.appId, privateKey: cfg.privateKey }).catch(() => { botLogin = null; return null; });
  return botLogin;
}

/**
 * A push the App itself made (blind round A M5): only Alembic holds its installation tokens, so whatever such a push
 * holds is Alembic's own (a course's first version, an adaptation, a commit whose record came later), never "changed
 * outside Alembic". Pushes by anyone else are checked as before.
 */
export function pushedByAlembic(pusher: string | null | undefined, bot: string | null): boolean {
  return !!pusher && !!bot && pusher.toLowerCase() === bot.toLowerCase();
}

const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const TEXT = /\.(md|json|txt|ya?ml|csv|bib|tex)$/i;
const ZERO = /^0{40}$/;
/** In a sweep event's commit list: the listing was cut short (not every commit of the push is known). */
const INCOMPLETE = "(more)";

interface Ev {
  delivery_id: string; repo_full_name: string | null; ref: string | null; before_sha: string | null; after_sha: string | null; forced: boolean;
  pusher_login: string | null; commit_ids: string[]; received_at: string; source: "webhook" | "sweep";
}

async function done(sql: SqlClient, id: string) {
  await sql.query(`update public.github_events set processed_at = now() where delivery_id = $1`, [id]);
}

/** First wait after a removal had to wait (O-DC1 audit L6): doubles each time, at most REMOVAL_WAIT_MAX_S. */
export const REMOVAL_WAIT_FIRST_S = 60;
export const REMOVAL_WAIT_MAX_S = 3600;

/** A push whose leak removal waits: tried again after min(2^n × 1 min, 1 h) (n = its earlier waits), no try used up. */
async function removalWait(sql: SqlClient, id: string, msg: string) {
  await sql.query(
    `update public.github_events set last_error = $2, removal_waits = removal_waits + 1,
            not_before = now() + make_interval(secs => least($3::float8 * power(2, least(removal_waits, 20)), $4::float8))
      where delivery_id = $1`,
    [id, msg, REMOVAL_WAIT_FIRST_S, REMOVAL_WAIT_MAX_S]);
}

export async function doorCPass(cfg: DoorCConfig): Promise<number> {
  const { sql } = cfg;
  // Non-push events need nothing yet.
  await sql.query(`update public.github_events set processed_at = now() where processed_at is null and event <> 'push'`);
  const { rows } = await sql.query<Ev>(
    `select delivery_id, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids, received_at::text as received_at, source
       from public.github_events where processed_at is null and event = 'push' and (not_before is null or not_before <= now())
      order by attempts, received_at limit 20`);
  let n = 0;
  // A repo whose leak removal had to wait this pass (O-DC1 audit L6): its other pushes in the batch wait with it, so one
  // course can't hold Door C's batch by waiting again and again.
  const removalWaiting = new Set<string>();
  for (const ev of rows) {
    if (ev.repo_full_name && removalWaiting.has(ev.repo_full_name)) { await removalWait(sql, ev.delivery_id, "waiting for this course's removal"); continue; }
    try {
      if (await handlePush(cfg, ev)) await recordSeen(sql, ev);
      await done(sql, ev.delivery_id);
      n++;
    } catch (e) {
      // Tried again next pass, behind the others (audit r2 L6). A GitHub outage or rate limit isn't the push's
      // fault and never counts (audit r3 MEDIUM-2); a push that fails MAX_EVENT_ATTEMPTS times for its own reasons
      // is set aside, and the course is told: what it changed wasn't checked.
      const msg = (e as Error).message.slice(0, 500);
      cfg.log?.(`door C ${ev.delivery_id}: ${msg}`);
      // A change being saved for the course (notWhileRecording) is a wait, not a failure (G5 r1 H1c).
      if (e instanceof RemovalPending) {
        // Backed off (min(2^n min, 1 h)), not counted against the push.
        if (ev.repo_full_name) removalWaiting.add(ev.repo_full_name);
        await removalWait(sql, ev.delivery_id, msg).catch(() => {});
        continue;
      }
      const transient = e instanceof RecordingInProgress || e instanceof LineMoved || (e instanceof GitHubError && (e.rateLimited || e.status >= 500)) || (e instanceof TypeError && /fetch|network/i.test(e.message));
      const { rows: after } = await sql.query<{ attempts: number }>(
        `update public.github_events set attempts = attempts + $4, last_error = $2,
                processed_at = case when attempts + $4 >= $3 then now() else null end where delivery_id = $1 returning attempts`,
        [ev.delivery_id, msg, MAX_EVENT_ATTEMPTS, transient ? 0 : 1]).catch(() => ({ rows: [] as Array<{ attempts: number }> }));
      if (!transient && (after[0]?.attempts ?? 0) >= MAX_EVENT_ATTEMPTS) {
        // A rewrite set aside is never released silently (G5 r2 M-A): the owner is told the latest versions were
        // replaced, naming the lost version whenever a rewrite was found (G5 r3 L-4).
        const { doorCLost: lost, doorCLine: line } = e as { doorCLost?: string; doorCLine?: string | null };
        await setAside(cfg, ev, msg, ev.forced || lost !== undefined ? { lost: lost ?? null } : null).catch(() => {});
        // Set aside, the push is taken as the line (the owner was told), so saves don't wait on it for ever (§2).
        await acceptSetAside(cfg, ev, line).catch(() => {});
        await recordSeen(sql, ev).catch(() => {});
      }
    }
  }
  return n;
}

/**
 * Handles one push; true when its head is to be recorded as the latest seen (a push to `main` that was checked).
 * False when it was already covered, or not checked here (never recorded unchecked: G5 r1 L2).
 */
async function handlePush(cfg: DoorCConfig, ev: Ev): Promise<boolean> {
  const { sql } = cfg;
  if (!ev.repo_full_name || !ev.ref || !ev.after_sha || !ev.before_sha) return false;
  const [owner, name] = ev.repo_full_name.split("/");
  const course = await courseOfRepo(sql, owner!, name!);
  if (!course) return false; // not a course's repo
  const coords: RepoCoords = { owner: owner!, repo: name! };
  if (ZERO.test(ev.after_sha)) {
    // A deleted branch or tag holds nothing new; deleting one of the public copy may be what ends a leak (G5 r2 L-D).
    if (!course.working && /^refs\/(heads|tags)\//.test(ev.ref)) {
      const was = await openLeakOf(sql, course.id);
      if (was) await closeLeakIfClear(cfg, course.id, clientOf(cfg, Number(course.installation_id), [name!]), coords, was, ev, false);
    }
    return false;
  }
  const main = ev.ref === "refs/heads/main";
  const ours = pushedByAlembic(ev.pusher_login, await appBot(cfg));
  if (!course.working) {
    // Every branch and tag of the public copy is watched for private files (G5 r1 M6); only `main` is recorded.
    if (!/^refs\/(heads|tags)\//.test(ev.ref)) return false;
    await handlePublicPush(cfg, course.id, clientOf(cfg, Number(course.installation_id), [name!]), coords, ev, ours, main);
    return main;
  }
  // The working repo: only `main` is the course. A branch's first push (nothing before it) is not checked here, so its
  // head is not recorded either (the sweep's baseline takes the head when it next looks).
  if (!main || ZERO.test(ev.before_sha)) return false;
  let line: string | null | undefined;
  try {
    await handleWorkingPush(cfg, course.id, clientOf(cfg, Number(course.installation_id), [name!]), coords, ev, ours, (l) => { line = l; });
  } catch (e) {
    // What the push was judged against, for setting it aside (the line it moves from).
    if (e && typeof e === "object" && line !== undefined) (e as { doorCLine?: string | null }).doorCLine = line;
    throw e;
  }
  return false;
}

/** The line moved while a push was being judged: it is judged again against the new line (a wait, not a failure). */
export class LineMoved extends Error {
  constructor() {
    super("the course's accepted version moved meanwhile; checking the push again");
    this.name = "LineMoved";
  }
}

/** Move the line by compare-and-set; lost: the push is judged again. */
async function moveLineTo(sql: SqlClient, packageId: string, from: string | null, to: string): Promise<void> {
  if (!(await new SqlQueueStore(sql).advanceLine(packageId, from, to))) throw new LineMoved();
}

/**
 * A push to the working repo's `main` (door-c-v3 §2, G5 r3): judged only by "is the course's line in the history of
 * the new head?". The line is line_head; with none yet (the first look), Alembic's newest finished commit, unless a
 * rewrite was reported after it (the deploy rule, `firstLookBase`).
 * - Yes: an ordinary push: checked (forbidden content undone, Edited elsewhere), then the line is its head (or, when
 *   something is undone, the undo's commit: the undo row writes over the head and moves the line).
 * - The head already in the line (a late or repeated event): nothing.
 * - No: a rewrite, handled once (`onRewrite`): the version at the line is kept and put back, or reported and the
 *   new head taken as the line.
 */
async function handleWorkingPush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, ours: boolean, judged: (line: string | null) => void): Promise<void> {
  const { sql } = cfg;
  const after = ev.after_sha!;
  const kept = await new SqlQueueStore(sql).line(packageId);
  if (!kept) return; // before migration 0094: no line kept
  let line = kept.head;
  judged(line);
  const isAnc = (a: string, b: string) => client.isAncestor(coords, a, b);
  if (ours) {
    if (line === after) return; // the line already
    // Alembic's own push: the committer moves the line itself; one it couldn't (a crash between its move and that, or
    // a failed write of the line) is taken into the line here (G5 r4 M1), unless the line is already a newer own commit
    // (no call then).
    if (line && !(await ownNewer(sql, packageId, line, after)) && (await isAnc(line, after))) await moveLineTo(sql, packageId, line, after);
    return;
  }
  // No skip by head for a late webhook (G5 r5 L-B): the line rule below (a head in the line's history, GitHub's head
  // read) tells a late event from `main` set back.
  // The line lags Alembic's own commit (G5 r4 M1: a crash between the committer's move and its line write): the push's
  // own before is Alembic's, on top of the line, so it is taken into the line first and the push judged from there
  // (Alembic's own write is never undone, nor blamed on the next pusher). Only when before isn't the line (rare).
  // Before "the head is the line" (G5 r5 L-C): `main` set back from Alembic's lagging commit to the line drops it.
  const before = ev.before_sha;
  if (line && before && before !== line && before !== after && !ZERO.test(before) && (await knownShas(sql, packageId)).has(before) && (await isAnc(line, before))) {
    await moveLineTo(sql, packageId, line, before);
    line = before;
    judged(line);
  }
  if (line === after) return; // the line already (a push judged before)
  const base = line ?? (await firstLookBase(sql, packageId, await newestOwn(sql, client, coords, packageId)));
  if (!base || base === after || (await isAnc(base, after))) {
    // Ordinary: what changed since the line (all of it, also pushes whose events come later or were lost).
    const outside = outsideCommits(ev.commit_ids, await knownShas(sql, packageId));
    const undone = outside.length > 0 && (await checkPush(cfg, packageId, client, coords, ev, line ?? ev.before_sha!, line));
    if (!undone) await moveLineTo(sql, packageId, line, after);
    return;
  }
  // The head is in the line's history: a late or repeated event, or `main` set back to an older version (G5 r4 H1: a
  // rewrite like any other). GitHub's head says which (one call, only on this rare path).
  if (line && (await isAnc(after, line)) && (await client.getRefSha(coords, "heads/main")) !== after) return;
  try {
    await onRewrite(cfg, packageId, client, coords, ev, base, line);
  } catch (e) {
    // What the rewrite dropped, for the item if the push is set aside (G5 r2 M-A, r3 L-4).
    if (e && typeof e === "object") (e as { doorCLost?: string }).doorCLost = base;
    throw e;
  }
}

/**
 * Is the line `line` a commit of a row Alembic finished after (or with) the one that wrote `sha`? Then the committer
 * moved the line past `sha` and an own push's late webhook needs nothing (no GitHub call).
 */
/**
 * The course's own type's Alembic-written files (its licence files and server-only notes), from its projected settings
 * (none recorded: the default type). A type this Alembic doesn't carry: null (every changed file is looked at, and
 * the content check undoes them: extension-seams-v3 §6).
 */
/**
 * The course's recorded type (null: none recorded) and its own files (licence files, Alembic's notes), or null files
 * for a type this Alembic doesn't carry. The type is also what the content check judges by (audit round 1 M1).
 */
async function ownFilesOf(sql: SqlClient, packageId: string): Promise<{ type: string | null; own: { has(path: string): boolean } | null }> {
  const { rows } = await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [packageId]);
  const type = rows[0]?.type ?? null;
  const key = siteTypeKeyOf({ type });
  if (!SITE_TYPES.has(key)) return { type, own: null };
  const licence = licenceFileNames(key);
  const serverOnly = profileFor({ type: key }).serverOnlyFiles;
  return { type, own: { has: (p) => licence.has(p) || serverOnly.includes(p) } };
}

async function ownNewer(sql: SqlClient, packageId: string, line: string, sha: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(
    `with l as (select seq from public.write_queue where package_id = $1 and status = 'done' and jsonb_typeof(result->'commits') = 'array' and result->'commits' ? $2),
          s as (select seq from public.write_queue where package_id = $1 and status = 'done' and jsonb_typeof(result->'commits') = 'array' and result->'commits' ? $3)
     select count(*)::int as n from l, s where l.seq >= s.seq`, [packageId, line, sha]);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Alembic's newest commit on the branch, for the first look (G5 r4 L3): the newest finished row's, unless that row
 * was recovered late after a row that committed on top of it; then the one of the two that descends from the other
 * (one call, only then).
 */
async function newestOwn(sql: SqlClient, client: DoorCClient, coords: RepoCoords, packageId: string): Promise<string | null> {
  const own = await new SqlQueueStore(sql).lastOwnCommits(packageId);
  if (own.length < 2) return own[0] ?? null;
  return (await client.isAncestor(coords, own[0]!, own[1]!)) ? own[1]! : own[0]!;
}

/**
 * What a push is judged against when the course has no line yet (door-c-v3 §2, the first look and the deploy rule):
 * Alembic's newest finished commit, a rewrite of which must not pass silently. None, or a rewrite of it already
 * reported (an interrupting `force:` item raised after that commit finished, as the Door C before the line raised
 * them): nothing, and the head is taken as the line.
 */
async function firstLookBase(sql: SqlClient, packageId: string, own: string | null): Promise<string | null> {
  if (!own) return null;
  const { rows } = await sql.query<{ reported: boolean }>(
    `select exists (select 1 from public.needs_you n where n.package_id = $1 and n.dedupe_key like 'force:%'
        and n.created_at >= coalesce((select max(q.finished_at) from public.write_queue q where q.package_id = $1 and q.status = 'done'
                                        and (q.result->'commits'->>-1) is not null), '-infinity'::timestamptz)) as reported`, [packageId]);
  return rows[0]?.reported ? null : own;
}

/**
 * The ordinary Door C check of what a push changed, against `before` (contract v3 §13.6, queue §4). True when
 * something was undone: one row `undo:<key>` writes over the head (`over`), judged against the line `line` (recorded in
 * the row: G5 r5), and its commit becomes the line.
 */
async function checkPush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, before: string, line: string | null,
  changedAlready?: Array<{ path: string; status: "added" | "modified" | "removed" }>): Promise<boolean> {
  const { sql } = cfg;
  const course = { id: packageId };
  const changed = changedAlready ?? (await changedBetween(client, coords, before, ev.after_sha!));
  if (changed.length === 0) return false;
  const { entries, truncated: afterTruncated } = await client.listTreeEntries(coords, ev.after_sha!);
  const modeOf = new Map(entries.map((e) => [e.path, e.type === "commit" ? "160000" : e.mode]));
  const verdict = classifyOutside(changed.map((c) => ({ path: c.path, mode: c.status === "removed" ? null : (modeOf.get(c.path) ?? "100644") })));
  const who = pusherName(ev.pusher_login);

  let regenerate: { license: string; owner: string } | null = null;
  let dropStatus: { paths: string[]; owner: string } | null = null;
  // Second stage, by content (contract v3 §13.6): fetch only what the rules look at.
  const shaOf = new Map(entries.map((e) => [e.path, e.sha]));
  const sizeOf = new Map(entries.map((e) => [e.path, (e as { size?: number }).size ?? 0]));
  const { type: courseType, own } = await ownFilesOf(sql, packageId);
  const relevant = changed.filter((c) => verdict.edits.includes(c.path) && (
    !own || c.path === "alembic.json" || own.has(c.path) ||
    c.status === "removed" || // any deleted file: a chapter part is restored, a status is dropped (round 1 audit M1)
    isPrivateFilesPath(c.path) || isSvgPath(c.path) || fileKind(c.path) !== "text"));
  if (relevant.length) {
    const needManifest = relevant.some((c) => c.path === "alembic.json" || c.status === "removed");
    const [mBefore, mAfter] = needManifest
      ? await Promise.all([client.getFileAtRef(coords, "alembic.json", before), client.getFileAtRef(coords, "alembic.json", ev.after_sha!)])
      : [null, null];
    // Bounded (round 1 audit M5): a pushed file over the course limit is undone unread, and at most
    // MAX_PUSH_CHECKS files are fetched per push; the rest are checked again at Publish.
    const tooBig: string[] = [];
    const privateTooBig: string[] = [];
    let fetched = 0;
    // A private file (private/files/, any kind) is never read: only its size is checked, against the operator's
    // "Largest private file" (0111), read once per push and only when one is pushed.
    const privateLimit = relevant.some((c) => isPrivateFilesPath(c.path) && c.status !== "removed") ? await privateFileLimitBytes(sql) : 0;
    const files: PushedFile[] = await mapLimit(relevant, READ_CONCURRENCY, async (c) => {
      const sha = shaOf.get(c.path);
      if (isPrivateFilesPath(c.path)) {
        if (c.status !== "removed" && (sizeOf.get(c.path) ?? 0) > privateLimit) privateTooBig.push(c.path);
        return { path: c.path, status: c.status };
      }
      const k = fileKind(c.path);
      const wantBytes = c.status !== "removed" && sha && k !== null && (isSvgPath(c.path) || k !== "text");
      if (wantBytes && (sizeOf.get(c.path) ?? 0) > MAX_UPLOAD_BYTES) { tooBig.push(c.path); return { path: c.path, status: c.status }; }
      if (wantBytes && ++fetched > MAX_PUSH_CHECKS) return { path: c.path, status: c.status };
      return { path: c.path, status: c.status, ...(wantBytes ? { bytes: await client.getBlob(coords, sha!) } : {}) };
    });
    for (const p of tooBig) { verdict.undo.push({ path: p, why: "larger than 4 MB, the most a course file may be" }); verdict.edits = verdict.edits.filter((x) => x !== p); }
    for (const p of privateTooBig) { verdict.undo.push({ path: p, why: `larger than ${privateLimit / MB} MB, the most a private file may be` }); verdict.edits = verdict.edits.filter((x) => x !== p); }
    const { rows: own } = await sql.query<{ login: string | null; id: string }>(
      `select pr.github_username as login, pr.id from public.course_members m join public.profiles pr on pr.id = m.user_id where m.package_id = $1 and m.role = 'owner'`, [course.id]);
    const owner0 = own[0];
    const pusherIsOwner = !!(owner0?.login && ev.pusher_login && owner0.login.toLowerCase() === ev.pusher_login.toLowerCase());
    const content = classifyPushedContent({ files, manifestBefore: mBefore, manifestAfter: mAfter ?? mBefore, pathsAfter: new Set(entries.filter((e) => e.type === "blob").map((e) => e.path)), pusherIsOwner, courseType });
    for (const u of content.undo) {
      verdict.undo.push(u);
      verdict.edits = verdict.edits.filter((p) => p !== u.path);
    }
    if (content.regenerateLicense && owner0) regenerate = { license: content.regenerateLicense, owner: owner0.id };
    // Never from a cut-short file list (round 2 L4): everything would look gone.
    if (content.dropStatus?.length && owner0 && !afterTruncated) dropStatus = { paths: content.dropStatus, owner: owner0.id };
  }

  if (verdict.undo.length) {
    let beforeTree: Map<string, string> | undefined;
    const beforeTreeOf = async () => {
      const t = await client.listTreeEntries(coords, before);
      // A truncated listing would read a file as absent and delete it (round 1 audit L1): leave the event to retry.
      if (t.truncated) throw new Error("the course has too many files to list");
      return new Map(t.entries.map((e) => [e.path, e.sha]));
    };
    const files: RowFile[] = [];
    for (const u of verdict.undo) {
      // Restore what the course held before this push (absent then → remove it now). Only a real 404 means
      // absent (getFileAtRef returns null for it); any other failure leaves the event to be retried, so a
      // rate limit or outage never turns into deleting the file (audit r2 #6).
      // A non-text file comes back as the blob it was (never decoded as text).
      const kind = fileKind(u.path);
      if (kind && kind !== "text" && !isSvgPath(u.path)) {
        const was = (beforeTree ??= await beforeTreeOf()).get(u.path);
        files.push(was ? { path: u.path, baseVersion: null, text: null, blob: { sha: was, size: 0 } } : { path: u.path, baseVersion: null, text: null });
        continue;
      }
      const was = await client.getFileAtRef(coords, u.path, before);
      files.push({ path: u.path, baseVersion: null, text: was });
    }
    // Keyed by the head and the line it was judged against (G5 r5 M-A): null when this judgment's row ended and GitHub's
    // head moved on (the newer head is judged; the line stays).
    const key = await doorCKey(sql, client, coords, course.id, ev.after_sha!, line);
    if (key !== null) {
      await new SqlQueueStore(sql).insert({
        packageId: course.id, kind: "system", idem: undoKey(key), priority: 1, pusher: ev.pusher_login,
        payload: { files, force: true, over: ev.after_sha!, line, summary: `Undo changes Alembic can't accept (made on GitHub by ${who})` },
      });
      await raiseUndone(key);
    }
  }
  // After the undo row (round 1 audit L3): the owner's licence change on GitHub is kept and the licence files regenerated.
  if (regenerate) {
    await new SqlQueueStore(sql).insert({ packageId: course.id, kind: "courseop", idem: `license:${ev.after_sha}`, actorId: regenerate.owner, payload: { files: [], op: { op: "setLicense", license: regenerate.license } } });
  }
  // Files deleted on GitHub lose their status (SITE-TYPE-CONTRACT §7): a file added there later starts as a draft.
  if (dropStatus) {
    await new SqlQueueStore(sql).insert({ packageId: course.id, kind: "courseop", idem: `status:drop:${ev.after_sha}`, actorId: dropStatus.owner,
      payload: { files: [], op: { op: "setStatus", paths: dropStatus.paths.slice(0, 1000), status: "draft", onlyIfGone: true }, summary: "Page statuses removed for pages deleted on GitHub" } });
  }
  async function raiseUndone(key: string) {
    await raise(sql, course!.id, `undo:${key}`, {
      title: `Changes on GitHub were undone (${verdict.undo.length} file${verdict.undo.length === 1 ? "" : "s"})`,
      detail: verdict.undo.map((u) => `${u.path === "alembic.json" ? "The course settings" : pageName(u.path)}: ${u.why}`).join("; ").slice(0, 900),
      pusher: who, materials: false,
    }, null);
  }

  // The new versions are the merge bases for later syncs (read 8 at a time).
  const statusOf = new Map(changed.map((c) => [c.path, c.status]));
  const texts = verdict.edits.filter((p) => statusOf.get(p) !== "removed" && TEXT.test(p));
  // Many files (a course moved in by hand): the whole tree in one archive request instead of one per file.
  const many = texts.length > EDITED_ITEMS_MAX ? treeReader(client, coords) : null;
  const read = await mapLimit(texts, READ_CONCURRENCY, async (p) => {
    if (!many) return client.getFileAtRef(coords, p, ev.after_sha!);
    const b = await many(ev.after_sha!, p);
    return b === null ? null : new TextDecoder().decode(b);
  });
  for (const [k, path] of texts.entries()) {
    const text = read[k];
    if (text != null) {
      // A revert on GitHub brings back a version the page had: it moves to this commit, so open editors hear of it.
      await recordLandedVersion(sql, course.id, path, sha256(text), ev.after_sha!);
    }
  }
  for (const item of editedItems(verdict.edits, statusOf, who, ev.after_sha!)) {
    await raise(sql, course.id, item.dedupe, { ...item.payload, pusher: who, commit: ev.after_sha }, item.target);
  }

  if (verdict.inform.length) {
    await raise(sql, course.id, `github-folder:${ev.after_sha}`, {
      title: `Automation files (.github/) were changed on GitHub by ${who}; they don't run for a course and are never published`,
      pusher: who, materials: false,
    }, null);
  }
  return verdict.undo.length > 0;
}

/**
 * What a push changed. GitHub's compare lists at most 300 files: a bigger push
 * (a course moved in by hand) is compared tree to tree instead, so its
 * forbidden content is still undone and it is never retried forever (RC.7).
 */
export async function changedBetween(
  client: Pick<GitHubClient, "compareCommits" | "listTreeEntries">, coords: RepoCoords, before: string, after: string,
): Promise<Array<{ path: string; status: "added" | "modified" | "removed" }>> {
  try {
    return await client.compareCommits(coords, before, after);
  } catch (e) {
    if (!(e instanceof CompareIncompleteError)) throw e;
    const blobs = async (sha: string) => {
      const t = await client.listTreeEntries(coords, sha);
      if (t.truncated) throw new Error("the tree is too large to compare");
      return new Map(t.entries.filter((x) => x.type !== "tree").map((x) => [x.path, `${x.mode}:${x.sha}`]));
    };
    const [a, b] = await Promise.all([blobs(before), blobs(after)]);
    const out: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
    for (const [p, v] of b) if (!a.has(p)) out.push({ path: p, status: "added" }); else if (a.get(p) !== v) out.push({ path: p, status: "modified" });
    for (const p of a.keys()) if (!b.has(p)) out.push({ path: p, status: "removed" });
    return out;
  }
}

/**
 * What differs between two versions that need not be in one history (a rewrite taken as the line, spot-check r5 H):
 * tree against tree. Null when `from` is gone from GitHub. A tree too large to list whole: GitHub's compare.
 */
async function treeChanges(client: DoorCClient, coords: RepoCoords, from: string, to: string): Promise<Array<{ path: string; status: "added" | "modified" | "removed" }> | null> {
  let a: Awaited<ReturnType<DoorCClient["listTreeEntries"]>>;
  try {
    a = await client.listTreeEntries(coords, from);
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 404 || e.status === 422)) return null;
    throw e;
  }
  const b = await client.listTreeEntries(coords, to);
  if (a.truncated || b.truncated) return changedBetween(client, coords, from, to);
  const blobs = (t: typeof a) => new Map(t.entries.filter((x) => x.type !== "tree").map((x) => [x.path, `${x.mode}:${x.sha}`]));
  const before = blobs(a), after = blobs(b);
  const out: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
  for (const [p, v] of after) if (!before.has(p)) out.push({ path: p, status: "added" }); else if (before.get(p) !== v) out.push({ path: p, status: "modified" });
  for (const p of before.keys()) if (!after.has(p)) out.push({ path: p, status: "removed" });
  return out;
}

/** Above this many edited files, one push raises one item, not one per file (RC.7). */
export const EDITED_ITEMS_MAX = 20;

/** The "Edited elsewhere" items for a push's ordinary edits. */
/** Who changed the course, as a person reads it: an automated account ("…[bot]") is not a name. */
/** A change of the course is being saved: Door C waits (a wait, never counted as a failure of the push: G5 r1 H1c). */
export class RecordingInProgress extends Error {
  constructor() {
    super("changes to this course are being saved; checking the push again shortly");
    this.name = "RecordingInProgress";
  }
}

/** Throws while any change of the course is being processed (write-batching round 5, E3): the event is retried. */
export async function notWhileRecording(sql: SqlClient, packageId: string): Promise<void> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.write_queue where package_id = $1 and status = 'processing'`, [packageId]);
  if ((rows[0]?.n ?? 0) > 0) throw new RecordingInProgress();
}

export function pusherName(login: string | null | undefined): string {
  if (!login) return "someone";
  return /\[bot\]$/.test(login) ? "an automated tool" : login;
}

export function editedItems(edits: readonly string[], statusOf: ReadonlyMap<string, string>, who: string, after: string):
  Array<{ dedupe: string; target: string | null; payload: Record<string, unknown> }> {
  const verb = (p: string) => (statusOf.get(p) === "removed" ? "deleted" : statusOf.get(p) === "added" ? "added" : "changed");
  if (edits.length <= EDITED_ITEMS_MAX) {
    return edits.map((path) => ({
      dedupe: `edited:${path}:${after}`, target: path,
      // The page by its name, never its file (blind round 4 T3); the path stays for the page's own link.
      payload: { title: `${path === "alembic.json" ? "The course settings" : pageName(path)} ${path === "alembic.json" ? "were" : "was"} ${verb(path)} on GitHub by ${who}`, path, materials: editActionForPath(path) === "edit.materials" },
    }));
  }
  const shown = edits.slice(0, EDITED_ITEMS_MAX).map((p) => `${p === "alembic.json" ? "the course settings" : pageName(p)} (${verb(p)})`).join("; ");
  return [{
    dedupe: `edited-many:${after}`, target: null,
    payload: {
      title: `${edits.length} files were changed on GitHub by ${who}`,
      detail: `${shown}; and ${edits.length - EDITED_ITEMS_MAX} more.`.slice(0, 900),
      materials: edits.every((p) => editActionForPath(p) === "edit.materials"),
    },
  }];
}

async function raise(sql: SqlClient, packageId: string, dedupe: string, payload: Record<string, unknown>, target: string | null, interrupt = false, supersede = false) {
  await sql.query(`select public.needs_you_raise($1, 'edited-elsewhere', 'platform', $2, $3::text::jsonb, null, $4, $5, '{}', $6)`,
    [packageId, dedupe, JSON.stringify(payload), target, interrupt, supersede]);
}

/** At most this many files are put back automatically after a rewrite; more raises an item instead. */
export const MAX_RESTORE_FILES = 200;

/** The course's repo for a push: its working repo (`working`) or its public one. */
async function courseOfRepo(sql: SqlClient, owner: string, name: string): Promise<{ id: string; installation_id: string; working: boolean } | null> {
  const { rows } = await sql.query<{ id: string; installation_id: string; working: boolean }>(
    `select p.id, i.installation_id::text as installation_id,
            (lower(p.private_repo->>'owner') = lower($1) and lower(p.private_repo->>'name') = lower($2)) as working
       from public.packages p join public.course_installations i on i.package_id = p.id
      where (lower(p.private_repo->>'owner') = lower($1) and lower(p.private_repo->>'name') = lower($2))
         or (lower(p.public_repo->>'owner') = lower($1) and lower(p.public_repo->>'name') = lower($2))
      order by 3 desc limit 1`, [owner, name]);
  return rows[0] ?? null;
}

/** Every commit Alembic planned or wrote for the course. */
async function knownShas(sql: SqlClient, packageId: string): Promise<Set<string>> {
  const { rows } = await sql.query<{ sha: string }>(
    `select unnest(planned_shas) as sha from public.write_queue where package_id = $1
     union select jsonb_array_elements_text(result->'commits') from public.write_queue where package_id = $1 and jsonb_typeof(result->'commits') = 'array'`,
    [packageId]);
  return new Set(rows.map((k) => k.sha));
}

/**
 * The public head Door C finished handling (door-c-v3 §1). A push received earlier than the one recorded never moves
 * it back (events are retried out of order). The working repo has its line instead (§2).
 */
async function recordSeen(sql: SqlClient, ev: Ev): Promise<void> {
  if (!ev.repo_full_name || ev.ref !== "refs/heads/main" || !ev.after_sha || ZERO.test(ev.after_sha)) return;
  const [owner, name] = ev.repo_full_name.split("/");
  const course = await courseOfRepo(sql, owner!, name!);
  if (!course || course.working) return;
  await recordPublicHead(sql, course.id, ev.after_sha, ev.received_at);
}

async function recordPublicHead(sql: SqlClient, packageId: string, head: string, seenAt: string | null): Promise<void> {
  await sql.query(
    `insert into public.course_watch (package_id, public_head, public_seen_at) values ($1, $2, coalesce($3::text::timestamptz, now()))
     on conflict (package_id) do update set public_head = excluded.public_head, public_seen_at = excluded.public_seen_at
      where course_watch.public_seen_at is null or course_watch.public_seen_at <= excluded.public_seen_at`, [packageId, head, seenAt]);
}

/** "Nov 13, 2026": a date as the course's people read it. */
const dayName = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" });

/** A GitHub failure worth waiting out (an outage, a rate limit, the network), never a reason to give up. */
const passing = (e: unknown) => (e instanceof GitHubError && (e.rateLimited || e.status >= 500)) || (e instanceof TypeError && /fetch|network/i.test(e.message));

/**
 * The course as it was before a rewrite, kept as a snapshot (door-c-v3 §2): every earlier version stays reachable
 * from it. Made once per lost head; handling the push again finds it. Its name never collides (G5 r2 M-A): a tag or
 * a History entry of that name already elsewhere → a longer name. When GitHub refuses to keep it (a 403, a 422 that
 * isn't ours), the lost version is still listed in History (`tagged: false`), and the caller says so plainly.
 */
async function keepAsSnapshot(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, target: string): Promise<{ name: string; tagged: boolean }> {
  const name = `Before changes made on GitHub (${dayName(cfg.now?.() ?? new Date())})`;
  const listed = async (slug: string) => {
    const { rows } = await cfg.sql.query<{ name: string; commit_sha: string }>(`select name, commit_sha from public.course_snapshots where package_id = $1 and slug = $2`, [packageId, slug]);
    return rows[0];
  };
  const record = async (slug: string) => {
    await cfg.sql.query(
      `insert into public.course_snapshots (package_id, slug, name, commit_sha) values ($1, $2, $3, $4) on conflict (package_id, slug) do nothing`,
      [packageId, slug, name, target]);
    return (await listed(slug))!.name;
  };
  for (const slug of [`before-github-${target.slice(0, 7)}`, `before-github-${target.slice(0, 12)}`]) {
    const entry = await listed(slug);
    if (entry && entry.commit_sha !== target) continue; // a History entry of that name, of another version
    try {
      await client.createTag(coords, `snapshot/${slug}`, target);
      return { name: await record(slug), tagged: true };
    } catch (e) {
      if (passing(e)) throw e;
      if (e instanceof GitHubError && e.status === 422) {
        // The tag is there: this push handled before if it points at the lost version, else someone else's tag.
        if ((await client.getRefSha(coords, `tags/snapshot/${slug}`)) === target) return { name: await record(slug), tagged: true };
        continue;
      }
      if (e instanceof GitHubError) break; // refused (403 …): listed only
      throw e;
    }
  }
  // Not kept on GitHub: listed in History by the full id, so it can still be found and restored while GitHub keeps it.
  return { name: await record(`before-github-${target}`), tagged: false };
}

/**
 * A rewrite (door-c-v3 §2): the line `base` is not in the history of the new head. Handled exactly once:
 * - the version at the line is kept as a snapshot, then written forward again by one forced row `undo:<head>` over the
 *   new head (`over`; never `.github/`): its commit becomes the line. The item is raised before the row, so a crash
 *   between them is redone by handling the push again (the line hasn't moved yet);
 * - nothing differs: the new head is the line;
 * - it can't be put back (the version at the line gone from GitHub, more than MAX_RESTORE_FILES files differ, a tree
 *   too large to list): the owner is told, and the new head is taken as the line (GitHub's state is accepted; the
 *   lost version stays findable by its snapshot or History entry), so the rewrite is never judged again. What it
 *   brought is still checked against the content rules (the line's tree against the new head; spot-check r5): forbidden
 *   content is undone by one row judged against the line, whose commit becomes the line.
 */
async function onRewrite(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, base: string, line: string | null): Promise<void> {
  const { sql } = cfg;
  const after = ev.after_sha!;
  // Not while the committer is recording changes for this course (its newest commit may be on its way to the line).
  await notWhileRecording(sql, packageId);
  // A push on top of a rewrite whose restore hasn't landed yet (G5 r4 L1) is part of that rewrite, not a new one: it is
  // put back with it under the first pusher's name, and what this push changed after it is kept (below).
  const prior = await pendingRestoreUnder(sql, client, coords, packageId, after);
  // Keyed by the head and the line it is judged against (G5 r5 M-A/M-B); null: this judgment's row ended and GitHub's
  // head moved on, so the newer head is judged instead and the line stays.
  const key = await doorCKey(sql, client, coords, packageId, after, line);
  if (key === null) return;
  const who = pusherName(prior ? prior.pusher : ev.pusher_login);
  const title = `Changes made on GitHub by ${who} replaced the course's latest versions`;
  const report = (t: string, detail: string) => raise(sql, packageId, `force:${key}`, { title: t, detail: detail.slice(0, 900), pusher: who, materials: false }, null, true);
  const accept = async () => {
    // A rewrite taken without being put back (the pause, or it can't be) is still checked against the content rules
    // (spot-check r5 H): everything it brought, the tree at the line against the new head, never only the push's own
    // commits. Forbidden content is undone by one row over the head judged against the current line, which stays
    // where it is: the row's commit moves it by compare-and-set (spot-check r5 M; as an ordinary push). Nothing undone:
    // the head is the line.
    let undone = false;
    const changed = await treeChanges(client, coords, base, after);
    if (changed) undone = changed.length > 0 && (await checkPush(cfg, packageId, client, coords, ev, base, line, changed));
    else if (ev.before_sha && !ZERO.test(ev.before_sha) && ev.before_sha !== base && (await client.isAncestor(coords, ev.before_sha, after))) {
      // The line's version is gone from GitHub: the push's own changes, when its before is in its history.
      if (outsideCommits(ev.commit_ids, await knownShas(sql, packageId)).length) undone = await checkPush(cfg, packageId, client, coords, ev, ev.before_sha, line);
    }
    if (!undone) await moveLineTo(sql, packageId, line, after);
  };
  // The per-course limit (G5 r5, the owner's bounded construct): more than REWRITES_PER_HOUR rewrites put back within an
  // hour, and Alembic stops putting the course back for an hour: GitHub's head is taken as the line (the version dropped
  // is still kept as a snapshot, at most REWRITES_PER_HOUR an hour), and the owner is told once.
  const limit = await rewriteLimit(sql, packageId);
  if (limit.state !== "ok") {
    if (limit.snapshots < REWRITES_PER_HOUR) await keepAsSnapshot(cfg, packageId, client, coords, base);
    if (limit.state === "start") {
      await raise(sql, packageId, limit.key, {
        title: "Changes on GitHub keep replacing the course; Alembic stopped putting it back",
        detail: "The earlier versions are in History. For the next hour the course stays as it is on GitHub; after that, Alembic puts the course back again when changes made on GitHub replace it.",
        pusher: who, materials: false,
      }, null, true);
      await startPause(sql, packageId);
    }
    return accept();
  }
  let mineT: Awaited<ReturnType<DoorCClient["listTreeEntries"]>>;
  try {
    mineT = await client.listTreeEntries(coords, base);
  } catch (e) {
    if (!(e instanceof GitHubError && (e.status === 404 || e.status === 422))) throw e;
    await report(title, "Alembic's last saved version can't be found on GitHub any more, so nothing could be put back. Look at the course's History, or ask Alembic support for help.");
    return accept();
  }
  const theirsT = await client.listTreeEntries(coords, after);
  // Nothing is lost: the course as it was stays reachable, under a name the owner can find in History.
  const snap = await keepAsSnapshot(cfg, packageId, client, coords, base);
  const snapshot = snap.name;
  const entries = (t: typeof mineT) => new Map(t.entries.filter((e) => e.type !== "tree").map((e) => [e.path, e]));
  const mine = entries(mineT), theirs = entries(theirsT);
  // What the later push changed after the rewrite's head: its ordinary page edits are kept (nothing of the line is lost:
  // the snapshot holds it); anything else it changed is put back with the rest (its versions stay in History).
  const later = prior ? await keptAfter(client, coords, prior.over, after, theirsT, (await ownFilesOf(cfg.sql, packageId)).own) : { kept: [] as string[], statusOf: new Map<string, string>() };
  // A later page is kept only when the rewrite left it as it was at the line (G5 r5 L-D); otherwise the rewrite changed
  // it too, so it is put back and listed in the later item (the later version stays in History). One call, only here.
  if (prior && later.kept.length) {
    const overT = entries(await client.listTreeEntries(coords, prior.over));
    const sig = (e: { mode: string; sha: string } | undefined) => (e ? `${e.mode}:${e.sha}` : "");
    later.kept = later.kept.filter((p) => sig(mine.get(p)) === sig(overT.get(p)));
  }
  const keep = new Set(later.kept);
  const differ = mineT.truncated || theirsT.truncated ? null : [...new Set([...mine.keys(), ...theirs.keys()])]
    .filter((p) => !p.startsWith(".github/") && !keep.has(p))
    .filter((p) => `${mine.get(p)?.mode}:${mine.get(p)?.sha}` !== `${theirs.get(p)?.mode}:${theirs.get(p)?.sha}`);
  const laterWho = pusherName(ev.pusher_login);
  const sayLater = async () => {
    if (!prior) return;
    for (const item of editedItems(later.kept, later.statusOf, laterWho, after)) await raise(sql, packageId, item.dedupe, { ...item.payload, pusher: laterWho, commit: after }, item.target);
    const putBack = [...later.statusOf.keys()].filter((p) => !keep.has(p) && !p.startsWith(".github/"));
    if (putBack.length) {
      await raise(sql, packageId, `force:${key}:later`, {
        title: `Changes made on GitHub by ${laterWho} came on top of the changes Alembic is putting back`,
        detail: `${names(putBack)} ${putBack.length === 1 ? "was" : "were"} put back with them; what ${laterWho} changed stays in History.`.slice(0, 900),
        pusher: laterWho, materials: false,
      }, null);
    }
  };
  if (!differ || differ.length > MAX_RESTORE_FILES) {
    await report(title, `${differ ? `${differ.length} files differ` : "The course has too many files"}: too many to put back automatically. ${snap.tagged
      ? `Nothing is lost: the course as it was is kept as the snapshot “${snapshot}” (Snapshots, on the course overview). Open it to see what changed since, and restore any page from its History.`
      : `The course as it was is listed under Snapshots as “${snapshot}”, but Alembic couldn't keep a named copy of it on GitHub: restore the pages you need from their History soon, or ask Alembic support for help.`}`);
    return accept();
  }
  if (differ.length === 0) {
    await sayLater();
    return moveLineTo(sql, packageId, line, after); // the same content: nothing to put back
  }
  const files: RowFile[] = await mapLimit(differ, READ_CONCURRENCY, async (path): Promise<RowFile> => {
    const m = mine.get(path);
    if (!m || m.type !== "blob") return { path, baseVersion: null, text: null }; // added by the rewrite: removed
    const kind = fileKind(path);
    // Figures and other files come back as the blob they were (reachable from the snapshot), never decoded as text.
    if (m.mode === "120000" || (kind && kind !== "text" && !isSvgPath(path))) return { path, baseVersion: null, text: null, blob: { sha: m.sha, size: 0 } };
    const bytes = await client.getBlob(coords, m.sha);
    try {
      if (bytes.includes(0)) throw new Error("binary");
      return { path, baseVersion: null, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      return { path, baseVersion: null, text: null, blob: { sha: m.sha, size: 0 } };
    }
  });
  const kept = snap.tagged
    ? `Nothing is lost: the course as it was is kept as the snapshot “${snapshot}”, and what ${who} changed stays in History.`
    : `The course as it was is listed under Snapshots as “${snapshot}”, but Alembic couldn't keep a named copy of it on GitHub, so its earlier versions may not stay there for good: ask Alembic support to keep them safe.`;
  // The first rewrite's item already said so (L1); a rewrite of its own is said now.
  if (!prior) await report(`${title}; Alembic put them back`, `${files.length} file${files.length === 1 ? "" : "s"} restored. ${kept}`);
  await sayLater();
  await new SqlQueueStore(sql).insert({
    packageId, kind: "system", idem: undoKey(key), priority: 1, pusher: prior ? prior.pusher : ev.pusher_login,
    payload: { files, force: true, over: after, line, snapshot, summary: `Put back the course's latest versions after changes made on GitHub (by ${who})` },
  });
}

/**
 * The key of Door C's row and item for one judgment (`undo:<key>`, `force:<key>`, `undo:<key>` items): the head `after`
 * judged against the line `line`, which the row records (`payload.line`; G5 r5 M-A/M-B). A row of this judgment still
 * waiting: its key (handling the same push twice finds its one row and item). One that already ended while GitHub's head
 * is still `after` (and the line, read for this judgment, still the one it was judged against): a fresh row, under the
 * next free key. Ended and GitHub's head moved on: null (the newer head is judged). Otherwise the first free of
 * `<head>`, `<head>:<line>`, `<head>:<line>:<n>`. One call, only when a row of this judgment ended.
 */
async function doorCKey(sql: SqlClient, client: DoorCClient, coords: RepoCoords, packageId: string, after: string, line: string | null): Promise<string | null> {
  const { rows } = await sql.query<{ k: string; status: string; same: boolean }>(
    `select substr(idem_key, 13) as k, status, (payload ? 'line' and (payload->>'line') is not distinct from $3::text) as same
       from public.write_queue
      where package_id = $1 and kind = 'system' and (idem_key = 'system:undo:' || $2 or idem_key like 'system:undo:' || $2 || ':%')
      order by seq`, [packageId, after, line]);
  const mine = rows.filter((r) => r.same);
  const live = mine.find((r) => r.status === "queued" || r.status === "retry" || r.status === "processing");
  if (live) return live.k;
  if (mine.length && (await client.getRefSha(coords, "heads/main")) !== after) return null;
  const taken = new Set(rows.map((r) => r.k));
  const l = (line ?? "none").slice(0, 12);
  for (let n = 1; ; n++) {
    const k = n === 1 ? after : n === 2 ? `${after}:${l}` : `${after}:${l}:${n - 1}`;
    if (!taken.has(k)) return k;
  }
}

/** Rewrites put back per course within an hour before Alembic stops putting it back for an hour (door-c-v3 §2). */
export const REWRITES_PER_HOUR = 5;

/**
 * The per-course limit (G5 r5): `paused` while a pause started less than an hour ago; `start` when REWRITES_PER_HOUR
 * rewrites were put back within the last hour (a restore row each), with the key of the one item (stable for the same
 * rows, so a retry raises nothing new); else `ok`. `snapshots`: the course's snapshots before changes made on GitHub
 * kept in the last hour.
 */
async function rewriteLimit(sql: SqlClient, packageId: string): Promise<{ state: "ok" | "start" | "paused"; key: string; snapshots: number }> {
  const { rows } = await sql.query<{ paused: boolean; n: number; last: string | null; snaps: number }>(
    `select coalesce((select rewrites_paused_at > now() - interval '1 hour' from public.course_watch where package_id = $1), false) as paused,
            r.n, r.last::text as last,
            (select count(*)::int from public.course_snapshots s where s.package_id = $1 and s.slug like 'before-github-%'
                and s.created_at > now() - interval '1 hour') as snaps
       from (select count(*)::int as n, max(seq) as last from public.write_queue
              where package_id = $1 and kind = 'system' and idem_key like 'system:undo:%' and jsonb_typeof(payload->'snapshot') = 'string'
                and created_at > now() - interval '1 hour') r`, [packageId]);
  const r = rows[0];
  const state = r?.paused ? "paused" : (r?.n ?? 0) >= REWRITES_PER_HOUR ? "start" : "ok";
  return { state, key: `force-limit:${r?.last ?? "0"}`, snapshots: r?.snaps ?? 0 };
}

/** The pause starts (after its item was raised: a retry finds the same rows and raises nothing new). */
async function startPause(sql: SqlClient, packageId: string): Promise<void> {
  await sql.query(
    `insert into public.course_watch (package_id, rewrites_paused_at) values ($1, now())
     on conflict (package_id) do update set rewrites_paused_at = now()
      where course_watch.rewrites_paused_at is null or course_watch.rewrites_paused_at <= now() - interval '1 hour'`, [packageId]);
}

/**
 * Door C's restore still waiting to land whose head (`over`) is in the history of `after` (G5 r4 L1): `after` was pushed
 * on top of the rewrite it puts back. One call per waiting row (usually none or one), only on a rewrite.
 */
async function pendingRestoreUnder(sql: SqlClient, client: DoorCClient, coords: RepoCoords, packageId: string, after: string): Promise<{ over: string; pusher: string | null } | null> {
  const { rows } = await sql.query<{ over: string; pusher: string | null }>(
    `select payload->>'over' as over, pusher_login as pusher from public.write_queue
      where package_id = $1 and kind = 'system' and status in ('queued', 'retry') and jsonb_typeof(payload->'over') = 'string'
        and jsonb_typeof(payload->'snapshot') = 'string' order by seq desc`, [packageId]);
  for (const r of rows) if (r.over !== after && (await client.isAncestor(coords, r.over, after))) return r;
  return null;
}

/**
 * What a push on top of a rewrite changed after the rewrite's head `over` (G5 r4 L1), and which of it is kept when the
 * rewrite is put back: ordinary page text added or changed (never Alembic's files, the course settings, licence or
 * server files, figures, deletions: these are put back with the rest, their versions stay in History).
 */
async function keptAfter(client: DoorCClient, coords: RepoCoords, over: string, after: string, tree: { entries: Array<{ path: string; mode: string; type: string }> }, own: { has(path: string): boolean } | null): Promise<{ kept: string[]; statusOf: Map<string, string> }> {
  const changed = await changedBetween(client, coords, over, after);
  const modeOf = new Map(tree.entries.map((e) => [e.path, e.type === "commit" ? "160000" : e.mode]));
  const verdict = classifyOutside(changed.map((c) => ({ path: c.path, mode: c.status === "removed" ? null : (modeOf.get(c.path) ?? "100644") })));
  const statusOf = new Map(changed.map((c) => [c.path, c.status]));
  const kept = verdict.edits.filter((p) => statusOf.get(p) !== "removed" && TEXT.test(p) && fileKind(p) === "text" && !isSvgPath(p) &&
    p !== "alembic.json" && !!own && !own.has(p)); // a course of a type this Alembic lacks keeps nothing
  return { kept, statusOf };
}

/** Why Publish stops while a leak is open (door-c-v3 §3). */
export const LEAK_PUBLISH_REASON = "Private files were found in the public copy of this course on GitHub. Publish is paused until they're removed: see Needs you for the steps.";

/** Is a leak open on the course (Publish stops, website builds wait)? */
export async function openLeak(sql: SqlClient, packageId: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.course_watch where package_id = $1 and leak_found_at is not null and leak_closed_at is null`, [packageId]);
  return (rows[0]?.n ?? 0) > 0;
}

/** At most this many page names are listed in one item. */
const NAMES_SHOWN = 10;
const names = (paths: readonly string[]) =>
  paths.slice(0, NAMES_SHOWN).map((p) => pageName(p)).join(", ") + (paths.length > NAMES_SHOWN ? ` and ${paths.length - NAMES_SHOWN} more` : "");

/** At most this many commits of one push are looked at one by one for private files (door-c-v3 §3). */
export const MAX_LEAK_COMMITS = 20;
/** Before a leak closes, at most this many files are looked for in every branch and tag; more: it stays open. */
export const MAX_LEAK_PATHS_CHECKED = 20;
/** At most this many branches and tags are looked at (one page each); more: the leak stays open. */
const REFS_PAGE = 100;

/**
 * A push to the course's public repo (door-c-v3 §3), to any branch or tag. Private-space files there are a leak: in the
 * head, or in any commit of the push (one that a later commit of the same push removed is still in the history: G5 r1
 * M2). A person's edits to public folders of `main` are reported (Publish's drift step brings them in). Alembic's own
 * pushes (Publish) are checked for leaks only. A leak's private files are removed from every branch's current version
 * at once (O-DC1, `removeFromCurrent`); that removal commit, coming back as a push, is recognised as Alembic's own.
 */
async function handlePublicPush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, pushedByApp: boolean, main: boolean): Promise<void> {
  const { sql } = cfg;
  const after = ev.after_sha!;
  // Door C's own removal of a leak (O-DC1): checked like any push, but it never raises an item or removes again.
  const removal = await isLeakRemoval(sql, packageId, after);
  const ours = pushedByApp || removal || (await isPublishCommit(sql, packageId, after));
  const who = pusherName(ev.pusher_login);
  // Nothing before it: a new branch or tag, or the sweep's first look at the course (G5 r1 M4).
  const fresh = ZERO.test(ev.before_sha!);
  const tree = await client.listTreeEntries(coords, after);
  let changed: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
  if (!ours && !fresh) {
    try {
      changed = await changedBetween(client, coords, ev.before_sha!, after);
    } catch (e) {
      // The version before is gone (history rewritten): the whole tree is still checked for private files below.
      if (!(e instanceof GitHubError && (e.status === 404 || e.status === 422))) throw e;
    }
  }
  // Each commit of the push, one by one (bounded): the commit that brought each private file in.
  const introduced = new Map<string, string>();
  const pushed = [...new Set(ev.commit_ids)].filter((x) => /^[0-9a-f]{40}$/.test(x) && x !== after);
  const filesOf = async (c: string) => {
    const { files } = await client.getCommitFiles(coords, c);
    for (const f of files) if (f.status !== "removed" && inPrivateSpace(f.path) && !introduced.has(f.path)) introduced.set(f.path, c);
  };
  for (const c of pushed.slice(0, MAX_LEAK_COMMITS)) await filesOf(c);
  // Past them (G5 r2 M-B): GitHub is asked, per private folder, which commits under the head touched it; any of the
  // push's is looked at. Unanswerable: the leak opens anyway (fail closed), saying the check couldn't be finished.
  // The push's commits not all known (the sweep's listing cut short, G5 r3 L-3): any commit under the head that
  // touched a private folder counts.
  let unchecked = false;
  const incomplete = ev.commit_ids.includes(INCOMPLETE);
  if (pushed.length > MAX_LEAK_COMMITS || incomplete) {
    const rest = incomplete ? null : new Set(pushed.slice(MAX_LEAK_COMMITS));
    for (const folder of privateSpaceFolders()) {
      try {
        const hits = (await client.listCommits(coords, { sha: after, path: folder, perPage: REFS_PAGE })).map((x) => x.sha).filter((x) => !rest || rest.has(x));
        for (const c of hits.slice(0, 5)) await filesOf(c);
        if (hits.length && ![...introduced.values()].some((c) => hits.includes(c))) introduced.set(folder, hits[0]!);
      } catch (e) {
        if (passing(e)) throw e;
        unchecked = true;
      }
    }
  }
  const inHead = [...new Set([
    ...tree.entries.filter((e) => e.type !== "tree" && inPrivateSpace(e.path)).map((e) => e.path),
    // A listing cut short can't show every file: what the push changed is checked too.
    ...(tree.truncated ? changed.filter((c) => c.status !== "removed" && inPrivateSpace(c.path)).map((c) => c.path) : []),
  ])];
  const leaked = [...new Set([...inHead, ...introduced.keys()])].sort();
  const was = await openLeakOf(sql, packageId);
  if (unchecked && !leaked.length) {
    // Fail closed: the private folders are what is looked for before it closes (any version touching them holds it).
    // The head itself is not recorded as where it was seen: every later version descends from it, so the leak could
    // never close (G5 r3 L-2).
    await keepLeakOpen(sql, packageId, [...(was?.paths ?? []), ...privateSpaceFolders()], was?.commits ?? []);
    await raise(sql, packageId, `leak-unchecked:${after}`, {
      title: "Alembic couldn't fully check a change to the public copy of this course on GitHub for private files",
      detail: "The change was too large to check completely. Publish and website updates are paused until it's checked: ask Alembic support to look at the public copy with you.",
      pusher: who, materials: false, leak: true,
    }, null, true);
    return;
  }
  if (leaked.length) {
    // The commits that brought the files in and the heads where they were seen (the first and the latest ones).
    const seenAt = [...new Set([...introduced.values()]), ...(inHead.length ? [after] : [])];
    await keepLeakOpen(sql, packageId, [...(was?.paths ?? []), ...leaked], [...(was?.commits ?? []), ...seenAt]);
    // O-DC1: out of every branch's current version at once (the leak stays open: earlier versions still hold it).
    const out = await removeFromCurrent(cfg, packageId, client, coords, new Set(leaked));
    const by = ours || !ev.pusher_login ? "" : ` (put there by ${who})`;
    const steps = "2. Change anything the files reveal, such as passwords or private links. Alembic notices when they're gone and turns Publish back on.";
    // The wording follows what Alembic actually removed (audit L1): nothing removed (only a tag holds them, or the push
    // added and deleted them itself, or a person deleted them meanwhile) never says "Alembic removed them".
    const tookOut = out.paths.length > 0;
    await raiseLeak(sql, packageId, `leak:${after}`, out.state === "removed" ? {
      title: tookOut
        ? `Private files were found in the public copy of this course on GitHub${by}; Alembic removed them from its current version`
        : `Private files were found in earlier versions of the public copy of this course on GitHub${by}`,
      detail: (`Found: ${names(leaked)}. ` +
        (tookOut ? "Alembic took them out of the public copy's current version at once. " : "The public copy's current version doesn't hold them. ") +
        "Its earlier versions still hold them, so anyone can still find them there: Publish and website updates stay paused until those are gone too. What to do: " +
        "1. Remove the earlier versions of the public copy that hold these files (Alembic support can help, or replace the public copy with a clean one for you). " + steps).slice(0, 900),
      pusher: who, materials: false, leak: true, removal: out.state,
    } : {
      title: `Private files are in the public copy of this course on GitHub${by}`,
      detail: (`Found: ${names(leaked)}. ` +
        (out.state === "retrying" ? "Alembic couldn't remove them from the current version yet; it keeps trying. " : "Alembic couldn't remove them from the current version. ") +
        "Publish and website updates are paused until they're gone. What to do: " +
        "1. Delete these files from the public copy on GitHub, and remove the earlier versions that hold them (Alembic support can help, or replace the public copy with a clean one for you). " + steps).slice(0, 900),
      pusher: who, materials: false, leak: true, removal: out.state,
    });
    // GitHub busy, or a person changing the public copy at that moment: the push is handled again shortly.
    if (out.state === "retrying") throw new RemovalPending();
    return;
  }
  // Alembic's own removal: the leak may close (every version clean), but nothing new is said (the leak item said it).
  if (was) await closeLeakIfClear(cfg, packageId, client, coords, was, ev, !removal);
  if (ours || !main) return;
  // A person's edits to the published copy: Publish brings them into the course first (queue-and-jobs §5 step 4).
  const edits = changed.map((c) => c.path).filter((p) => isProjectable(p));
  if (edits.length) {
    await raise(sql, packageId, `public-edit:${after}`, {
      title: `The published copy of the course was changed on GitHub by ${who}`,
      detail: `Changed: ${names(edits)}. These changes come into the course the next time you publish; if a page was also changed here, you'll be asked which version to keep.`.slice(0, 900),
      pusher: who, materials: edits.every((p) => editActionForPath(p) === "edit.materials"),
    }, null);
  }
}

/** Removing a leak from the current version waits (GitHub busy, or the copy changing meanwhile): handled again shortly. */
export class RemovalPending extends Error {
  constructor() {
    super("private files couldn't be removed from the public copy yet; trying again shortly");
    this.name = "RemovalPending";
  }
}

/** Tries per branch when its head moves meanwhile (a person's push): re-read and checked again each time (O-DC1). */
export const REMOVAL_TRIES = 3;
/** The removal commit's message (the public repo's history, not educator-facing UI). */
const REMOVAL_MESSAGE = "Remove private files from the public copy (Alembic)";

/**
 * Owner decision O-DC1 (door-c-v3 §3): every branch of the public copy (one page, main last) whose current version
 * holds private-space files gets ONE new commit, made by the App, deleting exactly those files (`removePrivateFiles`:
 * private-space paths only, guarded move). All branches, not only main (the website's): GitHub shows every branch's
 * files to anyone. Tags are never moved (a tag names one fixed earlier version: changing it would rewrite what it
 * names). Idempotent: a branch whose head holds none gets nothing. A head moved meanwhile (a person editing at the
 * same moment) is re-read and checked again, never written over; still moving after REMOVAL_TRIES, or GitHub busy:
 * `retrying` (the push is handled again). GitHub refusing (a protected branch, no permission) or a listing cut short
 * (not every file seen): `failed` (the owner deletes them). Each removal commit is recorded before the branch moves,
 * so its push is known as Alembic's own (main's last, so the newest recorded and the last of them forgotten: at most
 * LEAK_REMOVALS_KEPT = REFS_PAGE are kept, one per branch looked at). `paths`: what Alembic took out, this time or by
 * a move whose answer never came (a timeout: the branch's head is then Alembic's recorded removal commit, `leaked`
 * picks its deleted files) — empty when nothing was removed (audit L1, L5).
 */
async function removeFromCurrent(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, leaked: ReadonlySet<string>): Promise<{ state: "removed" | "retrying" | "failed"; paths: string[] }> {
  const paths = new Set<string>();
  const order = { removed: 0, failed: 1, retrying: 2 } as const;
  let state: "removed" | "retrying" | "failed" = "removed";
  const worse = (s: typeof state) => { if (order[s] > order[state]) state = s; };
  let branches: Array<{ name: string; sha: string }>;
  try {
    branches = await client.listBranches(coords, REFS_PAGE);
  } catch (e) {
    return { state: passing(e) ? "retrying" : "failed", paths: [] };
  }
  if (branches.length >= REFS_PAGE) worse("failed"); // more than are looked at: some may still hold them
  branches = [...branches].sort((a, b) => Number(a.name === "main") - Number(b.name === "main"));
  for (const b of branches) worse(await removeFromBranch(cfg, packageId, client, coords, b.name, b.sha, paths, leaked));
  return { state, paths: [...paths].sort() };
}

async function removeFromBranch(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, branch: string, listed: string,
  removed: Set<string>, leaked: ReadonlySet<string>): Promise<"removed" | "retrying" | "failed"> {
  let head: string | null = listed;
  for (let i = 0; i < REMOVAL_TRIES; i++) {
    try {
      if (i > 0) head = await client.getRefSha(coords, `heads/${branch}`);
      if (!head) return "removed"; // the branch is gone: it holds nothing
      const t = await client.listTreeEntries(coords, head);
      if (t.truncated) return "failed";
      const found = t.entries.filter((e) => e.type !== "tree" && inPrivateSpace(e.path)).map((e) => e.path);
      if (!found.length) {
        // Clean at Alembic's own removal commit (an earlier move whose answer timed out, audit L5): it did remove them.
        if (await isLeakRemoval(cfg.sql, packageId, head)) {
          for (const f of (await client.getCommitFiles(coords, head)).files) if (f.status === "removed" && leaked.has(f.path)) removed.add(f.path);
        }
        return "removed";
      }
      await removePrivateFiles(client, {
        coords, branch, expectedHead: head, paths: found, message: REMOVAL_MESSAGE,
        beforeMove: (commit) => recordRemoval(cfg.sql, packageId, commit),
      });
      for (const p of found) removed.add(p);
      return "removed";
    } catch (e) {
      if (e instanceof HeadMovedError) continue; // a person's change meanwhile: read the new head and check it again
      cfg.log?.(`door C: removing private files from ${coords.owner}/${coords.repo} ${branch}: ${(e as Error).message.slice(0, 300)}`);
      // Moved, then set back at once (a rewind raced in, audit L4): not claimed; checked again on the next pass.
      // The move's answer timed out or was cut off (audit L5): it may have landed; the next pass finds out.
      return passing(e) || e instanceof MoveOverturnedError || moveCutOff(e) ? "retrying" : "failed";
    }
  }
  return "retrying";
}

/** A ref move whose answer never came (its own time limit, or cancelled): it may or may not have landed. */
const moveCutOff = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");

/** Removal commits kept per course (O-DC1): one per branch looked at (REFS_PAGE), as migration 0103's check allows. */
export const LEAK_REMOVALS_KEPT = REFS_PAGE;

/** A removal commit Door C made for the course (O-DC1), recorded before its branch moved. */
async function isLeakRemoval(sql: SqlClient, packageId: string, sha: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.course_watch where package_id = $1 and $2 = any(leak_removals)`, [packageId, sha]);
  return (rows[0]?.n ?? 0) > 0;
}

async function recordRemoval(sql: SqlClient, packageId: string, sha: string): Promise<void> {
  await sql.query(
    `insert into public.course_watch (package_id, leak_removals) values ($1, array[$2]::text[])
     on conflict (package_id) do update set leak_removals = (array[$2]::text[] || array_remove(course_watch.leak_removals, $2))[1:$3::int]`,
    [packageId, sha, LEAK_REMOVALS_KEPT]);
}

/**
 * The leak item, raised once per head; handled again after a removal that had to wait, its text follows what happened
 * (the waiting item is replaced only when the outcome changed; an answered one never comes back).
 */
async function raiseLeak(sql: SqlClient, packageId: string, key: string, payload: Record<string, unknown> & { removal: string }): Promise<void> {
  const { rows } = await sql.query<{ removal: string | null }>(
    `select payload->>'removal' as removal from public.needs_you where package_id = $1 and dedupe_key = $2 and state in ('waiting', 'shown')`, [packageId, key]);
  if (rows[0] && rows[0].removal === payload.removal) return;
  await raise(sql, packageId, key, payload, null, true, !!rows[0]);
}

/** The course's open leak, if any. */
async function openLeakOf(sql: SqlClient, packageId: string): Promise<{ commits: string[]; paths: string[] | null } | null> {
  const { rows } = await sql.query<{ commits: string[]; paths: string[] | null }>(
    `select leak_commits as commits, leak_paths as paths from public.course_watch where package_id = $1 and leak_found_at is not null and leak_closed_at is null`, [packageId]);
  return rows[0] ?? null;
}

/**
 * Closed only when no branch or tag, and no earlier version of any, holds a private file (G5 r1 M1, M6). After a push
 * holding none (`sayHeld`: the owner is told what still holds it), or a branch or tag deleted (G5 r2 L-D: closes
 * quietly if that was the last holder, says nothing new otherwise).
 */
async function closeLeakIfClear(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, was: { commits: string[]; paths: string[] | null }, ev: Ev, sayHeld: boolean): Promise<void> {
  const { sql } = cfg;
  const who = pusherName(ev.pusher_login);
  const key = ZERO.test(ev.after_sha ?? "") ? ev.delivery_id : ev.after_sha!;
  const check = await leakStillHeld(client, coords, was.paths ?? [], was.commits);
  if (check.more.length) await keepLeakOpen(sql, packageId, [...(was.paths ?? []), ...check.more], [...was.commits, ...check.at]);
  if (check.held) {
    if (!sayHeld) return;
    await raise(sql, packageId, `leak-history:${key}`, {
      title: "The private files are gone from the public copy, but its earlier versions still hold them",
      detail: "Publish stays paused until those earlier versions, and any other copies of the course's pages kept beside them, are removed too (Alembic support can help, or replace the public copy with a clean one for you).",
      pusher: who, materials: false, leak: true,
    }, null, true);
    return;
  }
  await sql.query(`update public.course_watch set leak_closed_at = now() where package_id = $1 and leak_closed_at is null`, [packageId]);
  await raise(sql, packageId, `leak-closed:${key}`, {
    title: "The private files are gone from the public copy; Publish and website updates work again",
    pusher: who, materials: false,
  }, null);
}

/** Open (or keep open) the course's leak with these files and commits: the first commit and the latest 19 are kept. */
async function keepLeakOpen(sql: SqlClient, packageId: string, paths: string[], commits: string[]): Promise<void> {
  const all = [...new Set(commits)];
  const keep = all.length > 20 ? [all[0]!, ...all.slice(-19)] : all;
  await sql.query(
    `insert into public.course_watch (package_id, leak_paths, leak_commits, leak_found_at) values ($1, $2::text[], $3::text[], now())
     on conflict (package_id) do update set leak_paths = excluded.leak_paths, leak_commits = excluded.leak_commits,
            leak_found_at = case when course_watch.leak_closed_at is null and course_watch.leak_found_at is not null then course_watch.leak_found_at else now() end,
            leak_closed_at = null`, [packageId, [...new Set(paths)].sort().slice(0, 1000), keep]);
}

/**
 * Does any branch or tag of the public copy still hold a private file (door-c-v3 §3, G5 r1 M1, M6)? Every ref's head
 * is listed for private-space files, and each leaked file is looked for in every ref's history (GitHub's commits that
 * touched it: any means some version holds it). Fail closed: more refs or files than are looked at, a cut-short
 * listing, or a commit where it was seen still reachable, all mean held. `more`: private files found in other heads.
 */
async function leakStillHeld(client: DoorCClient, coords: RepoCoords, paths: string[], commits: string[]): Promise<{ held: boolean; more: string[]; at: string[] }> {
  const [branches, tags] = await Promise.all([client.listBranches(coords, REFS_PAGE), client.listTags(coords, { perPage: REFS_PAGE })]);
  const heads = [...new Set([...branches.map((b) => b.sha), ...tags.map((t) => t.commitSha)])];
  const known = new Set(paths);
  const more: string[] = [];
  const at: string[] = [];
  let held = branches.length >= REFS_PAGE || tags.length >= REFS_PAGE || paths.length > MAX_LEAK_PATHS_CHECKED;
  for (const h of heads) {
    const t = await client.listTreeEntries(coords, h);
    if (t.truncated) held = true;
    const found = t.entries.filter((e) => e.type !== "tree" && inPrivateSpace(e.path)).map((e) => e.path);
    if (found.length) {
      held = true;
      at.push(h);
      for (const p of found) if (!known.has(p)) more.push(p);
    }
  }
  if (held) return { held, more, at };
  for (const h of heads) {
    for (const c of commits) if (await client.isAncestor(coords, c, h)) return { held: true, more, at };
    for (const p of paths) {
      if ((await client.listCommits(coords, { sha: h, path: p, perPage: 1 })).length) return { held: true, more, at };
    }
  }
  return { held: false, more, at };
}

/** A commit a Publish run of the course wrote. */
async function isPublishCommit(sql: SqlClient, packageId: string, sha: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.publish_runs where package_id = $1 and public_sha = $2`, [packageId, sha]);
  return (rows[0]?.n ?? 0) > 0;
}

/** How often each course is looked at (door-c-v3 §4), and the sweep's pass (one a minute, background.ts). */
export const SWEEP_EVERY_MINUTES = 15;
/** Courses looked at per pass: at least this many, more with more courses (`sweepBatch`), at most SWEEP_BATCH_MAX. */
export const SWEEP_BATCH = 10;
export const SWEEP_BATCH_MAX = 500;
/**
 * At most this many courses of one GitHub installation per pass (G5 r1 L4): at most ~7 calls each, so a pass costs an
 * installation at most ~35 calls, ~2,100 an hour, well under GitHub's 5,000 an hour per installation (10 a minute, 600
 * an hour, when nothing changed). An owner with more than 75 courses has each looked at less often than every 15 minutes.
 */
export const SWEEP_PER_INSTALLATION = 5;

/** Courses per pass so that each of `courses` is looked at about every SWEEP_EVERY_MINUTES (G5 r1 L4). */
export function sweepBatch(courses: number): number {
  return Math.min(SWEEP_BATCH_MAX, Math.max(SWEEP_BATCH, Math.ceil(courses / SWEEP_EVERY_MINUTES)));
}

/**
 * Who pushed `head`, from GitHub's activity record (G5 r1 L3): the entry whose push ended at `head`. When that is the
 * App's own, `app` is true (the head is Alembic's) and `login` is the latest person's push under it (a force-push's
 * when asked), never the App's.
 */
async function activityPusher(client: DoorCClient, coords: RepoCoords, bot: string | null, head: string, forced: boolean): Promise<{ login: string | null; app: boolean }> {
  try {
    const acts = await client.listBranchActivity(coords, "main", 30);
    const person = (a: { login: string | null }) => !!a.login && !pushedByAlembic(a.login, bot);
    const at = acts.find((a) => a.after === head);
    if (at && person(at) && (!forced || at.type === "force_push")) return { login: at.login, app: false };
    const people = acts.filter(person);
    const p = (forced ? people.find((a) => a.type === "force_push") : undefined) ?? people[0];
    return { login: p?.login ?? null, app: !!at && pushedByAlembic(at.login, bot) };
  } catch {
    return { login: null, app: false }; // the pusher is then "someone"
  }
}

interface SweepCourse {
  id: string; installation_id: string; private_repo: unknown; public_repo: unknown; line_head: string | null; public_head: string | null; ack: string | null;
}

const repoOf = (v: unknown): RepoCoords | null => {
  const r = (typeof v === "string" ? JSON.parse(v) : v) as { owner?: unknown; name?: unknown } | null;
  return r && typeof r.owner === "string" && typeof r.name === "string" ? { owner: r.owner, repo: r.name } : null;
};

const ZERO_SHA = "0".repeat(40);


/**
 * The catch-up sweep (door-c-v3 §4): webhooks get lost. A few courses per pass (scaled with the number of courses, at
 * most SWEEP_PER_INSTALLATION of one installation), each at most every 15 minutes: their GitHub heads are compared with
 * the recorded ones (one call per repo), and a push no webhook reported is recorded as an event Door C handles like any
 * other. Returns the number of events recorded.
 */
export async function doorCSweep(cfg: DoorCConfig): Promise<number> {
  const { sql } = cfg;
  const eligible = `p.private_repo is not null and p.archived_at is null`;
  const { rows: count } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.packages p join public.course_installations i on i.package_id = p.id where ${eligible}`);
  const { rows } = await sql.query<SweepCourse>(
    `select id, installation_id, private_repo, public_repo, line_head, public_head, ack from (
       select p.id, i.installation_id::text as installation_id, p.private_repo, p.public_repo, w.line_head, w.public_head, a.public_sha as ack,
              w.swept_at, row_number() over (partition by i.installation_id order by w.swept_at asc nulls first, p.id) as k
         from public.packages p join public.course_installations i on i.package_id = p.id
         left join public.course_watch w on w.package_id = p.id
         left join public.public_acknowledged a on a.package_id = p.id
        where ${eligible}
          and (w.swept_at is null or w.swept_at < now() - make_interval(mins => $1))
          and not exists (select 1 from public.write_queue q where q.package_id = p.id and q.status = 'processing')
          and not exists (select 1 from public.github_events e where e.processed_at is null and e.event = 'push' and (
                lower(e.repo_full_name) = lower((p.private_repo->>'owner') || '/' || (p.private_repo->>'name'))
             or lower(e.repo_full_name) = lower((p.public_repo->>'owner') || '/' || (p.public_repo->>'name'))))
     ) c where k <= $3
     order by swept_at asc nulls first, id limit $2`, [SWEEP_EVERY_MINUTES, sweepBatch(count[0]?.n ?? 0), SWEEP_PER_INSTALLATION]);
  let n = 0;
  for (const c of rows) {
    // Marked first: a course that fails is looked at again next round, not every pass.
    await sql.query(`insert into public.course_watch (package_id, swept_at) values ($1, now()) on conflict (package_id) do update set swept_at = now()`, [c.id]);
    try {
      n += await sweepCourse(cfg, c);
    } catch (e) {
      cfg.log?.(`door C sweep ${c.id}: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  return n;
}

async function sweepCourse(cfg: DoorCConfig, c: SweepCourse): Promise<number> {
  const { sql } = cfg;
  const working = repoOf(c.private_repo);
  if (!working) return 0;
  const pub = repoOf(c.public_repo);
  const client = clientOf(cfg, Number(c.installation_id), pub ? [working.repo, pub.repo] : [working.repo]);
  const bot = await appBot(cfg);
  let n = 0;
  const record = async (coords: RepoCoords, i: { before: string; after: string; forced: boolean; pusher: string | null; commits: string[]; lost?: string }) => {
    // A rewrite found by Alembic's own line names what it dropped: the same head after another lost commit is news.
    const id = `sweep:${coords.owner}/${coords.repo}:${i.after}${i.lost ? `:${i.lost}` : ""}`;
    const insert = async (deliveryId: string) => (await sql.query<{ delivery_id: string }>(
      `insert into public.github_events (delivery_id, event, installation_id, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids, source)
       values ($1, 'push', $2, $3, 'refs/heads/main', $4, $5, $6, $7, $8::text[], 'sweep') on conflict (delivery_id) do nothing returning delivery_id`,
      [deliveryId, Number(c.installation_id), `${coords.owner}/${coords.repo}`, i.before, i.after, i.forced, i.pusher, i.commits])).rows.length;
    // The same head seen again against another line (G5 r4 H1: `main` set back to a version judged before, after a
    // restore): its own event, named by the line it is judged against.
    // Looked at again while a save waits and no Door C row is there to end the wait (G5 r5 M-B): a new event, numbered.
    const again = async () => {
      const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.github_events where delivery_id like $1`, [`${id}:${i.before}:%`]);
      return insert(`${id}:${i.before}:${(rows[0]?.n ?? 0) + 1}`);
    };
    n += (await insert(id)) || (!i.lost && working && coords.repo === working.repo ? (await insert(`${id}:${i.before}`)) || (await again()) : 0);
  };
  const swept = async (coords: RepoCoords, head: string) => {
    const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.github_events where delivery_id = $1`, [`sweep:${coords.owner}/${coords.repo}:${head}`]);
    return (rows[0]?.n ?? 0) > 0;
  };
  /**
   * The working repo: an event for this head judged against this line already (G5 r4 H1: never only by the head, so a
   * course whose head went back to a version seen before is looked at again once its line moved).
   */
  const sweptAgainst = async (coords: RepoCoords, head: string, against: string) => {
    const { rows } = await sql.query<{ n: number }>(
      `select count(*)::int as n from public.github_events where source = 'sweep' and lower(repo_full_name) = lower($1) and after_sha = $2 and before_sha = $3`,
      [`${coords.owner}/${coords.repo}`, head, against]);
    return (rows[0]?.n ?? 0) > 0;
  };

  // The working repo, by the same rule as a push (door-c-v3 §2): is the line in the history of the head?
  const head = await client.getRefSha(working, "heads/main");
  const line = c.line_head;
  const isAnc = (a: string, b: string) => client.isAncestor(working, a, b);
  const store = new SqlQueueStore(sql);
  if (head && head !== line) {
    if (!line) {
      // The first look: the head is the line (nothing before it is replayed: it would duplicate items), unless Alembic's
      // newest commit is missing from its history (a rewrite before the first look): then a rewrite, once.
      const base = await firstLookBase(sql, c.id, await newestOwn(sql, client, working, c.id));
      if (base && base !== head && !(await isAnc(base, head))) {
        await record(working, { before: base, after: head, forced: true, lost: base, commits: [head], pusher: (await activityPusher(client, working, bot, head, true)).login });
      } else await store.advanceLine(c.id, null, head);
    } else if (!(await sweptAgainst(working, head, line)) || (await heldWithoutDoorC(sql, c.id))) {
      const listed = await client.listCommits(working, { sha: head, perPage: 100 });
      const at = listed.findIndex((x) => x.sha === line);
      let commits = (at >= 0 ? listed.slice(0, at) : listed).map((x) => x.sha);
      const forced = at < 0 && !(await isAnc(line, head));
      if (forced) commits = [head];
      else if (at < 0) commits = [...commits, INCOMPLETE]; // over 100 commits: the ones not listed may be anyone's
      // Only Alembic's own commits on top of the line (a move whose line wasn't recorded): the line moves, nothing else.
      if (!forced && outsideCommits(commits, await knownShas(sql, c.id)).length === 0) await store.advanceLine(c.id, line, head);
      else await record(working, { before: line, after: head, forced, pusher: (await activityPusher(client, working, bot, head, forced)).login, commits });
    }
  }

  // The public repo.
  if (pub) {
    const ph = await client.getRefSha(pub, "heads/main");
    if (ph && !c.public_head && (!c.ack || c.ack === ph)) {
      // The first look (G5 r1 M4): the head is checked once for private files, never trusted.
      if (await swept(pub, ph)) await recordPublicHead(sql, c.id, ph, null);
      else await record(pub, { before: ZERO_SHA, after: ph, forced: false, pusher: null, commits: [] });
    } else if (ph && ph !== (c.public_head ?? c.ack)) {
      const recorded = (c.public_head ?? c.ack)!;
      if (await swept(pub, ph)) await recordPublicHead(sql, c.id, ph, null);
      else {
        // The commits since the recorded head, each looked at for private files (G5 r1 M2).
        const listed = await client.listCommits(pub, { sha: ph, perPage: 100 });
        const at = listed.findIndex((x) => x.sha === recorded);
        const commits = (at >= 0 ? listed.slice(0, at) : listed).map((x) => x.sha);
        // A full page without the recorded head: the listing is cut short, so the check fails closed (G5 r3 L-3).
        if (at < 0 && listed.length >= 100) commits.push(INCOMPLETE);
        // A Publish commit is Alembic's (Door C still checks it for private files); so is a push the activity record
        // gives to the App; anyone else's push is named.
        let pusher: string | null = bot;
        if (!(await isPublishCommit(sql, c.id, ph))) {
          const a = await activityPusher(client, pub, bot, ph, false);
          pusher = a.app ? bot : a.login;
        }
        await record(pub, { before: recorded, after: ph, forced: false, pusher, commits });
      }
    }
  }
  return n;
}

/**
 * A save waits off the line and no Door C row is there to end the wait (G5 r5 M-B): the sweep looks at the head again,
 * whatever it recorded before, so a wait never lasts for ever on an event judged earlier.
 */
async function heldWithoutDoorC(sql: SqlClient, packageId: string): Promise<boolean> {
  const { rows } = await sql.query<{ v: boolean }>(
    `select exists (select 1 from public.write_queue where package_id = $1 and status = 'retry' and last_error = $2)
        and not exists (select 1 from public.write_queue where package_id = $1 and kind = 'system' and jsonb_typeof(payload->'over') = 'string'
                          and status in ('queued', 'retry', 'processing')) as v`, [packageId, WAITING_FOR_DOOR_C]);
  return rows[0]?.v === true;
}

/** A push Door C couldn't check after many tries: the course's owner and deputy are told (audit r3 MEDIUM-2). */
async function setAside(cfg: DoorCConfig, ev: Ev, why: string, rewrite: { lost: string | null } | null): Promise<void> {
  if (!ev.repo_full_name) return;
  const [owner, name] = ev.repo_full_name.split("/");
  const { rows } = await cfg.sql.query<{ id: string }>(
    `select p.id from public.packages p where lower(p.private_repo->>'owner') = lower($1) and lower(p.private_repo->>'name') = lower($2)`, [owner, name]);
  if (!rows[0]) return;
  if (rewrite && (ev.ref === "refs/heads/main" || ev.ref === null)) {
    // A rewrite Alembic couldn't put back is never let go silently (G5 r2 M-A): the lost version is listed in History
    // (so it can be found and restored while GitHub keeps it), and the owner is told plainly.
    let listed: { name: string; tagged: boolean } | null = null;
    if (rewrite.lost && /^[0-9a-f]{40}$/.test(rewrite.lost)) {
      const kept = (await cfg.sql.query<{ name: string }>(
        `select name from public.course_snapshots where package_id = $1 and commit_sha = $2 and slug in ($3, $4) limit 1`,
        [rows[0].id, rewrite.lost, `before-github-${rewrite.lost.slice(0, 7)}`, `before-github-${rewrite.lost.slice(0, 12)}`])).rows[0];
      if (kept) listed = { name: kept.name, tagged: true };
      else {
        const slug = `before-github-${rewrite.lost}`;
        await cfg.sql.query(
          `insert into public.course_snapshots (package_id, slug, name, commit_sha) values ($1, $2, $3, $4) on conflict (package_id, slug) do nothing`,
          [rows[0].id, slug, `Before changes made on GitHub (${dayName(cfg.now?.() ?? new Date())})`, rewrite.lost]);
        const n = (await cfg.sql.query<{ name: string }>(`select name from public.course_snapshots where package_id = $1 and slug = $2`, [rows[0].id, slug])).rows[0]?.name;
        if (n) listed = { name: n, tagged: false };
      }
    }
    const who = pusherName(ev.pusher_login);
    await raise(cfg.sql, rows[0].id, `force:${ev.after_sha ?? ev.delivery_id}`, {
      title: `Changes made on GitHub by ${who} replaced the course's latest versions, and Alembic couldn't put them back`,
      detail: (!listed
        ? "Look at the course's History for its latest versions, or ask Alembic support for help."
        : listed.tagged
          ? `Nothing is lost: the course as it was is kept as the snapshot “${listed.name}” (Snapshots, on the course overview). Open it to see what changed since, and restore any page from its History.`
          : `The course as it was is listed under Snapshots as “${listed.name}”, but Alembic couldn't keep a named copy of it on GitHub: restore the pages you need from their History soon, or ask Alembic support for help.`).slice(0, 900),
      pusher: who, materials: false,
    }, null, true);
    return;
  }
  await raise(cfg.sql, rows[0].id, `set-aside:${ev.after_sha ?? ev.delivery_id}`, {
    title: "Changes made on GitHub couldn't be checked",
    detail: `Changes made on GitHub by ${ev.pusher_login ?? "someone"} couldn't be checked after several tries (${why.slice(0, 200)}). Look at the pages' History, or ask for help.`,
    pusher: ev.pusher_login ?? "someone", materials: false,
  }, null, true);
}

/**
 * A push to the working repo's `main` set aside after many tries: it is taken as the line (door-c-v3 §2), from the line
 * it was judged against (or the line now, when it failed before that), so saves don't wait on it for ever; the owner
 * was told by `setAside`.
 */
async function acceptSetAside(cfg: DoorCConfig, ev: Ev, judgedAgainst: string | null | undefined): Promise<void> {
  if (!ev.repo_full_name || ev.ref !== "refs/heads/main" || !ev.after_sha || ZERO.test(ev.after_sha) || !ev.before_sha || ZERO.test(ev.before_sha)) return;
  const [owner, name] = ev.repo_full_name.split("/");
  const course = await courseOfRepo(cfg.sql, owner!, name!);
  if (!course?.working) return;
  const store = new SqlQueueStore(cfg.sql);
  const from = judgedAgainst !== undefined ? judgedAgainst : ((await store.line(course.id))?.head ?? null);
  if (from !== ev.after_sha) await store.advanceLine(course.id, from, ev.after_sha);
}
