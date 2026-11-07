import "server-only";
/**
 * Adapt, Suggest back, Update available: the server side (docs/specs/v3/adapt-suggest-update-v3.md). The rules are in
 * package-ops (upstream-v3) and the database functions (migration 0079); this reads the repositories and queues the
 * writes. Every change to a course goes through the queue and the version rule, as the person deciding it.
 *
 * The original's public repository is read with the READER's GitHub installation (the adapting person's, or the
 * adapted course's), never the original owner's (audit r1 M3): public files are readable by any installation.
 */
import { randomUUID } from "node:crypto";
import { can, LicenseSchema, type Role } from "@alembic/package-contract";
import {
  acceptSummary, adaptLicenceCheck, buildSuggestion, planAccept, type AcceptPlan, MAX_SYNC_BYTES, MAX_SYNC_FILES, changedSinceBase, combineSize, combineTask, enqueueSync, followMoves, linkFromRecord, notCopied,
  relicenceCheck, sha256Text, takeSummary, updateKey, UPSTREAM_RECORD, type LineageEntry, type PendingRow, type RowFile, type SuggestionFile,
  type UpstreamSnapshot,
} from "@alembic/package-ops";
import { clientForCourse } from "@/lib/github";
import { GitHubError, gitBlobSha, treeReader, TreeTooManyFilesError, type GitHubClient } from "@alembic/github-bridge";
import { createServiceClient } from "@/lib/supabase/service";
import { directDb } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { courseLicences } from "@/lib/site-type-words";
import { queueAssistantJob } from "@/lib/assistant-jobs";
import type { UpstreamRead } from "@/lib/adapt-course";

/** The most files and bytes one adaptation reads from the original. */
export const MAX_ADAPT_FILES = 2000;
export const MAX_ADAPT_BYTES = 150 * 1024 * 1024;

type Sql = NonNullable<ReturnType<typeof directDb>>;
/** What reading a repository needs: many files come as ONE archive of the tree (GitHub budget, found live 2026-11-07). */
export type PublicReader = Pick<GitHubClient, "getBlob" | "getFileAtRef" | "listTreeEntries" | "getTreeArchive">;

/** Files read one by one, at most, when a tree's archive can't be had (or a file in it doesn't match). */
export const BLOB_READS_MAX = 300;

/** Up to this many files are read one by one; more come from the tree's archive. */
export const FEW = 20;

/** The message when a repository's files can't be read within the budget. */
const CANT_READ = "That course's files can't be read right now. Please try again later.";

/**
 * Many files of one repository at one commit: the tree listed once, its files from ONE archive (`treeReader`), a file
 * read by itself only when the archive lacks it or differs. Past BLOB_READS_MAX single reads it refuses
 * (TreeTooManyFilesError): a whole course is never read file by file.
 */
export function manyFiles(client: PublicReader, coords: { owner: string; repo: string }, expected = Infinity) {
  // A handful of files are cheaper read one by one than as the whole tree's archive.
  if (expected <= FEW) {
    return {
      bytes: (sha: string, path: string) => client.getFileAtRef(coords, path, sha).then((t) => (t === null ? null : new TextEncoder().encode(t))),
      text: (sha: string, path: string) => client.getFileAtRef(coords, path, sha),
      blob: (_sha: string, _path: string, blobSha: string) => client.getBlob(coords, blobSha),
    };
  }
  const read = treeReader(client, coords, { archiveMaxBytes: MAX_ADAPT_BYTES, blobReadsMax: BLOB_READS_MAX });
  let single = 0;
  return {
    bytes: (sha: string, path: string) => read(sha, path),
    text: async (sha: string, path: string) => { const b = await read(sha, path); return b === null ? null : new TextDecoder().decode(b); },
    /** A file whose blob id is known (published_files): the archive's bytes when they match it, else that blob, bounded. */
    blob: async (sha: string, path: string, blobSha: string) => {
      const b = await read(sha, path);
      if (b && gitBlobSha(b) === blobSha) return b;
      if (++single > BLOB_READS_MAX) throw new TreeTooManyFilesError(single);
      return client.getBlob(coords, blobSha);
    },
  };
}

/** The adapted course's own files at a commit, the same way (its working repo through its installation). */
function courseFiles(c: NonNullable<Awaited<ReturnType<typeof courseRepo>>>, expected: number) {
  if (expected <= FEW) return (sha: string, path: string) => c.repo.readFile(sha, path);
  const many = manyFiles(c.client, { owner: c.owner, repo: c.name });
  return (sha: string, path: string) => many.text(sha, path);
}

const licenceLabel = (id: string) => courseLicences().choices.find((c) => c.id === id)?.label ?? id;
const SAID = new Set(["22023", "42501", "P0001"]);
/** A plain message for the person: the database's own words for a refusal it explains, never a raw failure (audit r1 L10). */
function plain(e: unknown, fallback = "That didn't work. Please try again."): string {
  const x = e as { code?: string; message?: string };
  return x?.code && SAID.has(x.code) && x.message && x.message.length < 300 ? x.message : fallback;
}

/** "GitHub is busy for a moment" in the words used elsewhere, when that is why something failed (blind round A LOW). */
export function githubBusyMessage(e: unknown): string | null {
  const busy = e instanceof GitHubError && e.rateLimited;
  if (!busy) return null;
  const at = e.retryAt ? e.retryAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago", timeZoneName: "short" }) : null;
  return `GitHub is busy for a moment${at ? `: please try again after ${at}` : "; please try again in a few minutes"}.`;
}

