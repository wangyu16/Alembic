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
import { can, LicenseSchema, profileFor, SITE_TYPES, siteTypeKeyOf, unitPartForPath, WorkingManifestV3Schema, type Role } from "@alembic/package-contract";
import {
  acceptSummary, adaptLicenceCheck, buildSuggestion, planAccept, type AcceptPlan, MAX_SYNC_BYTES, MAX_SYNC_FILES, changedSinceBase, combineSize, combineTask, enqueueSync, followMoves, linkFromRecord, notCopied,
  relicenceCheck, sha256Text, takeSummary, updateKey, NO_BASE, resolvePassages, pageName, addChapters, isStartingText, headerUid, SqlQueueStore, type Passage, classifyNewPages, combineThreeWay, lineageKey, ownSiteFile, type NewPageRow, UPSTREAM_RECORD, type LineageEntry, type PendingRow, type RowFile, type SuggestionFile,
  type UpstreamSnapshot,
} from "@alembic/package-ops";
import { clientForCourse } from "@/lib/github";
import { GitHubError, gitBlobSha, treeReader, TreeTooManyFilesError, type GitHubClient } from "@alembic/github-bridge";
import { createServiceClient } from "@/lib/supabase/service";
import { directDb } from "@/lib/db";
import { courseRepo, textVersion } from "@/lib/course-v3";
import { chapterTitles, chaptersFromManifest } from "@/lib/chapter-titles";
import { courseLicences } from "@/lib/site-type-words";
import { queueAssistantJob } from "@/lib/assistant-jobs";
import type { UpstreamRead } from "@/lib/adapt-course";
import { adaptRefusal } from "@/lib/adapt-refusal";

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
/** What an address names: a course by its id, or a public repository (its website or GitHub page); null: neither. */
async function addressTarget(sql: Sql, input: string, depth = 0): Promise<{ id: string | null; repo: { owner: string; name: string } | null } | null> {
  const raw = input.trim().slice(0, 500);
  if (!raw) return null;
  let id: string | null = /^pkg-[a-z0-9-]{1,60}$/.test(raw) ? raw : null;
  let repo: { owner: string; name: string } | null = null;
  if (!id) {
    let u: URL | null = null;
    try { u = new URL(raw.startsWith("/") ? `https://alembic.invalid${raw}` : /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { u = null; }
    if (!u) return null;
    // Alembic's own "Adapt" link (…?adapt=<course>), pasted as is (blind round 4 LOW): the course it names.
    const named = u.searchParams.get("adapt");
    if (named && depth === 0) return addressTarget(sql, named, 1);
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
  return id || repo ? { id, repo } : null;
}

/**
 * Why an address names no course that can be adapted, for this person (blind round G9, A1): a member of the course it
 * names reads the actual reason; anyone else the same plain sentence whether or not a course is there.
 */
export async function whyNotAdaptable(input: string, userId: string): Promise<string> {
  const sql = directDb();
  const t = sql ? await addressTarget(sql, input).catch(() => null) : null;
  if (!sql || !t) return adaptRefusal(null);
  type Row = { id: string; v3: boolean; archived: boolean; published: boolean; licence: string | null };
  const cols = `p.id, coalesce(p.manifest ->> 'schemaVersion' = '3', false) as v3, p.archived_at is not null as archived,
    exists (select 1 from public.publish_runs r where r.package_id = p.id and r.status in ('committed', 'site-built', 'site-failed') and r.public_sha is not null) as published,
    p.manifest ->> 'license' as licence`;
  const { rows } = t.id
    ? await sql.query<Row>(`select ${cols} from public.packages p where p.id = $1`, [t.id])
    : await sql.query<Row>(`select ${cols} from public.packages p where lower(p.public_repo ->> 'owner') = lower($1) and lower(p.public_repo ->> 'name') = lower($2) limit 1`, [t.repo!.owner, t.repo!.name]);
  const r = rows[0];
  if (!r) return adaptRefusal(null);
  const member = (await roleOf(sql, r.id, userId).catch(() => "none" as Role)) !== "none";
  return adaptRefusal({ member, v3: r.v3, archived: r.archived, published: r.published, licence: r.licence });
}

export async function resolveCourseAddress(input: string): Promise<{ id: string; title: string; ownerName: string; licence: string | null } | null> {
  const sql = directDb();
  if (!sql) return null;
  const t = await addressTarget(sql, input);
  if (!t) return null;
  const { id, repo } = t;
  const adaptable = `p.archived_at is null and p.manifest ->> 'schemaVersion' = '3'
    and exists (select 1 from public.publish_runs r where r.package_id = p.id and r.status in ('committed', 'site-built', 'site-failed') and r.public_sha is not null)`;
  const { rows } = id
    ? await sql.query<{ id: string; title: string; owner_id: string | null; licence: string | null }>(`select p.id, p.title, p.owner_id, p.manifest ->> 'license' as licence from public.packages p where p.id = $1 and ${adaptable}`, [id])
    : repo
      ? await sql.query<{ id: string; title: string; owner_id: string | null; licence: string | null }>(
        `select p.id, p.title, p.owner_id, p.manifest ->> 'license' as licence from public.packages p where ${adaptable}
            and lower(p.public_repo ->> 'owner') = lower($1) and lower(p.public_repo ->> 'name') = lower($2) limit 1`, [repo.owner, repo.name])
      : { rows: [] };
  const r = rows[0];
  return r ? { id: r.id, title: r.title, ownerName: await personName(sql, r.owner_id), licence: r.licence ?? null } : null;
}

/** Record a new adaptation's link and lineage, and its texts' first versions (the version rule's bases). */
export async function linkAdapted(actorId: string, i: { packageId: string; upstream: UpstreamSnapshot; ownerId: string | null; lineage: LineageEntry[]; head: string; texts: Array<{ path: string; text: string }> }): Promise<void> {
  const sql = directDb();
  if (!sql) throw new Error("no database");
  await sql.query(`select public.upstream_link_record($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb)`,
    [i.packageId, i.upstream.packageId, i.upstream.title, i.ownerId, actorId, i.upstream.publicSha, i.upstream.licence, JSON.stringify(i.lineage)]);
  // The original's blob of each page: the base of a later three-way Take (blind re-check R2).
  const blobs = i.lineage.filter((l) => l.upstreamBlob).map((l) => ({ key: l.key, upstreamBlob: l.upstreamBlob }));
  if (blobs.length) await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [i.packageId, actorId, JSON.stringify(blobs)]).catch(() => {});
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
    // One statement, one transaction (audit round 4 A4): the record's bases are hints, kept only where this course's own
    // history holds that very text; if the check fails, nothing of the link is left behind.
    await sql.query(`with r as (select public.upstream_link_record($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb) as x)
                     select public.upstream_merge_verify($1) from r`,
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
  const { rows: f } = await sql.query<{ file_key: string; upstream_path: string; local_path: string; upstream_version: string; local_version: string; is_binary: boolean; removed_noticed: boolean; upstream_blob?: string | null; merge_version?: string | null; merge_blob?: string | null }>(
    `select * from public.upstream_files where package_id = $1 order by local_path`, [packageId]);
  return {
    upstreamId: r.upstream_id, title: r.upstream_title, ownerName: await personName(sql, r.upstream_owner), adaptedAt: r.adapted_at, licence: r.licence, adoptedLicence: r.adopted_licence ?? r.licence,
    archived: r.archived === true, siteUrl: r.public_repo ? `https://${r.public_repo.owner.toLowerCase()}.github.io/${r.public_repo.name}/` : null,
    files: f.map((x) => ({ key: x.file_key, upstreamPath: x.upstream_path, localPath: x.local_path, upstreamVersion: x.upstream_version, localVersion: x.local_version, binary: x.is_binary, removedNoticed: x.removed_noticed, ...(x.upstream_blob ? { upstreamBlob: x.upstream_blob } : {}),
      mergeVersion: x.merge_version ?? null, mergeBlob: x.merge_blob ?? null })),
  };
}

/** The course's linked files changed here since their base, with their current text: what may be suggested back. */
/**
 * The pages carrying this course's own changes (blind round 4 S1: measured from the original's text it took in, so a
 * Take that kept the course's own edits leaves them listed). `sent`: exactly this text was already suggested (not
 * withdrawn), so the page starts unticked.
 */
export async function suggestable(packageId: string, link: UpstreamLink): Promise<Array<{ link: LineageEntry; text: string; sent: boolean; waiting: boolean }>> {
  const c = await courseRepo(packageId);
  if (!c) return [];
  const head = await c.repo.head();
  const texts = new Map<string, string | null>();
  const want = link.files.filter((x) => !x.binary);
  const read = courseFiles(c, want.length);
  for (const f of want) texts.set(f.localPath, await read(head, f.localPath));
  const versions = new Map([...texts].map(([p, t]) => [p, t === null ? null : textVersion(t)]));
  const changed = changedSinceBase(link.files, versions);
  const sql = directDb();
  const sentAt = new Set<string>();
  const waitingAt = new Set<string>();
  if (sql && changed.length) {
    try {
      const { rows } = await sql.query<{ p: string; v: string; state?: string }>(
        `select f ->> 'path' as p, encode(sha256(convert_to(f ->> 'text', 'UTF8')), 'hex') as v, s.state
           from public.course_suggestions s cross join lateral jsonb_array_elements(s.files) f
          where s.from_package = $1 and s.state <> 'withdrawn'`, [packageId]);
      for (const r of rows) { sentAt.add(`${r.p}\0${r.v}`); if (r.state === "open") waitingAt.add(`${r.p}\0${r.v}`); }
    } catch (e) {
      console.error("sent suggestions:", (e as Error).message); // all start ticked, as before
    }
  }
  return changed.map((l) => ({ link: l, text: texts.get(l.localPath)!, sent: sentAt.has(`${l.upstreamPath}\0${versions.get(l.localPath)}`),
    waiting: waitingAt.has(`${l.upstreamPath}\0${versions.get(l.localPath)}`) }));
}

/* -------------------------------------------------------------------------- *
 * Update available (§4)
 * -------------------------------------------------------------------------- */

/** The original's changes not yet taken or kept. Takes that finished are settled first (audit r1 M6). */
export async function pendingUpdates(packageId: string): Promise<PendingRow[]> {
  const sql = directDb();
  if (!sql) return [];
  await sql.query(`select public.upstream_takes_settle($1)`, [packageId]);
  // A course's own site files never travel, whatever older links say (audit round 4 A3).
  return (await sql.query<PendingRow>(`select * from public.upstream_pending($1)`, [packageId])).rows.filter((r) => !ownSiteFile(r.upstream_path) && !ownSiteFile(r.local_path));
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
  // Pages new in the original (blind re-check R1), from the database alone (the sharing page tells which can be added).
  const fresh = link.archived ? [] : (await sql.query<NewPageRow>(`select * from public.upstream_new_pages($1)`, [packageId])).rows.filter((r) => !notCopied(r.upstream_path));
  const key = pending.length || fresh.length ? updateKey(pending, fresh) : null;
  await sql.query(`update public.needs_you set state = 'obsolete' where package_id = $1 and kind = 'update' and payload ->> 'from' = 'upstream'
                    and state in ('waiting', 'shown') and dedupe_key is distinct from $2`, [packageId, key]);
  if (!key) return;
  const changed = pending.filter((r) => r.change === "changed").length;
  const removed = pending.length - changed;
  const added = fresh.length;
  const detail = [added ? `${added} new ${added === 1 ? "page" : "pages"} you can add` : "", changed ? `${changed} ${changed === 1 ? "page has" : "pages have"} new text` : "", removed ? `${removed} no longer on its website (your ${removed === 1 ? "copy keeps it" : "copies keep them"})` : ""].filter(Boolean).join("; ");
  await raise(sql, packageId, key, { from: "upstream", title: changed || added ? `New in “${title}”, the course you adapted` : `“${title}” took pages off its website`, detail, changed, removed, added });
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

/** The key a page new in the original is chosen by (its path in the original). */
export const newKey = (upstreamPath: string) => `new:${upstreamPath}`;

/** A chapter the original has and this course doesn't, with the original's own title and its new pages (P3). */
export interface MissingChapter { slug: string; title: string; pages: NewPageRow[] }

/**
 * The original's pages this course doesn't have yet, as the course can take them (blind re-check R1). A page whose
 * place holds only the empty page started for its chapter (a chapter added by hand) is offered as new, ticked (blind
 * round 3 P3). Pages of chapters this course doesn't have come grouped by chapter, with the original's titles.
 */
export async function newPages(packageId: string, c?: NonNullable<Awaited<ReturnType<typeof courseRepo>>> | null, head?: string):
  Promise<{ addable: Array<NewPageRow & { exists: boolean; starter?: boolean; mineVersion?: string }>; otherUnits: NewPageRow[]; missing: MissingChapter[] } | null> {
  const sql = directDb();
  if (!sql) return null;
  const rows = (await sql.query<NewPageRow>(`select * from public.upstream_new_pages($1)`, [packageId])).rows.filter((r) => !notCopied(r.upstream_path));
  if (!rows.length) return { addable: [], otherUnits: [], missing: [] };
  const course = c ?? (await courseRepo(packageId));
  if (!course) return null;
  const at = head ?? (await course.repo.head());
  const tree = await course.client.listTreeEntries({ owner: course.owner, repo: course.name }, at);
  let units: Array<{ slug: string; title: string }> = [];
  let settings: { type?: unknown } | null = null;
  try { const m = JSON.parse((await course.repo.readFile(at, "alembic.json")) ?? "{}") as { units?: typeof units; chapters?: typeof units; type?: unknown }; units = m.units ?? m.chapters ?? []; settings = m; } catch { units = []; }
  // This course's own type's parts (one this Alembic doesn't carry: nothing can be taken in).
  if (!SITE_TYPES.has(siteTypeKeyOf(settings))) return null;
  const profile = profileFor(settings);
  const paths = new Set(tree.entries.filter((e) => e.type === "blob").map((e) => e.path));
  const r = classifyNewPages(rows, { units: new Set(units.map((u) => u.slug)), paths, profile });
  // A page that is still exactly the empty page started for its chapter counts as not there.
  // Each page this course has at that place carries its version, posted with Take so only that page is replaced (audit 6 A).
  const addable = await Promise.all(r.addable.map(async (p) => {
    if (!p.exists) return p;
    const part = unitPartForPath(p.upstream_path, profile);
    const title = part ? units.find((u) => u.slug === part.slug)?.title : undefined;
    const text = await course.repo.readFile(at, p.upstream_path);
    if (text === null) return { ...p, exists: false };
    const uid = headerUid(text);
    let starter = false;
    // Its course theme in the header (new pages start with it; Apply puts it in) still counts as the empty page.
    try { starter = !!(uid && part && title && isStartingText(text, part.part, title, uid, profile)); } catch { starter = false; }
    return { ...p, mineVersion: textVersion(text), ...(starter ? { starter: true } : {}) };
  }));
  // Missing chapters, by the original's own titles (its published settings).
  let missing: MissingChapter[] = [];
  if (r.otherUnits.length) {
    const link = await upstreamLink(packageId);
    const sha = link ? await lastPublicSha(sql, link.upstreamId) : null;
    const side = link && sha ? await publicSide(link.upstreamId, await readerOf(packageId)) : null;
    let originalUnits: Array<{ slug: string; title: string }> = [];
    try { const m = side && sha ? JSON.parse((await side.client.getFileAtRef(side.coords, "alembic.json", sha)) ?? "{}") as { units?: typeof originalUnits; chapters?: typeof originalUnits } : {}; originalUnits = m.units ?? m.chapters ?? []; } catch { originalUnits = []; }
    const bySlug = new Map<string, NewPageRow[]>();
    for (const p of r.otherUnits) { const slug = unitPartForPath(p.upstream_path, profile)?.slug; if (slug) bySlug.set(slug, [...(bySlug.get(slug) ?? []), p]); }
    missing = [...bySlug].map(([slug, pages]) => ({ slug, title: originalUnits.find((u) => u.slug === slug)?.title ?? slug, pages }));
  }
  return { addable, otherUnits: r.otherUnits, missing };
}

/**
 * Add a chapter the original has, with its pages, in one click (blind round 3 P3), at the original's own place and
 * under its title (audit round 6 D). Safe to repeat (audit round 6 B, C): every step has a fixed key (the chapter and
 * the original's published state), so a second click or a retry after a failure finds the same rows instead of new
 * ones (the pages' write, even one already done, is found again, not sent again), and the steps run in an order where
 * a partial run is still offered and finished by the retry: the pages' write, then the chapter (waiting for the
 * pages; nothing if the chapter is already there), then the links (which take the chapter off the offer).
 */
const addingChapters = new Map<string, Promise<Decision>>();
export function addOriginalChapter(packageId: string, actorId: string, slug: string): Promise<Decision> {
  const key = `${packageId}\0${slug}`;
  const running = addingChapters.get(key);
  if (running) return running; // a second click while the first runs: the same answer, nothing queued twice
  const p = addOriginalChapterOnce(packageId, actorId, slug).finally(() => addingChapters.delete(key));
  addingChapters.set(key, p);
  return p;
}

/** A fixed sync id from a text (a UUID, so the queue finds the same row again). */
function fixedSyncId(text: string): string {
  const h = sha256Text(text);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function addOriginalChapterOnce(packageId: string, actorId: string, slug: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  const refused = await decider(sql, packageId, actorId);
  if (refused) return { ok: false, message: refused };
  const link = await upstreamLink(packageId);
  if (!link || link.archived) return { ok: false, message: "The original's chapters can't be taken now." };
  const reader = await readerOf(packageId);
  const lic = await licenceRefusal(sql, packageId, link, reader);
  if (lic) return { ok: false, message: lic };
  const c = await courseRepo(packageId);
  const side = await publicSide(link.upstreamId, reader);
  const publicSha = await lastPublicSha(sql, link.upstreamId);
  if (!c || !side || !publicSha) return { ok: false, message: "The original or this course can't be reached right now. Please try again." };
  try {
    const head = await c.repo.head();
    const fresh = await newPages(packageId, c, head);
    const chapter = fresh?.missing.find((m) => m.slug === slug);
    if (!chapter) return { ok: false, message: "That chapter is no longer offered." };
    const manifest = WorkingManifestV3Schema.parse(JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null"));
    try {
      if (addChapters(manifest, [chapter.title], { slugs: [slug] }).added[0]?.slug !== slug) return { ok: false, message: "That chapter is no longer offered." };
    } catch {
      return { ok: false, message: `“${chapter.title}” can't be added to this course in one click. Its pages are listed on the original's website.` };
    }
    const pages = chapter.pages.filter((p) => !p.is_binary && p.version);
    const pub = manyFiles(side.client, side.coords, pages.length);
    const files: RowFile[] = [];
    const entries: Array<Record<string, unknown> & { upstreamVersion: string; localVersion: string; upstreamBlob: string }> = [];
    for (const p of pages) {
      const text = new TextDecoder().decode(await pub.blob(publicSha, p.upstream_path, p.blob_sha));
      if (sha256Text(text) !== p.version) continue;
      // Anything at that place already is never overwritten: no version, so the version rule keeps both.
      files.push({ path: p.upstream_path, baseVersion: null, text });
      entries.push({ key: lineageKey(p.upstream_path, text), upstreamPath: p.upstream_path, localPath: p.upstream_path, upstreamVersion: p.version!, localVersion: sha256Text(text), binary: false, upstreamBlob: p.blob_sha });
    }
    if (!files.length) return { ok: false, message: "The original's pages can't be read right now. Please try again." };
    const step = `${packageId}\0${slug}\0${publicSha}`;
    const { writeId } = await enqueueSync(sql, { actorId, packageId, syncId: fixedSyncId(`addChapter\0${step}`), files, fromOpenEditor: false, summary: `Added “${chapter.title}” from “${link.title}”`.slice(0, 200) });
    await new SqlQueueStore(sql).insert({ packageId, kind: "courseop", idem: `addChapter:${sha256Text(step).slice(0, 40)}`, actorId, dependsOn: writeId,
      payload: { files: [], op: { op: "addChapters", titles: [chapter.title], startParts: false, slugs: [slug] } } });
    await sql.query(`select public.upstream_link_add($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(entries.map((e) => ({
      ...e, taking: { writeId, upstreamVersion: e.upstreamVersion, localVersion: e.localVersion, upstreamBlob: e.upstreamBlob } })))]);
    await refreshUpstream(packageId, actorId);
    return { ok: true, message: `Adding the chapter “${chapter.title}” with its ${files.length === 1 ? "page" : `${files.length} pages`}, as drafts; it shows in a few seconds.` };
  } catch (e) {
    const x = e as { code?: string; message?: string };
    if (x?.code === "42501" && /belongs to someone else/.test(x.message ?? "")) return { ok: false, message: "Someone else is adding this chapter right now; it shows in a few seconds." };
    return { ok: false, message: githubBusyMessage(e) ?? plain(e, "The chapter couldn't be added just now, and nothing of it is lost: please try again.") };
  }
}

/**
 * Take's base (blind round 3 P2): the last version of the original this page CONSIDERED, taken or declined (the offer
 * baseline and its blob). A passage declined with Keep mine is then this course's own and isn't offered again unless
 * the original changes it again. Suggestions keep using the merge base (what the page truly took in, audit round 3 F2).
 */
const offerBaseOf = (l: LineageEntry) => ({ blob: l.upstreamBlob ?? null, version: l.upstreamVersion });
/** The proven merge base, when the offer baseline can't be proven (audit round 6 G). */
const mergeFallback = (packageId: string, l: LineageEntry) => (l.mergeVersion
  ? { base: { blob: l.mergeBlob ?? null, version: l.mergeVersion }, copyBase: () => copyTextAt(packageId, l.localPath, l.mergeVersion!) } : undefined);

export type TakePlan =
  | { kind: "clean"; text: string; combined: boolean }
  /** `passages`: each conflicting passage on both sides (one choice each); `base` to resolve them at the click. */
  | { kind: "choose"; keepMine: string; takeTheirs: string; whole: boolean; passages: Passage[]; base: string | null };

/** What a preview showed for a page that needs a choice: its hash is posted, and the click writes only that (B1, P2). */
export function previewHash(plan: Extract<TakePlan, { kind: "choose" }> | { passages: Passage[]; whole?: boolean; keepMine?: string; takeTheirs?: string }): string {
  return sha256Text(JSON.stringify(plan.whole ? [plan.keepMine, plan.takeTheirs] : plan.passages));
}

/**
 * What Take would do to one changed page (audit round 4 A1, blind round 3 P2): the original's new text combined with
 * this course's page by lines from the offer baseline. Only a combine without any conflict is automatic (`clean`;
 * `combined` when this course's own edits are in it). Where both changed the same passage, or there is no base to
 * combine from while this course has its own edits, the person chooses (`choose`), passage by passage (or the whole
 * page); the other parts are combined either way. Nothing of theirs is overwritten unasked.
 */
async function planTake(i: {
  base: { blob: string | null; version: string | null }; current: string; theirs: string; readBlob: (sha: string) => Promise<Uint8Array>;
  copyBase: () => Promise<string | null>;
  /**
   * The proven merge base, used when the offer baseline can't be proven (audit round 6 G: a Keep mine recorded before
   * its blob was, or a blob that doesn't match): passage by passage from what the page took in, never a whole page.
   */
  fallback?: { base: { blob: string | null; version: string | null }; copyBase: () => Promise<string | null> };
  /** The page's version right after it was copied or last updated: unchanged since, a whole-page Take loses nothing. */
  localVersion: string;
}): Promise<TakePlan> {
  // A base that can't be READ right now is never taken for no base (audit round 5 B1b): that would turn a passage
  // choice into a whole page. Only a base the copy can't prove (a text that doesn't match) is none.
  const proven = async (b: { blob: string | null; version: string | null }, copyBase: () => Promise<string | null>) => {
    let t: string | null = null;
    let readFailed: unknown = null;
    if (b.version !== null && b.blob) {
      try { const x = new TextDecoder().decode(await i.readBlob(b.blob)); if (sha256Text(x) === b.version) t = x; } catch (e) { readFailed = e; }
    }
    if (t === null && b.version !== null) t = await copyBase(); // a failed read throws
    if (t === null && readFailed) throw readFailed;
    return t;
  };
  let base = await proven(i.base, i.copyBase);
  if (base === null && i.fallback && i.fallback.base.version !== null && i.fallback.base.version !== i.base.version) base = await proven(i.fallback.base, i.fallback.copyBase);
  if (base === null) {
    return textVersion(i.current) === i.localVersion || i.current === i.theirs
      ? { kind: "clean", text: i.theirs, combined: false }
      : { kind: "choose", keepMine: i.current, takeTheirs: i.theirs, whole: true, passages: [], base: null };
  }
  const c = combineThreeWay(base, i.current, i.theirs);
  if (c.ok) return { kind: "clean", text: c.text, combined: c.text !== i.theirs };
  const passages: Passage[] = [];
  const ours = combineThreeWay(base, i.current, i.theirs, "ours", { passages });
  const theirs = combineThreeWay(base, i.current, i.theirs, "theirs");
  if (ours.ok && theirs.ok) return { kind: "choose", keepMine: ours.text, takeTheirs: theirs.text, whole: false, passages, base };
  return { kind: "choose", keepMine: i.current, takeTheirs: i.theirs, whole: true, passages: [], base: null };
}

/** The copy's own text of a linked page at a given version (from its history), or null. */
async function copyTextAt(packageId: string, path: string, version: string): Promise<string | null> {
  const sql = directDb();
  const c = sql ? await courseRepo(packageId) : null;
  if (!sql || !c) return null;
  const { rows } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [packageId, path, version]);
  const t = rows[0] ? await c.repo.readFile(rows[0].commit_sha, path) : null;
  return t !== null && sha256Text(t) === version ? t : null;
}

/**
 * Take: for each chosen page, the original's new text comes in combined with this course's own edits (planTake); a
 * page new in the original is added as a draft and linked like an adapted page (blind re-check R1). The new bases
 * are recorded only once the write has landed (audit r1 M6): until then the pages show as being taken.
 */
export async function takeUpdates(packageId: string, actorId: string, keys: readonly string[],
  choices: Readonly<Record<string, "ours" | "theirs">> = {}, previewed: Readonly<Record<string, string>> = {},
  /** The hash of each option's exact text as previewed, `ours:<key>` / `theirs:<key>` (audit round 5 B1). */
  hashes: Readonly<Record<string, string>> = {},
  /**
   * The original's version each listed update showed (`u:<key>`, blind round 4 S3): a new page is added only in the
   * version shown, and a page with new text is taken only if the original hasn't published it again since.
   */
  shown: Readonly<Record<string, string>> = {}): Promise<Decision> {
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
  const chosen = (await pendingUpdates(packageId)).filter((r) => keys.includes(r.file_key) && r.change === "changed" && !r.is_binary && !r.taking && !ownSiteFile(r.upstream_path) && !ownSiteFile(r.local_path));
  const wantNew = keys.filter((k) => k.startsWith("new:")).map((k) => k.slice(4));
  if (!chosen.length && !wantNew.length) return { ok: false, message: "Nothing to take: choose pages with new text." };
  const side = await publicSide(link.upstreamId, reader);
  const c = await courseRepo(packageId);
  if (!side || !c) return { ok: false, message: "The original or this course can't be reached right now. Please try again." };
  const head = await c.repo.head();
  const fresh = wantNew.length ? await newPages(packageId, c, head) : { addable: [], otherUnits: [] };
  if (!fresh) return { ok: false, message: "This course can't be reached right now. Please try again." };
  const adding = fresh.addable.filter((p) => wantNew.includes(p.upstream_path) && !p.is_binary && p.version);
  const { rows: pf } = await sql.query<{ path: string; blob_sha: string; version: string }>(
    `select path, blob_sha, version from public.published_files where package_id = $1 and path = any ($2::text[])`, [link.upstreamId, chosen.map((r) => r.upstream_path)]);
  const blobOf = new Map(pf.map((r) => [r.path, r]));
  const linkOf = new Map(link.files.map((f) => [f.key, f]));
  type Item = { file: RowFile; bytes: number; key: string; upstreamVersion: string; localVersion: string; upstreamBlob: string; add?: { upstreamPath: string } };
  const items: Item[] = [];
  const gone: string[] = [];
  const publicSha = await lastPublicSha(sql, link.upstreamId);
  if (!publicSha) return { ok: false, message: "The original's files can't be read right now. Please try again." };
  const pubFiles = manyFiles(side.client, side.coords, chosen.length + adding.length);
  const mine = courseFiles(c, chosen.length + adding.length);
  let combined = 0;
  const choseMine: string[] = [];
  const choseTheirs: string[] = [];
  const choseMixed: string[] = [];
  const needChoice: string[] = [];
  const changedSince: string[] = [];
  const newerUpstream: string[] = [];
  try {
    for (const r of chosen) {
      const pub = blobOf.get(r.upstream_path);
      const l = linkOf.get(r.file_key);
      if (!pub || !l) continue;
      if (shown[r.file_key] && shown[r.file_key] !== pub.version) { newerUpstream.push(r.local_path); continue; }
      // The copy's own document must still be where it was linked: a document moved or deleted here is never
      // recreated at its old place (audit r2 LOW 2); its update is skipped and said.
      const current = await mine(head, r.local_path);
      if (current === null) { gone.push(r.local_path); continue; }
      const theirs = new TextDecoder().decode(await pubFiles.blob(publicSha, r.upstream_path, pub.blob_sha));
      if (sha256Text(theirs) !== pub.version) continue; // not what was published: left for the next time
      // The page must still be the one previewed (blind round 3 P1): if it changed since, nothing is written for it and
      // it asks again; a deliberate Take is never queued against a stale version.
      const seen = previewed[r.file_key];
      if (seen && seen !== textVersion(current)) { changedSince.push(r.local_path); continue; }
      const t = await planTake({ base: offerBaseOf(l), current, theirs, localVersion: l.localVersion,
        readBlob: (sha) => side.client.getBlob(side.coords, sha), copyBase: () => copyTextAt(packageId, l.localPath, l.upstreamVersion), fallback: mergeFallback(packageId, l) });
      let text: string;
      if (t.kind === "clean") { text = t.text; if (t.combined) combined++; }
      else {
        if (!seen) { needChoice.push(r.local_path); continue; } // never overwritten unasked
        // Written only if it is exactly what was previewed (audit round 5 B1); otherwise the page asks again.
        if (hashes[r.file_key] !== previewHash(t)) { changedSince.push(r.local_path); continue; }
        // One choice per conflicting passage (blind round 3 P2), or one for the whole page.
        const picks = t.whole ? [choices[`${r.file_key}:0`] ?? choices[r.file_key]] : t.passages.map((_, k) => choices[`${r.file_key}:${k}`] ?? choices[r.file_key]);
        if (picks.some((x) => !x)) { needChoice.push(r.local_path); continue; }
        const resolved = t.whole ? (picks[0] === "theirs" ? t.takeTheirs : t.keepMine) : resolvePassages(t.base!, current, theirs, picks);
        if (resolved === null) { needChoice.push(r.local_path); continue; }
        text = resolved;
        if (picks.every((x) => x === "ours")) choseMine.push(r.local_path);
        else if (picks.every((x) => x === "theirs")) choseTheirs.push(r.local_path);
        else choseMixed.push(r.local_path);
      }
      items.push({ file: { path: r.local_path, baseVersion: textVersion(current), text }, bytes: Buffer.byteLength(text, "utf8"), key: r.file_key, upstreamVersion: pub.version, localVersion: sha256Text(text), upstreamBlob: pub.blob_sha });
    }
    for (const p of adding) {
      // Only the version shown is added (blind round 4 S3): published again since, it asks again.
      if (shown[`new:${p.upstream_path}`] !== p.version) { newerUpstream.push(p.upstream_path); continue; }
      const theirs = new TextDecoder().decode(await pubFiles.blob(publicSha, p.upstream_path, p.blob_sha));
      if (sha256Text(theirs) !== p.version) continue;
      // The same place used by this course's own page: taken as a change to that page (its version stays in History).
      // (Also the empty page started for its chapter, which a new page replaces: written on its version, P3.)
      // Over a page this course has at that place, only the page previewed is replaced (audit round 6 A): the version
      // seen (posted with the list or "see the difference") must still be the page now; otherwise it asks again.
      let current: string | null = null;
      if (p.exists) {
        current = await mine(head, p.upstream_path);
        const seen = previewed[`new:${p.upstream_path}`];
        if (current === null || !seen || seen !== textVersion(current)) { changedSince.push(p.upstream_path); continue; }
      }
      items.push({ file: { path: p.upstream_path, baseVersion: current === null ? null : textVersion(current), text: theirs }, bytes: Buffer.byteLength(theirs, "utf8"),
        key: lineageKey(p.upstream_path, theirs), upstreamVersion: p.version!, localVersion: sha256Text(theirs), upstreamBlob: p.blob_sha, add: { upstreamPath: p.upstream_path } });
    }
  } catch (e) {
    return { ok: false, message: githubBusyMessage(e) ?? "The original's files can't be read right now, so nothing was taken. Please try again." };
  }
  // Pages named by their chapter's title as written (blind round 4 S5).
  const chapters = chaptersFromManifest(await c.repo.readFile(head, "alembic.json").catch(() => null));
  const goneNote = gone.length ? ` Not taken, because you moved or removed ${gone.length === 1 ? "it" : "them"} here: ${gone.map((p) => pageName(p, chapters)).join(", ")}.` : "";
  const named = (ps: string[]) => [...new Set(ps)].map((p) => pageName(p, chapters)).join(", ");
  const changedNote = (changedSince.length ? ` ${named(changedSince)} changed since you looked and ${changedSince.length === 1 ? "needs" : "need"} your choice again: look again and choose.` : "")
    + (newerUpstream.length ? ` The original changed ${named(newerUpstream)} again since you looked: look again and choose.` : "");
  const choiceNote = needChoice.length ? ` ${needChoice.length === 1 ? "One page needs" : `${needChoice.length} pages need`} your choice where you and the original changed the same passage (${named(needChoice)}): open “see the difference”, choose, and take ${needChoice.length === 1 ? "it" : "them"} again.` : "";
  if (!items.length) return { ok: false, message: gone.length || needChoice.length || changedSince.length || newerUpstream.length ? `Nothing was taken.${changedNote}${choiceNote}${goneNote}` : "The original's files can't be read right now. Please try again." };
  // One write holds at most MAX_SYNC_FILES files and MAX_SYNC_BYTES: more are taken in several (audit r2 LOW 5).
  const chunks: number[][] = [[]];
  let size = 0;
  items.forEach((t, k) => {
    const cur = chunks[chunks.length - 1]!;
    if (cur.length && (cur.length >= MAX_SYNC_FILES || size + t.bytes > MAX_SYNC_BYTES)) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1]!.push(k);
    size += t.bytes;
  });
  let taken = 0;
  const takenPaths: string[] = [];
  for (const chunk of chunks) {
    let writeId: string;
    const part = chunk.map((k) => items[k]!);
    try {
      writeId = (await enqueueSync(sql, { actorId, packageId, syncId: randomUUID(), files: part.map((x) => x.file), fromOpenEditor: false, summary: takeSummary(link.title, part.length),
        // Should the page change at the very moment, History says the update was kept beside it, never "took" (P1).
        keptSummary: `An update from “${link.title.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120)}” kept as the other version (the page changed at the same moment)` })).writeId;
    } catch (e) {
      if (!taken) return { ok: false, message: `The update can't be taken: ${plain(e, "please try again")}.` };
      break; // what was queued stands; the rest stays offered
    }
    const taking = (x: Item) => ({ writeId, upstreamVersion: x.upstreamVersion, localVersion: x.localVersion, upstreamBlob: x.upstreamBlob });
    const updated = part.filter((x) => !x.add);
    const added = part.filter((x) => x.add);
    if (updated.length) await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(updated.map((x) => ({ key: x.key, taking: taking(x) })))]);
    if (added.length) await sql.query(`select public.upstream_link_add($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(added.map((x) => ({
      key: x.key, upstreamPath: x.add!.upstreamPath, localPath: x.file.path, upstreamVersion: x.upstreamVersion, localVersion: x.localVersion, binary: false, upstreamBlob: x.upstreamBlob, taking: taking(x),
    })))]);
    taken += part.length;
    takenPaths.push(...part.map((x) => x.file.path));
  }
  await refreshUpstream(packageId, actorId);
  const rest = items.length - taken;
  // Exactly what happened (audit round 4 A1).
  const keptNote = combined ? ` Your own changes elsewhere in ${combined === 1 ? "that page are" : `${combined} of those pages are`} kept.` : "";
  // One line, each page named once (blind round 4 LOW).
  const chose = [choseMine.length ? `you kept yours in ${named(choseMine)}` : "", choseTheirs.length ? `you took the original's in ${named(choseTheirs)}` : "",
    choseMixed.length ? `you chose passage by passage in ${named(choseMixed)}` : ""].filter(Boolean);
  const choseNote = chose.length ? ` Where you both changed the same passage, ${chose.join("; ")}.` : "";
  // Every page named, added pages too (blind round 4 LOW).
  return { ok: true, message: `Taking ${listNames(takenPaths.map((p) => pageName(p, chapters)))}; ${taken === 1 ? "it shows" : "they show"} in a few seconds.${items.some((x) => x.file.baseVersion !== null) ? " Your earlier versions are in History." : ""}${keptNote}${choseNote}${rest ? ` ${rest} more couldn't be queued now: take ${rest === 1 ? "it" : "them"} again.` : ""}${changedNote}${choiceNote}${goneNote}` };
}

/**
 * "See the difference" for one page (blind round A M4, re-check R2): this course's page now against the page after
 * Take (the original's new text, combined with this course's own edits where it can be), or a new page's text.
 * Null when it can't be read now.
 */
export type UpdateDifference = { localPath: string; mine: string | null; version: string | null } & ({ kind: "after"; after: string; combined: boolean; replaced: boolean } | { kind: "choose"; keepMine: string; takeTheirs: string; whole: boolean; passages: Passage[]; hash: string });

export async function updateDifference(packageId: string, key: string): Promise<UpdateDifference | null> {
  const sql = directDb();
  if (!sql) return null;
  const link = await upstreamLink(packageId);
  if (!link) return null;
  const side = await publicSide(link.upstreamId, await readerOf(packageId));
  const c = await courseRepo(packageId);
  if (!side || !c) return null;
  const head = await c.repo.head();
  if (key.startsWith("new:")) {
    const path = key.slice(4);
    const { rows: pf } = await sql.query<{ blob_sha: string; version: string | null }>(`select blob_sha, version from public.published_files where package_id = $1 and path = $2`, [link.upstreamId, path]);
    if (!pf[0]?.version) return null;
    const theirs = new TextDecoder().decode(await side.client.getBlob(side.coords, pf[0].blob_sha));
    if (sha256Text(theirs) !== pf[0].version) return null;
    const mine = await c.repo.readFile(head, path);
    return { localPath: path, mine, version: mine === null ? null : textVersion(mine), kind: "after", after: theirs, combined: false, replaced: mine !== null };
  }
  const row = (await pendingUpdates(packageId)).find((r) => r.file_key === key && r.change === "changed" && !r.is_binary && !ownSiteFile(r.upstream_path) && !ownSiteFile(r.local_path));
  const l = link.files.find((f) => f.key === key);
  if (!row || !l) return null;
  const { rows: pf } = await sql.query<{ blob_sha: string; version: string }>(`select blob_sha, version from public.published_files where package_id = $1 and path = $2`, [link.upstreamId, row.upstream_path]);
  if (!pf[0]) return null;
  const theirs = new TextDecoder().decode(await side.client.getBlob(side.coords, pf[0].blob_sha));
  if (sha256Text(theirs) !== pf[0].version) return null;
  const mine = await c.repo.readFile(head, row.local_path);
  if (mine === null) return { localPath: row.local_path, mine, version: null, kind: "after", after: theirs, combined: false, replaced: false };
  const t = await planTake({ base: offerBaseOf(l), current: mine, theirs, localVersion: l.localVersion,
    readBlob: (sha) => side.client.getBlob(side.coords, sha), copyBase: () => copyTextAt(packageId, l.localPath, l.upstreamVersion), fallback: mergeFallback(packageId, l) });
  const version = textVersion(mine);
  return t.kind === "clean"
    ? { localPath: row.local_path, mine, version, kind: "after", after: t.text, combined: t.combined, replaced: false }
    : { localPath: row.local_path, mine, version, kind: "choose", keepMine: t.keepMine, takeTheirs: t.takeTheirs, whole: t.whole, passages: t.passages, hash: previewHash(t) };
}

/** "A", "A and B", "A, B and C". */
const listNames = (n: readonly string[]) => (n.length <= 2 ? n.join(" and ") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`);

/** The original's published blob of some pages (path → blob id and version), for the bases recorded when an update is answered. */
async function publishedBlobs(sql: Sql, packageId: string, paths: readonly string[]): Promise<Map<string, { blob: string; version: string | null }>> {
  if (!paths.length) return new Map();
  const { rows } = await sql.query<{ path: string; blob_sha: string; version: string | null }>(
    `select pf.path, pf.blob_sha, pf.version from public.published_files pf join public.course_upstreams u on u.upstream_id = pf.package_id
      where u.package_id = $1 and pf.path = any ($2::text[])`, [packageId, paths]);
  return new Map(rows.map((r) => [r.path, { blob: r.blob_sha, version: r.version }]));
}

/**
 * Keep mine: nothing written; the original's versions declined become the bases, and removals are said once. Only the
 * version shown is declined (audit round 6 H): each listed update posts the version it showed (`shown`); one the
 * original has published again since is left offered, and the person looks again.
 */
export async function keepMine(packageId: string, actorId: string, keys: readonly string[], shown: Readonly<Record<string, string>> = {}): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "This course can't be reached right now." };
  const refused = await decider(sql, packageId, actorId);
  if (refused) return { ok: false, message: refused };
  const asked = (await pendingUpdates(packageId)).filter((r) => keys.includes(r.file_key) && !r.taking);
  const skipping = keys.filter((k) => k.startsWith("new:")).map((k) => k.slice(4));
  const askedNew = skipping.length ? (await sql.query<NewPageRow>(`select * from public.upstream_new_pages($1)`, [packageId])).rows.filter((r) => skipping.includes(r.upstream_path)) : [];
  if (!asked.length && !askedNew.length) return { ok: false, message: "Nothing chosen." };
  const newer: string[] = [];
  const chosen = asked.filter((r) => r.change === "removed" || shown[r.file_key] === r.upstream_version || (newer.push(r.local_path), false));
  const skipRows = askedNew.filter((r) => shown[`new:${r.upstream_path}`] === (r.version ?? r.blob_sha) || (newer.push(r.upstream_path), false));
  const chapters = await chapterTitles(packageId);
  const again = newer.length ? ` The original changed ${[...new Set(newer)].map((p) => pageName(p, chapters)).join(", ")} again since you looked: look again and choose.` : "";
  if (!chosen.length && !skipRows.length) return { ok: false, message: `Nothing was kept.${again}` };
  // The version declined becomes Take's base, with its blob (blind round 3 P2), so the passage kept isn't offered again;
  // the blob only when it is that version's.
  const blobOf = await publishedBlobs(sql, packageId, chosen.filter((r) => r.change === "changed").map((r) => r.upstream_path));
  const blobFor = (r: PendingRow) => { const b = blobOf.get(r.upstream_path); return b && b.version === r.upstream_version ? { upstreamBlob: b.blob } : {}; };
  if (chosen.length) await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(chosen.map((r) =>
    r.change === "removed" ? { key: r.file_key, removedNoticed: true } : { key: r.file_key, upstreamVersion: r.upstream_version, ...blobFor(r) }))]);
  // New pages not added now aren't offered again until the original changes them (blind re-check R1).
  if (skipRows.length) await sql.query(`select public.upstream_skip($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(skipRows.map((r) => ({ upstreamPath: r.upstream_path, version: r.version ?? r.blob_sha })))]);
  await refreshUpstream(packageId, actorId);
  // The pages named, in the right number (blind round 4 LOW).
  const keptNames = [...chosen.map((r) => r.local_path), ...skipRows.map((r) => r.upstream_path)];
  const names = listNames([...new Set(keptNames)].map((p) => pageName(p, chapters.length ? chapters : null)));
  return { ok: true, message: `Kept your ${keptNames.length === 1 ? "version" : "versions"} of ${names}.${again}` };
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
  const blobOf = await publishedBlobs(sql, packageId, chosen.map((r) => r.upstream_path));
  await sql.query(`select public.upstream_baseline_set($1, $2, $3::text::jsonb)`, [packageId, actorId, JSON.stringify(chosen.map((r) => ({ key: r.file_key, upstreamVersion: r.upstream_version, ...(blobOf.get(r.upstream_path)?.version === r.upstream_version ? { upstreamBlob: blobOf.get(r.upstream_path)!.blob } : {}) })))]);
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
  // A page waiting for the owner exactly as it is now isn't sent again (final spot-check 2): no duplicate suggestions.
  const chapters = await chapterTitles(packageId);
  const already = offered.filter((o) => o.waiting).map((o) => pageName(o.link.localPath, chapters));
  const alreadyNote = already.length ? ` Not sent again: ${listNames(already)} ${already.length === 1 ? "is" : "are"} already waiting for the owner as ${already.length === 1 ? "it is" : "they are"} now.` : "";
  offered = offered.filter((o) => !o.waiting);
  if (!offered.length && already.length) return { ok: false, message: alreadyNote.trim().replace(/^Not sent again: /, "Nothing was sent: ") };
  // Each page carries the version it started from (this course's own copy of it, from its history), so the owner's
  // Accept can combine it with their page now (blind round A H2).
  const withBase = await Promise.all(offered.map(async (o) => ({ ...o, baseText: await baseTextOf(packageId, o.link, link.upstreamId).catch(() => null) })));
  // Pages named by their titles (blind round 4 T1); a page that can't go is named, the others still go.
  const built = buildSuggestion(withBase, note, (p) => pageName(p, chapters));
  if (!built.ok) return { ok: false, message: built.reason };
  const leftOut = built.refused.length ? ` Not sent: ${built.refused.map((r) => r.why).join(" ")}` : "";
  try {
    await sql.query(`select public.suggestion_send($1, $2, $3, $4::text::jsonb, $5::text[])`, [actorId, packageId, built.note, JSON.stringify(built.files), built.paths]);
  } catch (e) {
    return { ok: false, message: plain(e, "The suggestion couldn't be sent. Please try again.") };
  }
  const sentNames = built.files.map((f) => pageName(link.files.find((l) => l.upstreamPath === f.path)?.localPath ?? f.path, chapters));
  return { ok: true, message: `Sent ${sentNames.join(", ")} to the owner of “${link.title}”. You'll see here when they decide.${leftOut}${alreadyNote}` };
}

/** The copy's own text of a linked page as it was when copied or last updated (its local version), or null. */
/**
 * The text of a page's merge base (audit round 3 F2): the original's page at that version, read from its public
 * repository by its blob, or this course's own history when it holds that very text. Null when neither proves it.
 */
async function baseTextOf(packageId: string, link: LineageEntry, upstreamId: string): Promise<string | null> {
  if (!link.mergeVersion) return null;
  if (link.mergeBlob) {
    const side = await publicSide(upstreamId, await readerOf(packageId));
    const t = side ? new TextDecoder().decode(await side.client.getBlob(side.coords, link.mergeBlob).catch(() => new Uint8Array())) : null;
    if (t !== null && sha256Text(t) === link.mergeVersion) return t;
  }
  return copyTextAt(packageId, link.localPath, link.mergeVersion);
}

export async function withdrawSuggestion(actorId: string, id: string): Promise<Decision> {
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  try { await sql.query(`select public.suggestion_withdraw($1, $2::uuid)`, [actorId, id]); } catch (e) { return { ok: false, message: plain(e) }; }
  return { ok: true, message: "Withdrawn." };
}

/** Put an accepted suggestion back on the list (a failed queue); tried twice, true when it is open again. */
async function reopenDecided(sql: Sql, actorId: string, id: string): Promise<boolean> {
  for (let k = 0; k < 2; k++) {
    try { await sql.query(`select public.suggestion_decide($1, $2::uuid, 'open', null)`, [actorId, id]); return true; } catch { /* once more */ }
  }
  console.error("suggestion reopen failed:", id);
  return false;
}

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
    // Only a base the copy proved (the server's record of its merge base, or the text itself by its hash) is used;
    // anything else is no base, and the person is asked (audit round 3 F2).
    const proven = f.baseProof === "record" || (typeof f.baseText === "string" && sha256Text(f.baseText) === f.baseVersion);
    let base: string | null = typeof f.baseText === "string" && sha256Text(f.baseText) === f.baseVersion ? f.baseText : null;
    if (proven && base === null && current !== null && textVersion(current) === f.baseVersion) base = current;
    if (proven && base === null && sql) {
      const { rows: v } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3 limit 1`, [upstreamId, f.path, f.baseVersion]);
      const t = v[0] ? await read(v[0].commit_sha, f.path) : null; // a failed read throws: "try again", never no base (B2)
      base = t !== null && sha256Text(t) === f.baseVersion ? t : null;
    }
    out.push({ file: f, current, base, plan: planAccept({ base, current, theirs: f.text }) });
  }
  return out;
}

/**
 * Accept: every check first (the pages are the ones previewed, the choices made), then decided under the row lock
 * (for this course only) right before it is queued (audit round 6 E): a refusal never marks it accepted. Brought in
 * as planned: combined with the page now when the edits are in different places; where both changed the same
 * passage, the person's choice per passage. Only a failed queue reopens it (audit r1 L4).
 */
export async function acceptSuggestion(upstreamId: string, actorId: string, id: string, choice?: "ours" | "theirs" | Readonly<Record<string, "ours" | "theirs">>,
  /** The version of each page the person saw when choosing (audit round 4 A2). */
  previewed?: Readonly<Record<string, string>>,
  /** The hash of each option's exact text as previewed, `ours:<path>` / `theirs:<path>` (audit round 5 B2). */
  hashes?: Readonly<Record<string, string>>): Promise<Decision> {
  // One choice for every page, or one per page (audit round 3 LOW: a page that can't be combined is asked on its own).
  const choiceFor = (path: string) => (typeof choice === "object" ? choice[path] ?? choice[`${path}:0`] : choice);
  const passageChoice = (path: string, k: number) => (typeof choice === "object" ? choice[`${path}:${k}`] ?? choice[path] : choice);
  const sql = directDb();
  if (!sql) return { ok: false, message: "Not available right now." };
  type Row = { upstream_id: string; author_id: string; note: string; files: SuggestionFile[]; state?: string };
  let row: Row | undefined;
  // Read, not decided: nothing is recorded until every check has passed (audit round 6 E).
  try {
    row = (await sql.query<Row>(`select s.upstream_id, s.author_id, s.note, s.files, s.state from public.course_suggestions s where s.id = $1::uuid`, [id])).rows[0];
  } catch (e) {
    return { ok: false, message: plain(e) };
  }
  if (!row) return { ok: false, message: "That suggestion can't be found." };
  if (row.upstream_id !== upstreamId) return { ok: false, message: "That suggestion is for another course." };
  if (row.state && row.state !== "open") return { ok: false, message: "That suggestion was already decided or withdrawn." };
  let planned: PlannedFile[] | null;
  // A page or base that can't be read right now: try again later; never planned as if there were no base (B2).
  const cantRead = async (e?: unknown) => ({ ok: false as const, message: githubBusyMessage(e) ?? "This course's pages can't be read right now, so the suggestion is still open. Please try again in a moment." });
  try { planned = await planSuggestion(upstreamId, row.files); } catch (e) { return cantRead(e); }
  if (!planned) return cantRead();
  // A choice binds to the page the person saw (audit round 4 A2): planned on that version and queued on it, so a newer
  // save by someone else meets the version rule and is kept, never overwritten. A choice whose page version isn't
  // known keeps the page's own passages; a whole page without it is queued so that both versions are kept.
  // The page must still be the one previewed (blind round 3 P1): if it changed since, nothing is written, the suggestion
  // stays open and the person looks again. A deliberate Accept is never queued against a stale version.
  const unknownSeen = new Set<string>();
  for (const p of planned) {
    const seen = previewed?.[p.file.path];
    // A page seen and deleted since is not put back (audit round 6 F): it changed since you looked.
    if (p.current === null && !seen) continue;
    if (!seen) { unknownSeen.add(p.file.path); continue; }
    if (p.current === null || seen !== textVersion(p.current)) {
      return { ok: false, message: `${pageName(p.file.path, await chapterTitles(upstreamId))} changed since you looked, so nothing was written: look again and choose.` };
    }
  }
  // Where both changed the same passage, the person chooses per passage (blind re-check R2): their own passage kept,
  // or theirs taken; every other change on either side is in the page either way. Without a choice, nothing is decided.
  if (planned.some((p) => (p.plan.kind === "no-base" && !choiceFor(p.file.path)) || (p.plan.kind === "overlap" && p.plan.passages.some((_, k) => !passageChoice(p.file.path, k))))) {
    return { ok: false, message: "This suggestion touches a passage you also changed: choose which to keep." };
  }
  // Written only as previewed (audit round 5 B2): the passages shown must be the ones at stake now.
  if (hashes) {
    for (const p of planned) {
      if (p.plan.kind !== "overlap" && p.plan.kind !== "no-base") continue;
      const posted = hashes[p.file.path];
      if (posted === undefined) continue;
      const now = p.plan.kind === "overlap" ? previewHash({ passages: p.plan.passages }) : previewHash({ passages: [], whole: true, keepMine: p.current ?? "", takeTheirs: p.file.text });
      if (posted !== now) {
        return { ok: false, message: `${pageName(p.file.path, await chapterTitles(upstreamId))} changed since you looked, so nothing was written: look again and choose.` };
      }
    }
  }
  const files: RowFile[] = [];
  for (const p of planned) {
    if (p.plan.kind === "unchanged") continue;
    if (p.plan.kind === "add") files.push({ path: p.file.path, baseVersion: null, text: p.plan.text });
    else if (p.plan.kind === "clean") files.push({ path: p.file.path, baseVersion: textVersion(p.current!), text: p.plan.text });
    else if (p.plan.kind === "overlap") {
      // One choice per passage (`<path>:<n>`), or one for all of the page's passages; unknown page version: keep the page's.
      const picks = p.plan.passages.map((_, k) => (unknownSeen.has(p.file.path) ? "ours" : passageChoice(p.file.path, k)));
      const text = picks.every((x) => x === "ours") ? p.plan.keepOurs : picks.every((x) => x === "theirs") ? p.plan.takeTheirs
        : resolvePassages(p.base!, p.current!, p.file.text, picks, { deletionsAsk: p.current !== p.base });
      if (text === null) { return { ok: false, message: `${pageName(p.file.path, await chapterTitles(upstreamId))}: choose for each passage, then accept.` }; }
      files.push({ path: p.file.path, baseVersion: textVersion(p.current!), text });
    }
    // No common version to combine from: theirs only when chosen (the page's own version stays in History); on a page
    // whose seen version isn't known, queued against no version, so the version rule keeps both.
    else if (choiceFor(p.file.path) === "theirs") files.push({ path: p.file.path, baseVersion: unknownSeen.has(p.file.path) ? NO_BASE : textVersion(p.current!), text: p.file.text });
  }
  // Decided now, under the row lock, for this course only (L3); someone else deciding meanwhile wins.
  let decided: Row | undefined;
  try {
    decided = (await sql.query<Row>(`select upstream_id, author_id, note, files from public.suggestion_decide($1, $2::uuid, 'accepted', null, $3)`, [actorId, id, upstreamId])).rows[0];
  } catch (e) {
    return { ok: false, message: plain(e) };
  }
  if (!decided || decided.upstream_id !== upstreamId) {
    if (decided) await reopenDecided(sql, actorId, id);
    return { ok: false, message: "That suggestion can't be found." };
  }
  if (!files.length) {
    await sql.query(`select public.suggestion_accepted_queued($1::uuid, 'none')`, [id]).catch(() => {});
    return { ok: true, message: "Accepted: your pages already had these changes." };
  }
  const author = await personName(sql, row.author_id);
  const overlap = planned.some((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base");
  // What was actually applied (a choice on an unknown page version keeps the page's passages).
  // A whole page queued against no version is kept as the other version, not taken (audit round 5 B3).
  const asked = planned.filter((p) => p.plan.kind === "overlap" || p.plan.kind === "no-base")
    .flatMap((p) => (p.plan.kind === "overlap" ? p.plan.passages.map((_, k) => (unknownSeen.has(p.file.path) ? "ours" : passageChoice(p.file.path, k)))
      : [unknownSeen.has(p.file.path) ? (choiceFor(p.file.path) === "theirs" ? "kept" : "ours") : choiceFor(p.file.path)]));
  const how = !overlap ? "" : asked.every((c) => c === "theirs") ? ", with their version where you had both changed the same passage"
    : asked.every((c) => c === "ours") ? ", keeping your version where you had both changed the same passage"
    : asked.every((c) => c === "kept") ? ", their page kept as the other version (the page changed since you looked)"
    : ", choosing passage by passage where you had both changed the same passage";
  const keptOther = asked.some((c) => c === "kept");
  let writeId: string;
  try {
    writeId = (await enqueueSync(sql, {
      actorId, packageId: upstreamId, syncId: randomUUID(), fromOpenEditor: false, summary: overlap ? `${acceptSummary(author, "")}${how}`.slice(0, 200) : acceptSummary(author, row.note),
      keptSummary: `Suggestion from ${author.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 80) || "an adopter"}: kept as the other version (you both changed the same passage)`,
      files,
    })).writeId;
  } catch (e) {
    // Never left "accepted" with nothing written: if it can't be put back on the list either, say so.
    if (!(await reopenDecided(sql, actorId, id))) return { ok: false, message: "It couldn't be brought in, and it couldn't be put back on your list just now: please reload this page in a moment." };
    return { ok: false, message: `It couldn't be brought in, so it is still open: ${plain(e, "please try again")}.` };
  }
  await sql.query(`select public.suggestion_accepted_queued($1::uuid, $2)`, [id, writeId]).catch((e) => console.error("suggestion queued:", (e as Error).message));
  return { ok: true, message: overlap
    ? `Accepted${how}; every other change is kept. It shows in a few seconds.${keptOther ? " Where the page changed since you looked, their page is kept as the other version: choose which stays in Needs you." : ""}`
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
