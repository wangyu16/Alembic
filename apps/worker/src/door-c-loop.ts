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
 * - A force-push that drops Alembic's last commit (history rewritten) is
 *   undone by one forced system row writing the last Alembic state forward
 *   again, and an urgent item names the pusher (§4 force-push restore). The
 *   course as it was is kept as a snapshot first, so no version is lost
 *   (door-c-v3 §2).
 * - Pushes to the PUBLIC repo (door-c-v3 §3): a private-space file there is a
 *   leak (Publish stops, website builds wait, the owner gets the steps); a
 *   person's edits to public folders are reported (Publish brings them in).
 * - The catch-up sweep (door-c-v3 §4) records pushes no webhook reported as
 *   events this same code handles.
 */
import { createHash } from "node:crypto";
import { CompareIncompleteError, getAppBotLogin, GitHubClient, GitHubError, installationTokenSource, treeReader, type RepoCoords } from "@alembic/github-bridge";
import { editActionForPath } from "@alembic/package-contract";
import { pageName, classifyOutside, classifyPushedContent, mapLimit, outsideCommits, READ_CONCURRENCY, SqlQueueStore, undoKey, type PushedFile, type RowFile, type SqlClient } from "@alembic/package-ops";
import { activeProfile, fileKind, inPrivateSpace, isProjectable, isSvgPath, licenceFileNames, MAX_UPLOAD_BYTES } from "@alembic/package-contract";

/** At most this many pushed files are fetched to check per push (the rest are checked again at Publish). */
const MAX_PUSH_CHECKS = 50;
/** A push that fails this many times is set aside (marked processed with its error) instead of blocking the line. */
export const MAX_EVENT_ATTEMPTS = 10;

/** What Door C asks of GitHub (a fake in tests). */
export type DoorCClient = Pick<GitHubClient,
  "compareCommits" | "listTreeEntries" | "getFileAtRef" | "getBlob" | "getTreeArchive" | "isAncestor" | "getRefSha" | "listCommits" | "createTag" | "listBranchActivity">;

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

interface Ev {
  delivery_id: string; repo_full_name: string | null; ref: string | null; before_sha: string | null; after_sha: string | null; forced: boolean;
  pusher_login: string | null; commit_ids: string[]; received_at: string; source: "webhook" | "sweep";
}

async function done(sql: SqlClient, id: string) {
  await sql.query(`update public.github_events set processed_at = now() where delivery_id = $1`, [id]);
}

export async function doorCPass(cfg: DoorCConfig): Promise<number> {
  const { sql } = cfg;
  // Non-push events need nothing yet.
  await sql.query(`update public.github_events set processed_at = now() where processed_at is null and event <> 'push'`);
  const { rows } = await sql.query<Ev>(
    `select delivery_id, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids, received_at::text as received_at, source
       from public.github_events where processed_at is null and event = 'push' order by attempts, received_at limit 20`);
  let n = 0;
  for (const ev of rows) {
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
      const transient = (e instanceof GitHubError && (e.rateLimited || e.status >= 500)) || (e instanceof TypeError && /fetch|network/i.test(e.message));
      const { rows: after } = await sql.query<{ attempts: number }>(
        `update public.github_events set attempts = attempts + $4, last_error = $2,
                processed_at = case when attempts + $4 >= $3 then now() else null end where delivery_id = $1 returning attempts`,
        [ev.delivery_id, msg, MAX_EVENT_ATTEMPTS, transient ? 0 : 1]).catch(() => ({ rows: [] as Array<{ attempts: number }> }));
      if (!transient && (after[0]?.attempts ?? 0) >= MAX_EVENT_ATTEMPTS) await setAside(cfg, ev, msg).catch(() => {});
    }
  }
  return n;
}