async function roleOf(sql: Sql, packageId: string, userId: string): Promise<Role> {
  const { rows } = await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2) as r`, [packageId, userId]);
  return (rows[0]?.r ?? "none") as Role;
}

async function personName(sql: Sql, userId: string | null): Promise<string> {
  if (!userId) return "";
  const { rows } = await sql.query<{ n: string | null }>(`select coalesce(display_name, github_username) as n from public.profiles where id = $1`, [userId]);
  return rows[0]?.n ?? "";
}

/** The original's last Publish: its public head (null: never published). */
async function lastPublicSha(sql: Sql, packageId: string): Promise<string | null> {
  const { rows } = await sql.query<{ s: string | null }>(
    `select public_sha as s from public.publish_runs where package_id = $1 and status in ('committed', 'site-built', 'site-failed') and public_sha is not null
      order by committed_at desc nulls last limit 1`, [packageId]);
  return rows[0]?.s ?? null;
}

/** The original's public repository (the one its Publish recorded), read with `reader`. */
async function publicSide(upstreamId: string, reader: PublicReader | null) {
  const admin = createServiceClient();
  if (!admin || !reader) return null;
  const { data } = await admin.from("packages").select("public_repo").eq("id", upstreamId).maybeSingle();
  const pub = data?.public_repo as { owner: string; name: string } | null | undefined;
  if (!pub?.owner || !pub.name) return null;
  return { client: reader, coords: { owner: pub.owner, repo: pub.name } };
}

/** The adapted course's own installation, as the reader of its original's public files. */
async function readerOf(packageId: string): Promise<PublicReader | null> {
  const admin = createServiceClient();
  const c = admin ? await clientForCourse(admin, packageId) : null;
  return c?.client ?? null;
}

/**
 * The original's licence in its published settings now: `none` when it has no Publish, `unreadable` when it has one but
 * its licence can't be read now (audit r2 LOW 1: then nothing is taken).
 */
type Published = { state: "none" } | { state: "unreadable" } | { state: "read"; licence: string };
async function publishedLicence(sql: Sql, upstreamId: string, reader: PublicReader | null): Promise<Published> {
  const sha = await lastPublicSha(sql, upstreamId);
  if (!sha) return { state: "none" };
  const side = await publicSide(upstreamId, reader);
  if (!side) return { state: "unreadable" };
  try {
    const l = (JSON.parse((await side.client.getFileAtRef(side.coords, "alembic.json", sha)) ?? "null") as { license?: unknown } | null)?.license;
    return typeof l === "string" && l ? { state: "read", licence: l } : { state: "unreadable" };
  } catch { return { state: "unreadable" }; }
}

/** The adapted course's own licence (its settings at the head), or null. */
async function copyLicence(packageId: string): Promise<string | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  try {
    const l = (JSON.parse((await c.repo.readFile(await c.repo.head(), "alembic.json")) ?? "null") as { license?: unknown } | null)?.license;
    return typeof l === "string" ? l : null;
  } catch { return null; }
}

/**
 * May the original's text come into the copy now (audit r1 M1)? Its licence as recorded and as published now must
 * allow adapting, and the copy's licence must be one the original's allows. Null, or why not.
 */
async function licenceRefusal(sql: Sql, packageId: string, link: { upstreamId: string; licence: string; adoptedLicence: string }, reader: PublicReader | null): Promise<string | null> {
  const recorded = adaptLicenceCheck(link.licence);
  if (!recorded.ok) return `The original's licence no longer allows taking its text: ${recorded.reason}`;
  const pub = await publishedLicence(sql, link.upstreamId, reader);
  if (pub.state === "unreadable") return "The original's licence can't be read right now, so nothing was taken. Please try again later.";
  const now = pub.state === "read" ? pub.licence : null;
  if (now !== null && now !== link.licence) {
    const n = adaptLicenceCheck(now);
    if (!n.ok) return `The original's licence no longer allows taking its text: ${n.reason}`;
  }
  const mine = await copyLicence(packageId);
  if (mine === null) return "This course's licence can't be read right now. Please try again.";
  // The licence the course was adapted under, the original's as recorded and as published now: each must allow this
  // course's licence (fail-closed, audit r2 M-C).
  for (const original of new Set([link.adoptedLicence, link.licence, now ?? link.licence])) {
    const r = relicenceCheck(original, mine);
    if (!r.ok) return r.reason;
  }
  return null;
}

/* -------------------------------------------------------------------------- *
 * Adapting (§2)
 * -------------------------------------------------------------------------- */

/**
 * The original as published, read with the adapting person's own installation (`reader`), or why it can't be adapted.
 * Sizes are added up while reading and reading stops at the limit (audit r1 M2).
 */
export async function readUpstream(upstreamId: string, reader?: PublicReader | null): Promise<UpstreamRead> {
  const admin = createServiceClient();
  const sql = directDb();
  if (!admin || !sql) return { ok: false, message: "Courses can't be adapted on this server yet." };
  if (!reader) return { ok: false, message: "Connect GitHub first (in the New course box), then adapt the course again." };
  const { data: p } = await admin.from("packages").select("id, title, owner_id, archived_at, private_repo, public_repo, schema:manifest->schemaVersion").eq("id", upstreamId).maybeSingle();
  if (!p || !p.private_repo) return { ok: false, message: "That course can't be found." };
  if (p.archived_at) return { ok: false, message: "That course was archived by its owner, so it can't be adapted." };
  if (Number(p.schema) !== 3) return { ok: false, message: "That course was made with an earlier version of Alembic and can't be adapted this way." };
  const sha = await lastPublicSha(sql, upstreamId);
  if (!sha || !p.public_repo) return { ok: false, message: "That course hasn't been published yet: only published courses can be adapted." };
  const pubRepo = p.public_repo as { owner: string; name: string };
  const side = await publicSide(upstreamId, reader);
  if (!side) return { ok: false, message: "That course can't be reached right now. Please try again later." };
  // The whole published tree: one listing and one archive (General Chemistry read file by file spent an installation's
  // hourly allowance, 2026-11-07).
  const files = manyFiles(side.client, side.coords);
  let manifest: Record<string, unknown> | null;
  try {
    manifest = JSON.parse((await files.text(sha, "alembic.json")) ?? "null") as Record<string, unknown> | null;
  } catch (e) {
    if (!(e instanceof SyntaxError)) return { ok: false, message: CANT_READ };
    manifest = null;
  }
  if (!manifest || typeof manifest !== "object") return { ok: false, message: "That course's published settings can't be read." };
  const licence = typeof manifest.license === "string" ? manifest.license : "";
  const lic = adaptLicenceCheck(licence);
  if (!lic.ok) return { ok: false, message: lic.reason };
  const { rows } = await sql.query<{ path: string; blob_sha: string }>(`select path, blob_sha from public.published_files where package_id = $1 order by path`, [upstreamId]);
  const wanted = rows.filter((r) => !notCopied(r.path));
  if (wanted.length > MAX_ADAPT_FILES) return { ok: false, message: `That course has more than ${MAX_ADAPT_FILES} published files: too many to adapt in one go.` };
  let total = 0;
  let over = false;
  const read: Array<readonly [string, Uint8Array]> = [];
  try {
    for (const r of wanted) {
      const b = await files.blob(sha, r.path, r.blob_sha);
      total += b.length;
      if (total > MAX_ADAPT_BYTES) { over = true; break; } // no further file is read past the limit
      read.push([r.path, b] as const);
    }
  } catch {
    return { ok: false, message: CANT_READ };
  }
  if (over) return { ok: false, message: "That course is too large to adapt in one go." };
  const snapshot: UpstreamSnapshot = {
    packageId: upstreamId, title: p.title as string, ownerName: await personName(sql, p.owner_id as string | null), publicSha: sha, licence,
    publicManifest: manifest, files: new Map(read),
    ...(pubRepo ? { siteUrl: `https://${pubRepo.owner.toLowerCase()}.github.io/${pubRepo.name}/` } : {}),
  };
  return { ok: true, snapshot, ownerId: (p.owner_id as string | null) ?? null };
}

/**
 * The course a person means by an address they pasted: its website (https://<owner>.github.io/<repo>/…), its public
 * repository on GitHub, an Alembic link (/p/<id>, /workspace/<id>, /e/<shared element>), or its id. Only courses that
 * can be adapted are found: v3, published, not archived (audit r1 L8). Null: not found.
 */