/** Handles one push; false when it was already covered (its head isn't recorded as the latest seen). */
async function handlePush(cfg: DoorCConfig, ev: Ev): Promise<boolean> {
  const { sql } = cfg;
  if (!ev.repo_full_name || ev.ref !== "refs/heads/main" || !ev.after_sha || !ev.before_sha || ZERO.test(ev.before_sha)) return true;
  const [owner, name] = ev.repo_full_name.split("/");
  const course = await courseOfRepo(sql, owner!, name!);
  if (!course) return true; // not a course's repo
  const coords: RepoCoords = { owner: owner!, repo: name! };
  const ours = pushedByAlembic(ev.pusher_login, await appBot(cfg));
  if (!course.working) {
    await handlePublicPush(cfg, course.id, clientOf(cfg, Number(course.installation_id), [name!]), coords, ev, ours);
    return true;
  }
  if (ours) return true;
  // A late webhook for a push the sweep already handled (door-c-v3 §4): nothing new to say.
  if (ev.source === "webhook") {
    const { rows: covered } = await sql.query<{ n: number }>(
      `select count(*)::int as n from public.github_events where source = 'sweep' and processed_at is not null
          and lower(repo_full_name) = lower($1) and commit_ids @> array[$2]::text[]`, [ev.repo_full_name, ev.after_sha]);
    if ((covered[0]?.n ?? 0) > 0) return false;
  }

  const outside = outsideCommits(ev.commit_ids, await knownShas(sql, course.id));
  if (outside.length === 0 && !ev.forced) return true; // only Alembic's own commits

  const client = clientOf(cfg, Number(course.installation_id), [name!]);
  // A force-push that kept the last accepted version is compared with that version, never with the head it
  // replaced (which may hold what was undone, or is gone from the history).
  let before = ev.before_sha;
  if (ev.forced) {
    const r = await restoreAfterForcePush(cfg, course.id, client, coords, ev);
    if (r.handled) return true;
    if (r.base) before = r.base;
  }
  await checkPush(cfg, course.id, client, coords, ev, before);
  return true;
}