export async function resolveCourseAddress(input: string): Promise<{ id: string; title: string; ownerName: string } | null> {
  const sql = directDb();
  const raw = input.trim().slice(0, 500);
  if (!sql || !raw) return null;
  let id: string | null = /^pkg-[a-z0-9-]{1,60}$/.test(raw) ? raw : null;
  let repo: { owner: string; name: string } | null = null;
  if (!id) {
    let u: URL | null = null;
    try { u = new URL(raw.startsWith("/") ? `https://alembic.invalid${raw}` : /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { u = null; }
    if (!u) return null;
    let seg: string[];
    try { seg = u.pathname.split("/").filter(Boolean).map(decodeURIComponent); } catch { return null; }
    const host = u.hostname.toLowerCase();
    if (host.endsWith(".github.io") && seg[0]) repo = { owner: host.slice(0, -".github.io".length), name: seg[0] };
    else if (host === "github.com" && seg[0] && seg[1]) repo = { owner: seg[0], name: seg[1].replace(/\.git$/, "") };
    else if ((seg[0] === "p" || seg[0] === "workspace") && seg[1] && /^pkg-[a-z0-9-]{1,60}$/.test(seg[1])) id = seg[1];
    else if (seg[0] === "e" && seg[1]) {
      const { rows } = await sql.query<{ package_id: string }>(`select package_id from public.shared_elements where id = $1`, [seg[1]]);
      id = rows[0]?.package_id ?? null;
    }
  }
  const adaptable = `p.archived_at is null and p.manifest ->> 'schemaVersion' = '3'
    and exists (select 1 from public.publish_runs r where r.package_id = p.id and r.status in ('committed', 'site-built', 'site-failed') and r.public_sha is not null)`;
  const { rows } = id
    ? await sql.query<{ id: string; title: string; owner_id: string | null }>(`select p.id, p.title, p.owner_id from public.packages p where p.id = $1 and ${adaptable}`, [id])
    : repo
      ? await sql.query<{ id: string; title: string; owner_id: string | null }>(
        `select p.id, p.title, p.owner_id from public.packages p where ${adaptable}
            and lower(p.public_repo ->> 'owner') = lower($1) and lower(p.public_repo ->> 'name') = lower($2) limit 1`, [repo.owner, repo.name])
      : { rows: [] };
  const r = rows[0];
  return r ? { id: r.id, title: r.title, ownerName: await personName(sql, r.owner_id) } : null;
}

/** Record a new adaptation's link and lineage, and its texts' first versions (the version rule's bases). */
export async function linkAdapted(actorId: string, i: { packageId: string; upstream: UpstreamSnapshot; ownerId: string | null; lineage: LineageEntry[]; head: string; texts: Array<{ path: string; text: string }> }): Promise<void> {
  const sql = directDb();
  if (!sql) throw new Error("no database");
  await sql.query(`select public.upstream_link_record($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb)`,
    [i.packageId, i.upstream.packageId, i.upstream.title, i.ownerId, actorId, i.upstream.publicSha, i.upstream.licence, JSON.stringify(i.lineage)]);
  await sql.query(
    `insert into public.doc_versions (package_id, path, version, commit_sha)
     select $1, x.path, x.version, $2 from jsonb_to_recordset($3::text::jsonb) as x(path text, version text) on conflict do nothing`,
    [i.packageId, i.head, JSON.stringify(i.texts.map((t) => ({ path: t.path, version: sha256Text(t.text) })))]);
}

/**
 * A link lost from the database, rebuilt from the course's own `.alembic/upstream.json` (audit r1 L9): by its owner,
 * when Course sharing finds no link. True when one was rebuilt.
 */
export async function rebuildLink(packageId: string, actorId: string): Promise<boolean> {
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c || (await roleOf(sql, packageId, actorId)) !== "owner") return false;
  const rec = linkFromRecord(await c.repo.readFile(await c.repo.head(), UPSTREAM_RECORD).catch(() => null));
  if (!rec || rec.upstream.packageId === packageId || !adaptLicenceCheck(rec.upstream.licence).ok) return false;
  // The record must name a Publish the original really made (audit r2 M-A): a file anyone with the repository can
  // write never links a course to one it wasn't adapted from.
  const { rows: run } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.publish_runs where package_id = $1 and public_sha = $2 and status in ('committed', 'site-built', 'site-failed')`,
    [rec.upstream.packageId, rec.upstream.publicSha]);
  if (!run[0] || run[0].n < 1) return false;
  const { rows } = await sql.query<{ owner_id: string | null }>(`select owner_id from public.packages where id = $1`, [rec.upstream.packageId]);
  try {
    await sql.query(`select public.upstream_link_record($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb)`,
      [packageId, rec.upstream.packageId, rec.upstream.title, rows[0]?.owner_id ?? null, actorId, rec.upstream.publicSha, rec.upstream.licence, JSON.stringify(rec.lineage)]);
    return true;
  } catch { return false; }
}

/* -------------------------------------------------------------------------- *
 * The link, as the course's pages show it
 * -------------------------------------------------------------------------- */

export interface UpstreamLink {
  upstreamId: string; title: string; ownerName: string; adaptedAt: string; licence: string; adoptedLicence: string; archived: boolean; siteUrl: string | null;
  files: Array<LineageEntry & { removedNoticed: boolean }>;
}

export async function upstreamLink(packageId: string): Promise<UpstreamLink | null> {
  const sql = directDb();
  if (!sql) return null;
  const { rows } = await sql.query<{ upstream_id: string; upstream_title: string; upstream_owner: string | null; adapted_at: string; licence: string; adopted_licence?: string; archived: boolean | null; public_repo: { owner: string; name: string } | null }>(
    `select u.upstream_id, u.upstream_title, u.upstream_owner, u.adapted_at::text, u.licence, u.adopted_licence, (p.archived_at is not null or p.id is null) as archived, p.public_repo
       from public.course_upstreams u left join public.packages p on p.id = u.upstream_id where u.package_id = $1`, [packageId]);
  const r = rows[0];
  if (!r) return null;
  const { rows: f } = await sql.query<{ file_key: string; upstream_path: string; local_path: string; upstream_version: string; local_version: string; is_binary: boolean; removed_noticed: boolean }>(
    `select * from public.upstream_files where package_id = $1 order by local_path`, [packageId]);
  return {
    upstreamId: r.upstream_id, title: r.upstream_title, ownerName: await personName(sql, r.upstream_owner), adaptedAt: r.adapted_at, licence: r.licence, adoptedLicence: r.adopted_licence ?? r.licence,
    archived: r.archived === true, siteUrl: r.public_repo ? `https://${r.public_repo.owner.toLowerCase()}.github.io/${r.public_repo.name}/` : null,
    files: f.map((x) => ({ key: x.file_key, upstreamPath: x.upstream_path, localPath: x.local_path, upstreamVersion: x.upstream_version, localVersion: x.local_version, binary: x.is_binary, removedNoticed: x.removed_noticed })),
  };
}

/** The course's linked files changed here since their base, with their current text: what may be suggested back. */
export async function suggestable(packageId: string, link: UpstreamLink): Promise<Array<{ link: LineageEntry; text: string }>> {
  const c = await courseRepo(packageId);
  if (!c) return [];
  const head = await c.repo.head();
  const texts = new Map<string, string | null>();
  const want = link.files.filter((x) => !x.binary);
  const read = courseFiles(c, want.length);
  for (const f of want) texts.set(f.localPath, await read(head, f.localPath));
  const versions = new Map([...texts].map(([p, t]) => [p, t === null ? null : textVersion(t)]));
  return changedSinceBase(link.files, versions).map((l) => ({ link: l, text: texts.get(l.localPath)! }));
}

/* -------------------------------------------------------------------------- *
 * Update available (§4)
 * -------------------------------------------------------------------------- */

/** The original's changes not yet taken or kept. Takes that finished are settled first (audit r1 M6). */
export async function pendingUpdates(packageId: string): Promise<PendingRow[]> {
  const sql = directDb();
  if (!sql) return [];
  await sql.query(`select public.upstream_takes_settle($1)`, [packageId]);
  return (await sql.query<PendingRow>(`select * from public.upstream_pending($1)`, [packageId])).rows;
}

const raise = (sql: Sql, packageId: string, key: string, payload: Record<string, unknown>) =>
  sql.query(`select public.needs_you_raise($1, 'update', 'platform', $2, $3::text::jsonb, null, null, false, '{}'::uuid[], false)`, [packageId, key, JSON.stringify(payload)]);

/**
 * Bring the course's Update available item and one-time notices up to date (when its owner or deputy opens it).
 * Database only, except once after each Publish of the original: its licence and moved files are read then.
 */
export async function refreshUpstream(packageId: string, actorId: string): Promise<void> {
  const sql = directDb();
  if (!sql) return;
  const { rows } = await sql.query<{ upstream_id: string; upstream_title: string; licence: string; checked_public_sha: string | null; archived: boolean }>(
    `select u.upstream_id, u.upstream_title, u.licence, u.checked_public_sha, (p.archived_at is not null or p.id is null) as archived
       from public.course_upstreams u left join public.packages p on p.id = u.upstream_id where u.package_id = $1`, [packageId]);
  const link = rows[0];
  if (!link) return;
  const title = link.upstream_title;
  if (link.archived) {
    await raise(sql, packageId, "upstream-notice:archived", { from: "upstream-notice", title: `“${title}” was archived by its owner`, detail: "Your course is unchanged. Updates and suggestions between the two have stopped." });
  }
  const sha = link.archived ? null : await lastPublicSha(sql, link.upstream_id);
  if (sha && sha !== link.checked_public_sha) {
    try {
      await afterOriginalPublished(sql, packageId, actorId, link.upstream_id, title, link.licence, sha);
    } catch (e) {
      console.error("upstream refresh:", (e as Error).message); // checked again next time
    }
  }
  const pending = link.archived ? [] : (await pendingUpdates(packageId)).filter((r) => !r.taking);
  const key = pending.length ? updateKey(pending) : null;
  await sql.query(`update public.needs_you set state = 'obsolete' where package_id = $1 and kind = 'update' and payload ->> 'from' = 'upstream'
                    and state in ('waiting', 'shown') and dedupe_key is distinct from $2`, [packageId, key]);
  if (!key) return;
  const changed = pending.filter((r) => r.change === "changed").length;
  const removed = pending.length - changed;
  const detail = [changed ? `${changed} ${changed === 1 ? "page has" : "pages have"} new text` : "", removed ? `${removed} no longer on its website (your ${removed === 1 ? "copy keeps it" : "copies keep them"})` : ""].filter(Boolean).join("; ");
  await raise(sql, packageId, key, { from: "upstream", title: changed ? `New text in “${title}”, the course you adapted` : `“${title}” took pages off its website`, detail, changed, removed });
}

/** After the original published again: a changed licence is a one-time notice; files it moved are followed by uid. */
async function afterOriginalPublished(sql: Sql, packageId: string, actorId: string, upstreamId: string, title: string, licence: string, sha: string): Promise<void> {
  const reader = await readerOf(packageId);
  const side = await publicSide(upstreamId, reader);
  if (!side) return;
  let now: string | null = null;
  try { const l = (JSON.parse((await side.client.getFileAtRef(side.coords, "alembic.json", sha)) ?? "null") as { license?: unknown } | null)?.license; now = typeof l === "string" && l ? l : null; } catch { now = null; }
  // Its licence can't be read now: checked again next time, never skipped (audit r2 LOW 3).
  if (now === null) return;
  if (now && now !== licence) {
    // Only a known licence id is recorded (it bounds this course's licence); anything else is said, never stored (audit r1 L5).
    const known = LicenseSchema.safeParse(now).success;
    await raise(sql, packageId, `upstream-notice:licence:${known ? now : "unknown"}`, {
      from: "upstream-notice", title: known ? `“${title}” changed its licence to ${licenceLabel(now)}` : `“${title}” changed its licence`,
      detail: known ? "Your course keeps its own licence. What you take from the original from now on comes under its new licence."
        : "Its new licence isn't one Alembic knows, so its updates can't be taken until that changes.",
    });
    if (known) await sql.query(`update public.course_upstreams set licence = $2 where package_id = $1`, [packageId, now]);
  }
  const pending = await pendingUpdates(packageId);
  if (pending.some((r) => r.change === "removed" && r.file_key.startsWith("uid:"))) {
    const { rows } = await sql.query<{ path: string; blob_sha: string }>(
      `select pf.path, pf.blob_sha from public.published_files pf
        where pf.package_id = $1 and pf.version is not null
          and not exists (select 1 from public.upstream_files f where f.package_id = $2 and f.upstream_path = pf.path)
        order by pf.path limit 30`, [upstreamId, packageId]);
    const unlinked: Array<{ path: string; text: string }> = [];
    const wanted = rows.filter((x) => !notCopied(x.path));
    const pub = manyFiles(side.client, side.coords, wanted.length);
    for (const r of wanted) unlinked.push({ path: r.path, text: new TextDecoder().decode(await pub.blob(sha, r.path, r.blob_sha)) });
    const moves = followMoves(pending, unlinked);
    if (moves.size && can(await roleOf(sql, packageId, actorId), "update.take")) {
      await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify([...moves].map(([key, upstreamPath]) => ({ key, upstreamPath })))]);
    }
  }
  await sql.query(`update public.course_upstreams set checked_public_sha = $2 where package_id = $1`, [packageId, sha]);
}

export type Decision = { ok: true; message: string } | { ok: false; message: string };

async function decider(sql: Sql, packageId: string, actorId: string): Promise<string | null> {
  return can(await roleOf(sql, packageId, actorId), "update.take") ? null : "Only the course's owner or deputy takes updates from the original.";
}

/**
 * Take: the original's text replaces each chosen file (the course's version stays in History). The new bases are
 * recorded only once the write has landed (audit r1 M6): until then the files show as being taken.
 */