/** The ordinary Door C check of what a push changed, against `before` (contract v3 §13.6, queue §4). */
async function checkPush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, before: string): Promise<void> {
  const { sql } = cfg;
  const course = { id: packageId };
  const changed = await changedBetween(client, coords, before, ev.after_sha!);
  if (changed.length === 0) return;
  const { entries, truncated: afterTruncated } = await client.listTreeEntries(coords, ev.after_sha!);
  const modeOf = new Map(entries.map((e) => [e.path, e.type === "commit" ? "160000" : e.mode]));
  const verdict = classifyOutside(changed.map((c) => ({ path: c.path, mode: c.status === "removed" ? null : (modeOf.get(c.path) ?? "100644") })));
  const who = pusherName(ev.pusher_login);

  let regenerate: { license: string; owner: string } | null = null;
  let dropStatus: { paths: string[]; owner: string } | null = null;
  // Second stage, by content (contract v3 §13.6): fetch only what the rules look at.
  const shaOf = new Map(entries.map((e) => [e.path, e.sha]));
  const sizeOf = new Map(entries.map((e) => [e.path, (e as { size?: number }).size ?? 0]));
  const relevant = changed.filter((c) => verdict.edits.includes(c.path) && (
    c.path === "alembic.json" || licenceFileNames().has(c.path) || activeProfile.serverOnlyFiles.includes(c.path) ||
    c.status === "removed" || // any deleted file: a chapter part is restored, a status is dropped (round 1 audit M1)
    isSvgPath(c.path) || fileKind(c.path) !== "text"));
  if (relevant.length) {
    const needManifest = relevant.some((c) => c.path === "alembic.json" || c.status === "removed");
    const [mBefore, mAfter] = needManifest
      ? await Promise.all([client.getFileAtRef(coords, "alembic.json", before), client.getFileAtRef(coords, "alembic.json", ev.after_sha!)])
      : [null, null];
    // Bounded (round 1 audit M5): a pushed file over the course limit is undone unread, and at most
    // MAX_PUSH_CHECKS files are fetched per push; the rest are checked again at Publish.
    const tooBig: string[] = [];
    let fetched = 0;
    const files: PushedFile[] = await mapLimit(relevant, READ_CONCURRENCY, async (c) => {
      const sha = shaOf.get(c.path);
      const k = fileKind(c.path);
      const wantBytes = c.status !== "removed" && sha && k !== null && (isSvgPath(c.path) || k !== "text");
      if (wantBytes && (sizeOf.get(c.path) ?? 0) > MAX_UPLOAD_BYTES) { tooBig.push(c.path); return { path: c.path, status: c.status }; }
      if (wantBytes && ++fetched > MAX_PUSH_CHECKS) return { path: c.path, status: c.status };
      return { path: c.path, status: c.status, ...(wantBytes ? { bytes: await client.getBlob(coords, sha!) } : {}) };
    });
    for (const p of tooBig) { verdict.undo.push({ path: p, why: "larger than 4 MB, the most a course file may be" }); verdict.edits = verdict.edits.filter((x) => x !== p); }
    const { rows: own } = await sql.query<{ login: string | null; id: string }>(
      `select pr.github_username as login, pr.id from public.course_members m join public.profiles pr on pr.id = m.user_id where m.package_id = $1 and m.role = 'owner'`, [course.id]);
    const owner0 = own[0];
    const pusherIsOwner = !!(owner0?.login && ev.pusher_login && owner0.login.toLowerCase() === ev.pusher_login.toLowerCase());
    const content = classifyPushedContent({ files, manifestBefore: mBefore, manifestAfter: mAfter ?? mBefore, pathsAfter: new Set(entries.filter((e) => e.type === "blob").map((e) => e.path)), pusherIsOwner });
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
    await new SqlQueueStore(sql).insert({
      packageId: course.id, kind: "system", idem: undoKey(ev.after_sha!), priority: 1, pusher: ev.pusher_login,
      payload: { files, force: true, summary: `Undo changes Alembic can't accept (pushed by ${who})` },
    });
    await raiseUndone();
  }
  // After the undo row (round 1 audit L3): the owner's licence change on GitHub is kept and the licence files regenerated.
  if (regenerate) {
    await new SqlQueueStore(sql).insert({ packageId: course.id, kind: "courseop", idem: `license:${ev.after_sha}`, actorId: regenerate.owner, payload: { files: [], op: { op: "setLicense", license: regenerate.license } } });
  }
  // Files deleted on GitHub lose their status (SITE-TYPE-CONTRACT §7): a file added there later starts as a draft.
  if (dropStatus) {
    await new SqlQueueStore(sql).insert({ packageId: course.id, kind: "courseop", idem: `status:drop:${ev.after_sha}`, actorId: dropStatus.owner,
      payload: { files: [], op: { op: "setStatus", paths: dropStatus.paths.slice(0, 1000), status: "draft", onlyIfGone: true }, summary: "Statuses of files deleted on GitHub dropped" } });
  }
  async function raiseUndone() {
    await raise(sql, course!.id, `undo:${ev.after_sha}`, {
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
      await sql.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`,
        [course.id, path, sha256(text), ev.after_sha]);
    }
  }
  for (const item of editedItems(verdict.edits, statusOf, who, ev.after_sha!)) {
    await raise(sql, course.id, item.dedupe, { ...item.payload, pusher: who, commit: ev.after_sha }, item.target);
  }

  if (verdict.inform.length) {
    await raise(sql, course.id, `github-folder:${ev.after_sha}`, {
      title: `Automation files (.github/) were changed on GitHub by ${who}; they don't run in a course repository and are never published`,
      pusher: who, materials: false,
    }, null);
  }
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

/** Above this many edited files, one push raises one item, not one per file (RC.7). */
export const EDITED_ITEMS_MAX = 20;

/** The "Edited elsewhere" items for a push's ordinary edits. */
/** Who changed the course, as a person reads it: an automated account ("…[bot]") is not a name. */
/** Throws while any change of the course is being processed (write-batching round 5, E3): the event is retried. */
export async function notWhileRecording(sql: SqlClient, packageId: string): Promise<void> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.write_queue where package_id = $1 and status = 'processing'`, [packageId]);
  if ((rows[0]?.n ?? 0) > 0) throw new Error("changes to this course are being saved; checking the push again shortly");
}

/**
 * Of Alembic's candidate last commits (newest finished first: a recovered row's, then the newest other row's), the
 * one newest on the branch: the second only if the first is its ancestor. If GitHub can't answer, the error is
 * thrown, so the push event is handled again later rather than checked against a guess (round 4).
 */
export async function newestOwnCommit(candidates: readonly string[], isAncestor: (commit: string, of: string) => Promise<boolean>): Promise<string | null> {
  const [first, second] = candidates;
  if (!first) return null;
  if (!second) return first;
  return (await isAncestor(first, second)) ? second : first;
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

async function raise(sql: SqlClient, packageId: string, dedupe: string, payload: Record<string, unknown>, target: string | null, interrupt = false) {
  await sql.query(`select public.needs_you_raise($1, 'edited-elsewhere', 'platform', $2, $3::text::jsonb, null, $4, $5)`,
    [packageId, dedupe, JSON.stringify(payload), target, interrupt]);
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
 * The head Door C finished handling (door-c-v3 §1). A push received earlier than the one recorded never moves it
 * back (events are retried out of order).
 */
async function recordSeen(sql: SqlClient, ev: Ev): Promise<void> {
  if (!ev.repo_full_name || ev.ref !== "refs/heads/main" || !ev.after_sha || ZERO.test(ev.after_sha)) return;
  const [owner, name] = ev.repo_full_name.split("/");
  const course = await courseOfRepo(sql, owner!, name!);
  if (!course) return;
  await recordHead(sql, course.id, course.working ? "working" : "public", ev.after_sha, ev.received_at);
}

async function recordHead(sql: SqlClient, packageId: string, side: "working" | "public", head: string, seenAt: string | null): Promise<void> {
  const [h, at] = side === "working" ? ["working_head", "working_seen_at"] : ["public_head", "public_seen_at"];
  await sql.query(
    `insert into public.course_watch (package_id, ${h}, ${at}) values ($1, $2, coalesce($3::text::timestamptz, now()))
     on conflict (package_id) do update set ${h} = excluded.${h}, ${at} = excluded.${at}
      where course_watch.${at} is null or course_watch.${at} <= excluded.${at}`, [packageId, head, seenAt]);
}

/**
 * What a force-push is measured against (door-c-v3 §2): the newest of Alembic's own last commit and the head Door C
 * last accepted from GitHub before this push, unless that head's push was undone (it is never put back).
 */
export async function restoreTarget(sql: SqlClient, packageId: string, receivedAt: string, isAncestor: (commit: string, of: string) => Promise<boolean>): Promise<string | null> {
  const own = await newestOwnCommit(await new SqlQueueStore(sql).lastOwnCommits(packageId), isAncestor);
  const { rows } = await sql.query<{ head: string }>(
    `select w.working_head as head from public.course_watch w
      where w.package_id = $1 and w.working_head is not null and w.working_seen_at < $2::text::timestamptz
        and not exists (select 1 from public.write_queue q where q.package_id = w.package_id and q.kind = 'system' and q.idem_key = 'system:undo:' || w.working_head)`,
    [packageId, receivedAt]);
  const seen = rows[0]?.head ?? null;
  if (!seen || seen === own) return own;
  if (!own) return seen;
  return (await isAncestor(own, seen)) ? seen : own;
}

/** "Nov 13, 2026": a date as the course's people read it. */
const dayName = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" });

/**
 * The course as it was before a rewrite, kept as a snapshot (door-c-v3 §2): every earlier version stays reachable
 * from it. Made once per lost head; handling the push again finds it. Returns its name.
 */
async function keepAsSnapshot(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, target: string): Promise<string> {
  const slug = `before-github-${target.slice(0, 7)}`;
  try {
    await client.createTag(coords, `snapshot/${slug}`, target);
  } catch (e) {
    // 422: the tag is there already (this push handled before), but only if it points where it should.
    if (!(e instanceof GitHubError && e.status === 422) || (await client.getRefSha(coords, `tags/snapshot/${slug}`)) !== target) throw e;
  }
  await cfg.sql.query(
    `insert into public.course_snapshots (package_id, slug, name, commit_sha) values ($1, $2, $3, $4) on conflict (package_id, slug) do nothing`,
    [packageId, slug, `Before changes made on GitHub (${dayName(cfg.now?.() ?? new Date())})`, target]);
  const { rows } = await cfg.sql.query<{ name: string }>(`select name from public.course_snapshots where package_id = $1 and slug = $2`, [packageId, slug]);
  return rows[0]!.name;
}

/**
 * A force-push: if Alembic's last landed commit (or the last head accepted from GitHub) is no longer in the history
 * of the new head, keep the course as it was as a snapshot, then write that state forward again (never `.github/`)
 * as one forced `undo:<head>` system row. Returns true when the push was handled here (restored, or reported for a
 * person to resolve).
 */
async function restoreAfterForcePush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev): Promise<{ handled: boolean; base?: string }> {
  const { sql } = cfg;
  const after = ev.after_sha;
  if (!after) return { handled: false };
  // Not while the committer is recording changes for this course: its newest commit may not be recorded yet, so an
  // older one would be taken as Alembic's last and put back over newer work. The event is handled again shortly.
  await notWhileRecording(sql, packageId);
  // Alembic's own last commit, never a row's `head` (with write batching a row's head is the branch's head when it
  // finished, which can be a commit someone else made: taking it would undo a deliberate force-push).
  const target = await restoreTarget(sql, packageId, ev.received_at, (a, b) => client.isAncestor(coords, a, b));
  if (!target) return { handled: false };
  if (target === after) return { handled: true }; // the head is the last accepted version itself: nothing changed
  const who = pusherName(ev.pusher_login);
  const title = `Changes made on GitHub by ${who} replaced the course's latest versions`;
  const report = (t: string, detail: string) => raise(sql, packageId, `force:${after}`, { title: t, detail: detail.slice(0, 900), pusher: who, materials: false }, null, true);
  try {
    await client.compareCommits(coords, target, after);
    return { handled: false, base: target }; // the target is still in the history: an ordinary push on top of it
  } catch (e) {
    if (e instanceof CompareIncompleteError && e.reason === "too-many-files") return { handled: false, base: target }; // reachable, just large
    if (!(e instanceof CompareIncompleteError) && !(e instanceof GitHubError && e.status === 404)) throw e;
    if (e instanceof GitHubError) {
      await report(title, "Alembic's last saved version can't be found on GitHub any more, so nothing could be put back. Look at the course's History, or ask Alembic support for help.");
      return { handled: true };
    }
  }
  // Nothing is lost: the course as it was stays reachable, under a name the owner can find in History.
  const snapshot = await keepAsSnapshot(cfg, packageId, client, coords, target);
  const kept = `Nothing is lost: the course as it was is kept as the snapshot “${snapshot}”, and what ${who} changed stays in History.`;
  const [mineT, theirsT] = await Promise.all([client.listTreeEntries(coords, target), client.listTreeEntries(coords, after)]);
  const entries = (t: typeof mineT) => new Map(t.entries.filter((e) => e.type !== "tree").map((e) => [e.path, e]));
  const mine = entries(mineT), theirs = entries(theirsT);
  const differ = mineT.truncated || theirsT.truncated ? null : [...new Set([...mine.keys(), ...theirs.keys()])]
    .filter((p) => !p.startsWith(".github/"))
    .filter((p) => `${mine.get(p)?.mode}:${mine.get(p)?.sha}` !== `${theirs.get(p)?.mode}:${theirs.get(p)?.sha}`);
  if (!differ || differ.length > MAX_RESTORE_FILES) {
    await report(title, `${differ ? `${differ.length} files differ` : "The course has too many files"}: too many to put back automatically. Nothing is lost: the course as it was is kept as the snapshot “${snapshot}”; restore it from History to bring it back.`);
    return { handled: true };
  }
  if (differ.length === 0) return { handled: true }; // the same content: nothing to put back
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
  await new SqlQueueStore(sql).insert({
    packageId, kind: "system", idem: undoKey(after), priority: 1, pusher: ev.pusher_login,
    payload: { files, force: true, summary: `Put back the course's latest versions after changes made on GitHub (by ${who})` },
  });
  await report(`${title}; Alembic put them back`, `${files.length} file${files.length === 1 ? "" : "s"} restored. ${kept}`);
  return { handled: true };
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

/**
 * A push to the course's public repo (door-c-v3 §3). Private-space files there are a leak; a person's edits to public
 * folders are reported (Publish's drift step brings them in). Alembic's own pushes (Publish) are checked for leaks
 * only. Nothing here writes the public repo.
 */
async function handlePublicPush(cfg: DoorCConfig, packageId: string, client: DoorCClient, coords: RepoCoords, ev: Ev, pushedByApp: boolean): Promise<void> {
  const { sql } = cfg;
  const after = ev.after_sha!;
  const ours = pushedByApp || (await isPublishCommit(sql, packageId, after));
  const who = pusherName(ev.pusher_login);
  const tree = await client.listTreeEntries(coords, after);
  let changed: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
  if (!ours) {
    try {
      changed = await changedBetween(client, coords, ev.before_sha!, after);
    } catch (e) {
      // The version before is gone (history rewritten): the whole tree is still checked for private files below.
      if (!(e instanceof GitHubError && (e.status === 404 || e.status === 422))) throw e;
    }
  }
  const leaked = [...new Set([
    ...tree.entries.filter((e) => e.type !== "tree" && inPrivateSpace(e.path)).map((e) => e.path),
    // A listing cut short can't show every file: what the push changed is checked too.
    ...(tree.truncated ? changed.filter((c) => c.status !== "removed" && inPrivateSpace(c.path)).map((c) => c.path) : []),
  ])].sort();
  const { rows: open } = await sql.query<{ commits: string[] }>(
    `select leak_commits as commits from public.course_watch where package_id = $1 and leak_found_at is not null and leak_closed_at is null`, [packageId]);
  const was = open[0]?.commits ?? null;
  if (leaked.length) {
    // The first head it was seen at and the latest ones: closing needs all of them gone from the history.
    const commits = was ? [...new Set([...was, after])] : [after];
    const keep = commits.length > 20 ? [commits[0]!, ...commits.slice(-19)] : commits;
    await sql.query(
      `insert into public.course_watch (package_id, leak_paths, leak_commits, leak_found_at) values ($1, $2::text[], $3::text[], now())
       on conflict (package_id) do update set leak_paths = excluded.leak_paths, leak_commits = excluded.leak_commits,
              leak_found_at = case when course_watch.leak_closed_at is null and course_watch.leak_found_at is not null then course_watch.leak_found_at else now() end,
              leak_closed_at = null`, [packageId, leaked.slice(0, 1000), keep]);
    await raise(sql, packageId, `leak:${after}`, {
      title: `Private files are in the public copy of this course on GitHub${ours ? "" : ` (put there by ${who})`}`,
      detail: (`Found: ${names(leaked)}. Publish and website updates are paused until they're gone. What to do: ` +
        "1. Delete these files from the public copy on GitHub, and remove the earlier versions that hold them (Alembic support can help, or replace the public copy with a clean one for you). " +
        "2. Change anything the files reveal, such as passwords or private links. " +
        "Alembic notices when they're gone and turns Publish back on.").slice(0, 900),
      pusher: who, materials: false, leak: true,
    }, null, true);
    return;
  }
  if (was) {
    const still: string[] = [];
    for (const c of was) if (await client.isAncestor(coords, c, after)) still.push(c);
    if (still.length) {
      await raise(sql, packageId, `leak-history:${after}`, {
        title: "The private files are gone from the public copy, but its earlier versions still hold them",
        detail: "Publish stays paused until those earlier versions are removed too (Alembic support can help, or replace the public copy with a clean one for you).",
        pusher: who, materials: false, leak: true,
      }, null, true);
    } else {
      await sql.query(`update public.course_watch set leak_closed_at = now() where package_id = $1 and leak_closed_at is null`, [packageId]);
      await raise(sql, packageId, `leak-closed:${after}`, {
        title: "The private files are gone from the public copy; Publish and website updates work again",
        pusher: who, materials: false,
      }, null);
    }
  }
  if (ours) return;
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

/** A commit a Publish run of the course wrote. */
async function isPublishCommit(sql: SqlClient, packageId: string, sha: string): Promise<boolean> {
  const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.publish_runs where package_id = $1 and public_sha = $2`, [packageId, sha]);
  return (rows[0]?.n ?? 0) > 0;
}

/** Courses the sweep looks at per pass, and how often each course is looked at (door-c-v3 §4). */
export const SWEEP_BATCH = 10;
export const SWEEP_EVERY_MINUTES = 15;

/** Who pushed, from GitHub's activity record: never Alembic's App; a force-push's pusher when asked. */
async function activityPusher(client: DoorCClient, coords: RepoCoords, bot: string | null, forced: boolean): Promise<string | null> {
  try {
    const acts = await client.listBranchActivity(coords, "main", 10);
    const people = acts.filter((a) => a.login && !pushedByAlembic(a.login, bot));
    return (forced ? people.find((a) => a.type === "force_push") : undefined)?.login ?? people[0]?.login ?? null;
  } catch {
    return null; // the pusher is then "someone"
  }
}

interface SweepCourse { id: string; installation_id: string; private_repo: unknown; public_repo: unknown; working_head: string | null; public_head: string | null; ack: string | null }

const repoOf = (v: unknown): RepoCoords | null => {
  const r = (typeof v === "string" ? JSON.parse(v) : v) as { owner?: unknown; name?: unknown } | null;
  return r && typeof r.owner === "string" && typeof r.name === "string" ? { owner: r.owner, repo: r.name } : null;
};

/**
 * The catch-up sweep (door-c-v3 §4): webhooks get lost. A few courses per pass, each at most every 15 minutes: their
 * GitHub heads are compared with the recorded ones (one call per repo), and a push no webhook reported is recorded as
 * an event Door C handles like any other. Returns the number of events recorded.
 */
export async function doorCSweep(cfg: DoorCConfig): Promise<number> {
  const { sql } = cfg;
  const { rows } = await sql.query<SweepCourse>(
    `select p.id, i.installation_id::text as installation_id, p.private_repo, p.public_repo, w.working_head, w.public_head, a.public_sha as ack
       from public.packages p join public.course_installations i on i.package_id = p.id
       left join public.course_watch w on w.package_id = p.id
       left join public.public_acknowledged a on a.package_id = p.id
      where p.private_repo is not null and p.archived_at is null
        and (w.swept_at is null or w.swept_at < now() - make_interval(mins => $1))
        and not exists (select 1 from public.write_queue q where q.package_id = p.id and q.status = 'processing')
        and not exists (select 1 from public.github_events e where e.processed_at is null and e.event = 'push' and (
              lower(e.repo_full_name) = lower((p.private_repo->>'owner') || '/' || (p.private_repo->>'name'))
           or lower(e.repo_full_name) = lower((p.public_repo->>'owner') || '/' || (p.public_repo->>'name'))))
      order by w.swept_at asc nulls first, p.id limit $2`, [SWEEP_EVERY_MINUTES, SWEEP_BATCH]);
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
  const record = async (coords: RepoCoords, i: { before: string; after: string; forced: boolean; pusher: string | null; commits: string[] }) => {
    const { rows } = await sql.query<{ delivery_id: string }>(
      `insert into public.github_events (delivery_id, event, installation_id, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids, source)
       values ($1, 'push', $2, $3, 'refs/heads/main', $4, $5, $6, $7, $8::text[], 'sweep') on conflict (delivery_id) do nothing returning delivery_id`,
      [`sweep:${coords.owner}/${coords.repo}:${i.after}`, Number(c.installation_id), `${coords.owner}/${coords.repo}`, i.before, i.after, i.forced, i.pusher, i.commits]);
    n += rows.length;
  };
  const swept = async (coords: RepoCoords, head: string) => {
    const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.github_events where delivery_id = $1`, [`sweep:${coords.owner}/${coords.repo}:${head}`]);
    return (rows[0]?.n ?? 0) > 0;
  };

  // The working repo.
  const head = await client.getRefSha(working, "heads/main");
  if (head && !c.working_head) await recordHead(sql, c.id, "working", head, null); // the baseline: nothing before it is replayed
  else if (head && head !== c.working_head) {
    if (await swept(working, head)) await recordHead(sql, c.id, "working", head, null);
    else {
      const listed = await client.listCommits(working, { sha: head, perPage: 100 });
      const at = listed.findIndex((x) => x.sha === c.working_head);
      let commits = (at >= 0 ? listed.slice(0, at) : listed).map((x) => x.sha);
      let forced = false;
      if (at < 0) {
        forced = !(await client.isAncestor(working, c.working_head!, head));
        if (!forced) commits = [...commits, "(more)"]; // over 100 commits: the ones not listed may be anyone's
      }
      const known = await knownShas(sql, c.id);
      if (!forced && outsideCommits(commits, known).length === 0) await recordHead(sql, c.id, "working", head, null);
      else {
        await record(working, { before: c.working_head!, after: head, forced, pusher: await activityPusher(client, working, bot, forced), commits });
      }
    }
  }

  // The public repo.
  if (pub) {
    const ph = await client.getRefSha(pub, "heads/main");
    const recorded = c.public_head ?? c.ack;
    if (ph && !recorded) await recordHead(sql, c.id, "public", ph, null);
    else if (ph && ph !== recorded) {
      if (await swept(pub, ph)) await recordHead(sql, c.id, "public", ph, null);
      else {
        // A Publish commit is Alembic's (Door C still checks it for private files); anyone else's push is named.
        const pusher = (await isPublishCommit(sql, c.id, ph)) ? bot : await activityPusher(client, pub, bot, false);
        await record(pub, { before: recorded!, after: ph, forced: false, pusher, commits: [] });
      }
    }
  }
  return n;
}

/** A push Door C couldn't check after many tries: the course's owner and deputy are told (audit r3 MEDIUM-2). */
async function setAside(cfg: DoorCConfig, ev: Ev, why: string): Promise<void> {
  if (!ev.repo_full_name) return;
  const [owner, name] = ev.repo_full_name.split("/");
  const { rows } = await cfg.sql.query<{ id: string }>(
    `select p.id from public.packages p where lower(p.private_repo->>'owner') = lower($1) and lower(p.private_repo->>'name') = lower($2)`, [owner, name]);
  if (!rows[0]) return;
  await raise(cfg.sql, rows[0].id, `set-aside:${ev.after_sha ?? ev.delivery_id}`, {
    title: "Changes made on GitHub couldn't be checked",
    detail: `A push by ${ev.pusher_login ?? "someone"} couldn't be checked after several tries (${why.slice(0, 200)}). Look at the course's recent changes on GitHub, or ask for help.`,
    pusher: ev.pusher_login ?? "someone", materials: false,
  }, null, true);
}