export async function takeUpdates(packageId: string, actorId: string, keys: readonly string[]): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  const refused = await decider(sql, packageId, actorId);
  if (refused) return { ok: false, message: refused };
  const link = await upstreamLink(packageId);
  if (!link) return { ok: false, message: "This course wasn't adapted from another." };
  if (link.archived) return { ok: false, message: "The original was archived: its updates can't be taken." };
  const reader = await readerOf(packageId);
  const lic = await licenceRefusal(sql, packageId, link, reader);
  if (lic) return { ok: false, message: lic };
  const chosen = (await pendingUpdates(packageId)).filter((r) => keys.includes(r.file_key) && r.change === "changed" && !r.is_binary && !r.taking);
  if (!chosen.length) return { ok: false, message: "Nothing to take: choose updated documents." };
  const side = await publicSide(link.upstreamId, reader);
  const c = await courseRepo(packageId);
  if (!side || !c) return { ok: false, message: "The original or this course can't be reached right now. Please try again." };
  const { rows: pf } = await sql.query<{ path: string; blob_sha: string; version: string }>(
    `select path, blob_sha, version from public.published_files where package_id = $1 and path = any ($2::text[])`, [link.upstreamId, chosen.map((r) => r.upstream_path)]);
  const blobOf = new Map(pf.map((r) => [r.path, r]));
  const head = await c.repo.head();
  const files: RowFile[] = [];
  const taking: Array<{ key: string; upstreamVersion: string; localVersion: string; path: string; bytes: number }> = [];
  const gone: string[] = [];
  const publicSha = await lastPublicSha(sql, link.upstreamId);
  if (!publicSha) return { ok: false, message: "The original's files can't be read right now. Please try again." };
  const pubFiles = manyFiles(side.client, side.coords, chosen.length);
  const mine = courseFiles(c, chosen.length);
  try {
    for (const r of chosen) {
      const pub = blobOf.get(r.upstream_path);
      if (!pub) continue;
      // The copy's own document must still be where it was linked: a document moved or deleted here is never
      // recreated at its old place (audit r2 LOW 2); its update is skipped and said.
      const current = await mine(head, r.local_path);
      if (current === null) { gone.push(r.local_path); continue; }
      const text = new TextDecoder().decode(await pubFiles.blob(publicSha, r.upstream_path, pub.blob_sha));
      if (sha256Text(text) !== pub.version) continue; // not what was published: left for the next time
      files.push({ path: r.local_path, baseVersion: textVersion(current), text });
      taking.push({ key: r.file_key, upstreamVersion: pub.version, localVersion: sha256Text(text), path: r.local_path, bytes: Buffer.byteLength(text, "utf8") });
    }
  } catch {
    return { ok: false, message: "The original's files can't be read right now. Please try again." };
  }
  const goneNote = gone.length ? ` Not taken, because you moved or removed ${gone.length === 1 ? "it" : "them"} here: ${gone.map((p) => p.split("/").pop()).join(", ")}.` : "";
  if (!files.length) return { ok: false, message: gone.length ? `Nothing was taken.${goneNote}` : "The original's files can't be read right now. Please try again." };
  // One write holds at most MAX_SYNC_FILES files and MAX_SYNC_BYTES: more are taken in several (audit r2 LOW 5).
  const chunks: number[][] = [[]];
  let size = 0;
  taking.forEach((t, k) => {
    const cur = chunks[chunks.length - 1]!;
    if (cur.length && (cur.length >= MAX_SYNC_FILES || size + t.bytes > MAX_SYNC_BYTES)) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1]!.push(k);
    size += t.bytes;
  });
  let taken = 0;
  for (const chunk of chunks) {
    let writeId: string;
    try {
      writeId = (await enqueueSync(sql, { actorId, packageId, syncId: randomUUID(), files: chunk.map((k) => files[k]!), fromOpenEditor: false, summary: takeSummary(link.title, chunk.length) })).writeId;
    } catch (e) {
      if (!taken) return { ok: false, message: `The update can't be taken: ${plain(e, "please try again")}.` };
      break; // what was queued stands; the rest stays offered
    }
    await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(chunk.map((k) => taking[k]!).map((t) => ({ key: t.key, taking: { writeId, upstreamVersion: t.upstreamVersion, localVersion: t.localVersion } })))]);
    taken += chunk.length;
  }
  await refreshUpstream(packageId, actorId);
  const rest = files.length - taken;
  return { ok: true, message: `Taking ${taken === 1 ? "the update" : `${taken} updates`}; ${taken === 1 ? "it shows" : "they show"} in a few seconds. Your earlier versions are in History.${rest ? ` ${rest} more couldn't be queued now: take ${rest === 1 ? "it" : "them"} again.` : ""}${goneNote}` };
}

/**
 * "See the difference" for one updated page (blind round A M4): this course's page now and the original's as published.
 * Null when it can't be read now.
 */
export async function updateDifference(packageId: string, key: string): Promise<{ localPath: string; mine: string | null; theirs: string } | null> {
  const sql = directDb();
  if (!sql) return null;
  const row = (await pendingUpdates(packageId)).find((r) => r.file_key === key && r.change === "changed" && !r.is_binary);
  const link = row ? await upstreamLink(packageId) : null;
  if (!row || !link) return null;
  const { rows: pf } = await sql.query<{ blob_sha: string; version: string }>(`select blob_sha, version from public.published_files where package_id = $1 and path = $2`, [link.upstreamId, row.upstream_path]);
  const side = pf[0] ? await publicSide(link.upstreamId, await readerOf(packageId)) : null;
  const c = await courseRepo(packageId);
  if (!side || !c || !pf[0]) return null;
  const theirs = new TextDecoder().decode(await side.client.getBlob(side.coords, pf[0].blob_sha));
  if (sha256Text(theirs) !== pf[0].version) return null;
  return { localPath: row.local_path, mine: await c.repo.readFile(await c.repo.head(), row.local_path), theirs };
}

/** Keep mine: nothing written; the original's new versions become the bases, and removals are said once. */
export async function keepMine(packageId: string, actorId: string, keys: readonly string[]): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  const refused = await decider(sql, packageId, actorId);
  if (refused) return { ok: false, message: refused };
  const chosen = (await pendingUpdates(packageId)).filter((r) => keys.includes(r.file_key) && !r.taking);
  if (!chosen.length) return { ok: false, message: "Nothing chosen." };
  await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(chosen.map((r) =>
    r.change === "removed" ? { key: r.file_key, removedNoticed: true } : { key: r.file_key, upstreamVersion: r.upstream_version }))]);
  await refreshUpstream(packageId, actorId);
  return { ok: true, message: "Kept your versions." };
}

/**
 * Let the assistant combine: one job for the chosen files, at the size's hold (the cost was shown on the button).
 * Once queued, the original's versions become the files' bases, so Take isn't offered again for them (audit r1 M5).
 */
export async function combineWithAssistant(packageId: string, actorId: string, keys: readonly string[], hold: (size: ReturnType<typeof combineSize>) => number): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  const role = await roleOf(sql, packageId, actorId);
  if (!can(role, "update.take") || !can(role, "agent.talk")) return { ok: false, message: "Only the course's owner or deputy takes updates from the original." };
  const link = await upstreamLink(packageId);
  if (!link) return { ok: false, message: "This course wasn't adapted from another." };
  if (link.archived) return { ok: false, message: "The original was archived: its updates can't be taken." };
  const reader = await readerOf(packageId);
  const lic = await licenceRefusal(sql, packageId, link, reader);
  if (lic) return { ok: false, message: lic };
  const chosen = (await pendingUpdates(packageId)).filter((r) => keys.includes(r.file_key) && r.change === "changed" && !r.is_binary && !r.taking);
  if (!chosen.length) return { ok: false, message: "Choose updated documents for the assistant." };
  const side = await publicSide(link.upstreamId, reader);
  const task = combineTask({ upstreamTitle: link.title, publicRepoName: side ? `${side.coords.owner}/${side.coords.repo}` : null, files: chosen.map((r) => ({ localPath: r.local_path, upstreamPath: r.upstream_path })) });
  const refusedJob = await queueAssistantJob(packageId, actorId, task, hold(combineSize(chosen.length)));
  if (refusedJob) return { ok: false, message: refusedJob };
  await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(chosen.map((r) => ({ key: r.file_key, upstreamVersion: r.upstream_version })))]);
  await refreshUpstream(packageId, actorId);
  return { ok: true, message: "The assistant is combining the updates; see the assistant for its progress." };
}

/* -------------------------------------------------------------------------- *
 * Suggest back (§3)
 * -------------------------------------------------------------------------- */

export async function sendSuggestion(packageId: string, actorId: string, keys: readonly string[], note: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  if (!can(await roleOf(sql, packageId, actorId), "update.take")) return { ok: false, message: "Only the course's owner or deputy suggests changes back." };
  const link = await upstreamLink(packageId);
  if (!link) return { ok: false, message: "This course wasn't adapted from another." };
  if (link.archived) return { ok: false, message: "The original was archived: it takes no suggestions." };
  let offered: Awaited<ReturnType<typeof suggestable>>;
  try {
    offered = await suggestable(packageId, { ...link, files: link.files.filter((f) => keys.includes(f.key)) });
  } catch (e) {
    return { ok: false, message: githubBusyMessage(e) ?? "This course's pages can't be read right now. Please try again in a moment." };
  }
  // Each page carries the version it started from (this course's own copy of it, from its history), so the owner's
  // Accept can combine it with their page now (blind round A H2).
  const withBase = await Promise.all(offered.map(async (o) => ({ ...o, baseText: await baseTextOf(packageId, o.link).catch(() => null) })));
  const built = buildSuggestion(withBase, note);
  if (!built.ok) return { ok: false, message: built.reason };
  try {
    await sql.query(`select public.suggestion_send($1, $2, $3, $4::text::jsonb, $5::text[])`, [actorId, packageId, built.note, JSON.stringify(built.files), built.paths]);
  } catch (e) {
    return { ok: false, message: plain(e, "The suggestion couldn't be sent. Please try again.") };
  }
  return { ok: true, message: `Sent to the owner of “${link.title}”. You'll see here when they decide.` };
}

/** The copy's own text of a linked page as it was when copied or last updated (its local version), or null. */
async function baseTextOf(packageId: string, link: LineageEntry): Promise<string | null> {
  const sql = directDb();
  const c = sql ? await courseRepo(packageId) : null;
  if (!sql || !c) return null;
  const { rows } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [packageId, link.localPath, link.localVersion]);
  if (!rows[0]) return null;
  const t = await c.repo.readFile(rows[0].commit_sha, link.localPath);
  return t !== null && sha256Text(t) === link.upstreamVersion ? t : null;
}

export async function withdrawSuggestion(actorId: string, id: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  try { await sql.query(`select public.suggestion_withdraw($1, $2::uuid)`, [actorId, id]); } catch (e) { return { ok: false, message: plain(e) }; }
  return { ok: true, message: "Withdrawn." };
}

const reopen = (sql: Sql, actorId: string, id: string) =>
  sql.query(`select public.suggestion_decide($1, $2::uuid, 'open', null)`, [actorId, id]).catch(() => {});

/**
 * Accept: decided first under the row lock (for this course only), then queued as the accepter's own change, credited.
 * Only a failed queue reopens it (audit r1 L4); a decision made for another course is reopened (L3).
 */
/** One suggested page as accepting it now would treat it: the page now, the version they started from, and the plan. */
export interface PlannedFile { file: SuggestionFile; current: string | null; base: string | null; plan: AcceptPlan }

/**
 * Plan accepting a suggestion against the course as it is now (blind round A H2): a three-way combine of the version
 * the suggestion started from, the page now and the suggested page. The Suggestions page shows exactly this plan and
 * Accept applies it. The starting version comes with the suggestion (checked by its hash), or from this course's own
 * history. Null when the course can't be reached.
 */
export async function planSuggestion(upstreamId: string, files: readonly SuggestionFile[], at?: { head: string; read: (sha: string, path: string) => Promise<string | null> }): Promise<PlannedFile[] | null> {
  const sql = directDb();
  let head = at?.head;
  let read = at?.read;
  if (!head || !read) {
    const c = await courseRepo(upstreamId).catch(() => null);
    if (!c) return null;
    try { head = await c.repo.head(); } catch { return null; }
    read = courseFiles(c, files.length);
  }
  const out: PlannedFile[] = [];
  for (const f of files) {
    const current = await read(head, f.path);
    let base: string | null = typeof f.baseText === "string" && sha256Text(f.baseText) === f.baseVersion ? f.baseText : null;
    if (base === null && current !== null && textVersion(current) === f.baseVersion) base = current;
    if (base === null && sql) {
      const { rows: v } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [upstreamId, f.path, f.baseVersion]);
      const t = v[0] ? await read(v[0].commit_sha, f.path).catch(() => null) : null;
      base = t !== null && sha256Text(t) === f.baseVersion ? t : null;
    }
    out.push({ file: f, current, base, plan: planAccept({ base, current, theirs: f.text }) });
  }
  return out;
}

/**
 * Accept: decided first under the row lock (for this course only), then brought in as planned: combined with the page
 * now when the edits are in different places; where both changed the same passage, both versions are kept and the
 * person chooses (History then says so, never "accepted"). Only a failed queue reopens it (audit r1 L4).
 */
export async function acceptSuggestion(upstreamId: string, actorId: string, id: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  let row: { upstream_id: string; author_id: string; note: string; files: SuggestionFile[] } | undefined;
  try {
    row = (await sql.query<NonNullable<typeof row>>(`select upstream_id, author_id, note, files from public.suggestion_decide($1, $2::uuid, 'accepted', null, $3)`, [actorId, id, upstreamId])).rows[0];
  } catch (e) {
    return { ok: false, message: plain(e) };
  }
  if (!row) return { ok: false, message: "That suggestion can't be found." };
  if (row.upstream_id !== upstreamId) {
    await reopen(sql, actorId, id);
    return { ok: false, message: "That suggestion is for another course." };
  }
  let planned: PlannedFile[] | null;
  try { planned = await planSuggestion(upstreamId, row.files); } catch (e) { planned = null; if (githubBusyMessage(e)) { await reopen(sql, actorId, id); return { ok: false, message: githubBusyMessage(e)! }; } }
  if (!planned) {
    await reopen(sql, actorId, id);
    return { ok: false, message: "This course can't be reached right now, so the suggestion is still open. Please try again in a moment." };
  }
  const files: RowFile[] = [];
  for (const p of planned) {
    if (p.plan.kind === "unchanged") continue;
    if (p.plan.kind === "add") files.push({ path: p.file.path, baseVersion: null, text: p.plan.text });
    else if (p.plan.kind === "clean") files.push({ path: p.file.path, baseVersion: textVersion(p.current!), text: p.plan.text });
    else files.push({ path: p.file.path, baseVersion: p.file.baseVersion, text: p.file.text }); // overlap: both versions are kept
  }
  if (!files.length) {
    await sql.query(`select public.suggestion_accepted_queued($1::uuid, 'none')`, [id]).catch(() => {});
    return { ok: true, message: "Accepted: your pages already had these changes." };
  }
  const author = await personName(sql, row.author_id);
  const overlap = planned.some((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base");
  let writeId: string;
  try {
    writeId = (await enqueueSync(sql, {
      actorId, packageId: upstreamId, syncId: randomUUID(), fromOpenEditor: false, summary: acceptSummary(author, row.note),
      keptSummary: `Suggestion from ${author.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 80) || "an adopter"}: kept as the other version (you both changed the same passage)`,
      files,
    })).writeId;
  } catch (e) {
    await reopen(sql, actorId, id);
    return { ok: false, message: `It couldn't be brought in, so it is still open: ${plain(e, "please try again")}.` };
  }
  await sql.query(`select public.suggestion_accepted_queued($1::uuid, $2)`, [id, writeId]).catch((e) => console.error("suggestion queued:", (e as Error).message));
  return { ok: true, message: overlap
    ? "Accepted. Where you had both changed the same passage, both versions are kept: choose one in Needs you."
    : "Accepted: it is being brought in, combined with your page, and shows in a few seconds." };
}

export async function declineSuggestion(upstreamId: string, actorId: string, id: string, note: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  try { await sql.query(`select public.suggestion_decide($1, $2::uuid, 'declined', $3, $4)`, [actorId, id, note.trim().slice(0, 2000) || null, upstreamId]); } catch (e) { return { ok: false, message: plain(e) }; }
  return { ok: true, message: "Declined." };
}

export async function muteSuggestions(upstreamId: string, actorId: string, userId: string, on: boolean): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  try { await sql.query(`select public.suggestion_mute($1, $2, $3::uuid, $4)`, [actorId, upstreamId, userId, on]); } catch (e) { return { ok: false, message: plain(e) }; }
  return { ok: true, message: on ? "Muted: their suggestions no longer reach Needs you." : "Unmuted." };
}

export { personName };
