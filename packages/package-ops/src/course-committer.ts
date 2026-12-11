/**
 * The course committer (docs/specs/v3/write-path-v3.md §3, queue-and-jobs-v3
 * §2–§3): the single consumer that turns a course's queue rows into commits
 * on its working repo, in strict order, under a fenced lease.
 *
 * Pure orchestration over two seams — the queue store (Postgres functions of
 * migration 0037) and the working repo (GitHub via @alembic/github-bridge) —
 * so it is tested with fakes and runs unchanged on the worker.
 */

import { isTermFilePath, privateTermsOf, generatedDocument, themePagesOf, pageKindOf, siteTypeOf, profileFor, siteTypeKeyOf, SITE_TYPES, UnknownCourseType, editsFor, type ContentProfile, type SiteType, type WorkingManifestV3, can, canWritePath, citationFileName, isPrivateFilesPath, editsForPath, termFormPathKind, licenceFileNames, fileKind, isRecordsPath, isServerOnlyPath, isSvgPath, mediaProblems, newDocId, normalizePath, svgProblems, unitPartForPath, sha256Hex, followFiles, followCoursePages, legacyOnPages, setStatuses, termPagesStatusWritten, followTermItems, termsWithItems, termItemPath, type TermEntry, WorkingManifestV3Schema, type Role, type StatusMap } from "@alembic/package-contract";
import { applyCourseOp, CHAPTER_OPS, TERM_ITEM_OPS, TERM_OPS, MAX_THEME_PAGES, parseCourseOp, type ChapterSnapshot } from "./course-ops";
import { decideFile, type FileDecision, type FileKind } from "./version-rule";
import { keepPageHeader } from "./page-header";
import { relicenceCheck } from "./upstream-v3";
import { COMPACTED_REFUSAL, isCompactedStub } from "./queue-retention";
import { mapLimit, READ_CONCURRENCY } from "./publish-job";

/* -------------------------------------------------------------------------- *
 * Seams
 * -------------------------------------------------------------------------- */

export type RowKind = "sync" | "changeset" | "outside" | "restore" | "system" | "courseop";
export type RowStatus = "done" | "bounced" | "refused" | "failed" | "retry";

export interface QueueRow {
  id: string;
  packageId: string;
  kind: RowKind;
  actorId: string | null;
  invokerId: string | null;
  attempts: number;
  payload: RowPayload;
  /** Times the row was reclaimed while 'processing' (a worker died). */
  abandons?: number;
  /** Commits built for this row by earlier attempts (recorded before their ref move). */
  plannedShas?: string[];
  /** The row waited through an outage/retry of the course before being processed. */
  afterOutage?: boolean;
}

export interface RowFile {
  path: string;
  baseVersion: string | null;
  /** null = delete (unless `blob` or `movedFrom` is set: then null and unused) */
  text: string | null;
  /** Restores (history-v3 §3): the commit the old version is taken from. */
  restoreOf?: string;
  /**
   * A non-text restore brought back under a free name (file-drive-v3, "Bring them back": "name (2)" when its name is
   * taken now): the path the blob had at `restoreOf`. Only in the same folder and with the same ending as `path`, so a
   * restore never carries a file to another place (never across Private and public).
   */
  restoreFrom?: string;
  /** A non-text file (contract v3 §11.2): a blob the upload route created and recorded in the ledger. */
  blob?: { sha: string; size: number };
  /** For `blob` and `movedFrom` entries: the blob id the change was made from (null = a new file). */
  baseBlob?: string | null;
  /**
   * A move: this file's content and mode come from `movedFrom` at the head, which is deleted in the same commit. A text
   * file's move may carry `text` (course-map-v3 V6: its links rewritten for the new place, in the same commit); the
   * source must still be the version seen (`baseBlob`), as for any move.
   */
  movedFrom?: string;
}

/**
 * A queue row's payload. After the row finishes, write_queue_compact (migration 0104, queue-and-jobs-v3 §10) keeps only
 * a stub: small top-level values, `op`, sync/restore file paths with each text's sha256. A new field that something
 * reads on finished rows must be kept there too.
 */
export interface RowPayload {
  files: RowFile[];
  /** System rows only (Door C undo): write each file exactly as given, without the version rule. */
  force?: boolean;
  /**
   * Door C's own rows (an undo, a restore after a rewrite): the exact head they write over (door-c-v3 §2). Built only on
   * that head, whatever the line says (the line moves to their commit); the head moved on: refused (Door C judges the
   * newer change). Only Door C sets it.
   */
  over?: string;
  /**
   * Door C's own rows: the line they were judged against (G5 r5; null: no line yet). Built only while the line is still
   * that (else superseded: Door C judges anew); ending without writing moves the line to `over` only by compare-and-set
   * from it (L-A). Absent on rows from before: neither is checked, and the line is left as it is.
   */
  line?: string | null;
  /**
   * Door C's restore after a rewrite (door-c-v3 §2): the name of the snapshot keeping the course as it was, for the
   * owner's follow-up item when the row ends without writing (G5 r4 L2).
   */
  snapshot?: string;
  fromOpenEditor?: boolean;
  /** Paths that already have an open Both-changed item involving another person. */
  openItemsWithOther?: string[];
  summary?: string;
  /**
   * History's line when a file of this row was kept as the other version (Both changed) rather than taken: the summary
   * then would claim something that isn't in the page (blind round A H2: "Suggestion … accepted" over a page without it).
   */
  keptSummary?: string;
  /** `courseop` rows: the operation and its arguments (contract v3 §13), applied at the head. */
  op?: unknown;
  /** `changeset` rows of automatic jobs: the agent's rights never exceed a co-author's (agent-runtime §10.4). */
  rightsCap?: "co-author";
  /** `changeset` rows: the release of the type package's tools the job ran with, set by the server at hand-in (D5/D6). */
  harness?: { name: string; version: string };
}

export interface QueueStore {
  acquire(packageId: string, holder: string): Promise<string | null>;
  next(packageId: string, holder: string, fence: string): Promise<QueueRow | undefined>;
  finish(input: { id: string; holder: string; fence: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number }): Promise<void>;
  /** The actor's role in the course now (re-check at execution). */
  roleOf(packageId: string, userId: string): Promise<Role>;
  /** Text of an earlier version of a file, if Alembic can still find it; undefined = unavailable. */
  baseText(packageId: string, path: string, version: string): Promise<string | null | undefined>;
  /** Is this attempt still the live claim on the row? (Checked right before every ref move.) */
  claimCurrent?(rowId: string, holder: string, fence: string, attempts: number): Promise<boolean>;
  /**
   * Save speed, second batch (queue-and-jobs-v3 §3.1): are all these claims still current? One question for a whole
   * batch, each row checked exactly as `claimCurrent` checks it. Not given: asked row by row.
   */
  claimsCurrent?(claims: Array<{ id: string; attempts: number }>, holder: string, fence: string): Promise<boolean>;
  /**
   * Record this attempt's built commits only while its claim is current, in one fenced call: false (nothing recorded)
   * when the claim was lost. Given: no separate `claimCurrent` is asked before it. Not given: `claimCurrent`, then
   * `recordPlanned`, as before.
   */
  recordPlannedIfCurrent?(rowId: string, holder: string, fence: string, attempts: number, shas: string[]): Promise<boolean>;
  /**
   * Renew (or take) the lease and claim the next row in one call (migration 0116, `committer_take`). `fence` null: take
   * or renew whatever the lease is; given: claim nothing unless the lease is still that fence. Not given: `acquire`,
   * then `next`.
   */
  acquireNext?(packageId: string, holder: string, fence: string | null): Promise<{ fence: string | null; row?: QueueRow }>;
  /**
   * The lease's length in ms, when every write of this store is fenced on a live lease in the database (and a lease is
   * taken over only after it lapsed there): the committer then renews only when less than the next step needs is left
   * (queue-and-jobs-v3 §3.1). Not given: renewed before every step, as before.
   */
  leaseMs?(): number;
  /** Is this blob in the course's upload ledger, recorded for this kind of file? (contract v3 §11.2, K1.10) */
  blobKnown?(packageId: string, sha: string, kind: string): Promise<boolean>;
  /**
   * Why an agent changeset may not run now (the course is read-only, the session is paused by the owner or for a
   * handout), or null. Asked at execution, with the other re-checks (agent-runtime §15, M4).
   */
  changesetBlocked(row: QueueRow): Promise<string | null>;
  /**
   * For a course adapted from another (adapt-suggest-update-v3 §4): the licences a licence change must keep to, the one
   * the course was adapted under and the original's as last acknowledged (fail-closed: each must allow the new one).
   * Null when it wasn't adapted.
   */
  upstreamLicences?(packageId: string): Promise<string[] | null>;
  /** The paths in the course's public copy now (`published_files`), for This semester's first term operation (§7). */
  publishedPaths?(packageId: string): Promise<string[]>;
  /** Record the commits built for this attempt, before the ref moves. */
  recordPlanned?(rowId: string, holder: string, fence: string, attempts: number, shas: string[]): Promise<void>;
  /**
   * The course's line (door-c-v3 §2, G5 r3): `head`, the accepted current version of the working repo (line_head;
   * null: none recorded yet), and, only when there is none, `own`, Alembic's newest finished commit. Rows are built
   * only on the line. Not given (or null): no check.
   */
  line?(packageId: string): Promise<{ head: string | null; own: string | null } | null>;
  /** Move the line from `from` to `to` by compare-and-set (after a ref move); false when it was no longer `from`. */
  advanceLine?(packageId: string, from: string | null, to: string): Promise<boolean>;
  /**
   * Write batching (write-batching-v3 rule 1): claim the row `next` would return once the rows in `claimed` are
   * finished, but only when it is a `sync` row that is queued (or due for retry) and depends on nothing; otherwise
   * claim nothing (the batch ends where that row stands). Claimed exactly as `next` claims a row.
   */
  nextInBatch?(packageId: string, holder: string, fence: string, claimed: string[]): Promise<QueueRow | undefined>;
  /**
   * Write batching: give back the claim on a row that was claimed but not decided (or whose decision rested on
   * commits that did not land), as if it had not been claimed: queued again, the attempt not counted. Fenced; a
   * claim already lost is left alone.
   */
  release?(rowId: string, holder: string, fence: string, attempts: number): Promise<void>;
  /**
   * Door C's own row (`over`, door-c-v3 §2), claimed out of order: the oldest one queued or due, claimed as `next`
   * claims. Asked when the row at the front waits off the line, so the row that moves the line is never kept behind
   * it (G5 r3). Not given: rows are taken in order only.
   */
  nextOver?(packageId: string, holder: string, fence: string): Promise<QueueRow | undefined>;
  /**
   * A row waiting for Door C (door-c-v3 §2, G5 r2 M-C): back to wait `retryAfterSeconds`, the attempt given back as
   * `release` does (held cycles are not tries and don't grow the back-off), and Door C's look at the course hurried
   * (L-C). Fenced; a claim already lost is left alone. Not given: finished as an ordinary retry.
   */
  hold?(input: { id: string; holder: string; fence: string; attempts: number; error: string; retryAfterSeconds: number }): Promise<void>;
  /**
   * Door C's row (`over`) ended without writing, refused for its own reason or failed (G5 r4 L2): the owner, told
   * earlier that the changes were put back or undone, is told they couldn't be written back (naming the snapshot that
   * keeps the earlier version). Never fails the row.
   */
  doorCNotWritten?(row: QueueRow): Promise<void>;
}

export interface WorkingRepo {
  head(): Promise<string>;
  readFile(ref: string, path: string): Promise<string | null>;
  /** Every file path at `ref` (needed by course operations). */
  listPaths?(ref: string): Promise<string[]>;
  /** Every file at `ref` with its blob id and mode (non-text files, deletes and moves). */
  treeAt?(ref: string): Promise<Map<string, { sha: string; mode: string }>>;
  /** A blob's bytes (restored figures are checked like uploads). */
  readBlob?(sha: string): Promise<Uint8Array>;
  commitChain(input: {
    expectedHead: string;
    steps: Array<{ message: string; files: Array<ChainEntry> }>;
    /** Called with the built commit SHAs after they exist and before the ref moves; throwing aborts the move. */
    beforeMove?: (shas: string[]) => Promise<void>;
    /** Aborted at the attempt's deadline: the ref must not move (checked again right before the update). */
    signal?: AbortSignal;
  }): Promise<{ commitShas: string[]; head: string }>;
  /**
   * Write batching: build the chain on `parent` WITHOUT moving the branch (the commits are real and readable by SHA).
   * `parentTree` (when known) saves reading the parent commit.
   */
  buildChain?(input: { parent: string; parentTree?: string; steps: Array<{ message: string; files: Array<ChainEntry> }> }): Promise<{ commitShas: string[]; head: string; tree: string }>;
  /** Write batching: move the branch from `expectedHead` to its descendant `to`, guarded as commitChain's move (throws on a moved head). */
  moveRef?(input: { expectedHead: string; to: string; signal?: AbortSignal }): Promise<void>;
  /** A commit's message (a landed row's outcomes are read from its trailers when it is deeper than the scan). */
  commitMessage?(sha: string): Promise<string>;
  /** Is `commit` the head or one of its ancestors? (A restore reads only the course's own history.) */
  isAncestor?(commit: string, head: string): Promise<boolean>;
  /** Newest first. `byAlembic` must be true only for commits Alembic itself wrote (its App identity). */
  recentCommits(limit: number): Promise<Array<{ sha: string; message: string; byAlembic?: boolean }>>;
  /**
   * True when `recentCommits` never flags `byAlembic` (the GitHub adapter): a row's landing is then recognised only by
   * its planned commits, so a row without any is not scanned (queue-and-jobs-v3 §3.1).
   */
  landedByPlanOnly?: boolean;
}

/** One file in a commit: text (null = delete) or an existing blob by id. */
export type ChainEntry = { path: string; content: string | null } | { path: string; blobSha: string; mode?: "100644" | "100755" };

/** Errors the repo seam may throw, classified by the committer (queue-and-jobs §2.4). */
export class RepoUnavailableError extends Error {
  constructor(readonly kind: "outage" | "access", message: string) {
    super(message);
    this.name = "RepoUnavailableError";
  }
}
export class AttemptSuperseded extends Error {
  constructor() {
    super("attempt superseded");
    this.name = "AttemptSuperseded";
  }
}
export class HeadMoved extends Error {
  constructor() {
    super("head moved");
    this.name = "HeadMoved";
  }
}

/* -------------------------------------------------------------------------- *
 * Helpers
 * -------------------------------------------------------------------------- */

/** The most files one term moved into Private or back out in one change. */
const MAX_TERM_MOVE = 2000;
export const MAX_ATTEMPTS = 8;
export const MAX_REDECIDE = 5;
/** One page of the branch's history (GitHub lists at most 100 commits per call): deep enough for a whole batch. */
export const TRAILER_SCAN = 100;

/**
 * How a file combines: from the course's own site type definition (`edits`), never from the core's own idea of
 * folders (FD-10). No definition given: the default type's (callers with no course).
 */
export function kindForPath(path: string, def?: SiteType): FileKind {
  const k = fileKind(path);
  if (k !== null && k !== "text" && !/\.svg$/i.test(path)) return "binary";
  if (/\.(pdf|zip|mp4|mp3|woff2?)$/i.test(path)) return "binary";
  // A page of This semester's forms (the course-website add-on's, not the type's): field by field, entry by entry.
  if (termFormPathKind(path)) return "constructs";
  return def ? editsFor(def, path) : editsForPath(path);
}

/**
 * The course's settings at a version, read once per decision: its own type key and (when valid) the parsed manifest.
 * `text()` is the same one read of alembic.json, as text (a failed read throws there, as a read of its own would).
 */
type SettingsReader = (() => Promise<{ typeKey: string; manifest: WorkingManifestV3 | null }>) & { text(): Promise<string | null> };
function settingsReader(repo: WorkingRepo, head: string): SettingsReader {
  let read: Promise<string | null> | null = null;
  const text = () => (read ??= quiet(repo.readFile(head, "alembic.json")));
  let p: Promise<{ typeKey: string; manifest: WorkingManifestV3 | null }> | null = null;
  const get = () => (p ??= (async () => {
    let raw: unknown = null;
    try { raw = JSON.parse((await text()) ?? "null"); } catch { raw = null; }
    const parsed = WorkingManifestV3Schema.safeParse(raw);
    return { typeKey: siteTypeKeyOf(raw as { type?: unknown } | null), manifest: parsed.success ? parsed.data : null };
  })());
  return Object.assign(get, { text });
}

/** A promise started ahead of its use: a failure is not "unhandled" meanwhile, and still throws where it is awaited. */
function quiet<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

/** Is this file decided by the text version rule (not on the tree: a figure, a move, a delete of a kept-by-blob file)? */
function textDecided(row: QueueRow, file: RowFile): boolean {
  if (file.blob || file.movedFrom) return false;
  if (file.text === null && row.kind !== "system" && row.kind !== "outside" && ((fileKind(file.path) && fileKind(file.path) !== "text") || ((isPrivateFilesPath(file.path) || isTermFilePath(file.path)) && file.baseBlob))) return false;
  return true;
}

/**
 * The reads a row's text decisions need, asked of GitHub together (save speed, 2026-12-08): each text file's current
 * text at the head and its base text, and the course's settings. Independent of each other; the decisions use them in
 * the same order as before, so only the waiting changes. Reads a decision won't make are not asked for: no base text
 * for a restore or a system write that doesn't use one, no settings for rows that don't read them.
 */
function prefetchTexts(row: QueueRow, store: QueueStore, repo: WorkingRepo, head: string, settings: SettingsReader) {
  const current = new Map<string, Promise<string | null>>();
  const base = new Map<string, Promise<string | null | undefined>>();
  const forced = row.kind === "system" && row.payload.force === true;
  let needSettings = false;
  for (const file of row.payload.files) {
    if (!textDecided(row, file)) continue;
    current.set(file.path, quiet(repo.readFile(head, file.path)));
    // A restore's page status follows it (followStatus reads the settings after the decision): asked with its texts
    // (save speed, second batch: it was one more request after them). No base text: a restore isn't combined.
    if (row.kind === "restore") { needSettings = true; continue; }
    if (forced || (row.kind === "system" && file.path === "alembic.json")) continue;
    needSettings = true;
    if (file.baseVersion !== null) base.set(file.path, quiet(Promise.resolve().then(() => store.baseText(row.packageId, file.path, file.baseVersion!))));
  }
  if (needSettings) void quiet(settings());
  return { current, base };
}

function trailers(row: QueueRow, extra: Record<string, string> = {}): string {
  const lines: Record<string, string> = {
    "Alembic-Write": row.id,
    "Alembic-Door": row.kind,
    ...(row.actorId ? { "Alembic-Actor": row.actorId } : {}),
    ...(row.invokerId ? { "Alembic-On-Behalf-Of": row.invokerId } : {}),
    ...extra,
  };
  return Object.entries(lines)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

/**
 * Did an earlier attempt of this row land? A commit counts only if it is one
 * this row recorded before its ref move (`plannedShas`), or — for adapters
 * that can prove it — one flagged `byAlembic`. A trailer on a pushed commit
 * proves nothing (G2 finding 4, G2 r2 design risk).
 */
function rowCommits(row: QueueRow, recent: Array<{ sha: string; message: string; byAlembic?: boolean }>) {
  const planned = new Set(row.plannedShas ?? []);
  return recent.filter(
    (c) =>
      planned.has(c.sha) ||
      (c.byAlembic === true && c.message.split("\n").some((l) => l.trim() === `Alembic-Write: ${row.id}`)),
  );
}

/**
 * Could the trailer scan find anything for this row? Not when the adapter recognises a landing only by planned commits
 * (`landedByPlanOnly`) and the row has none: an attempt's commits reach the branch only after they were recorded on the
 * row under its current claim, and every later claim reads them (Invariant P, queue-and-jobs-v3 §3.1).
 */
export function scanNeeded(row: Pick<QueueRow, "plannedShas">, repo: Pick<WorkingRepo, "landedByPlanOnly">): boolean {
  return repo.landedByPlanOnly !== true || (row.plannedShas?.length ?? 0) > 0;
}

const isHeadMoved = (e: unknown) => e instanceof HeadMoved || (e instanceof Error && e.name === "HeadMovedError");

/**
 * The recorded result of a row that already landed: commits and per-file outcomes from its trailers (G2 r2). Its
 * planned commits are looked for in one page of the branch's history; one not found there is asked about directly
 * (is it in the head's history?) when the repo can answer, so a row is recognised however far the branch has moved
 * on since (write-batching-v3: a batch's oldest row sits up to BATCH_MAX commits deep before anyone else commits).
 * `head` is the branch's head now; `at` the row's own newest commit. The direct question is asked only when
 * `deep` (the attempt's first check): the later checks look for a competing holder's landing, which is recent.
 */
async function alreadyLanded(row: QueueRow, repo: WorkingRepo, deep = true): Promise<RowResult | null> {
  // Nothing to find (queue-and-jobs-v3 §3.1): with an adapter that never flags `byAlembic`, only planned commits count,
  // and a row has none until an attempt of it recorded them (fenced, before any move of that attempt).
  if (!scanNeeded(row, repo)) return null;
  const recent = await repo.recentCommits(TRAILER_SCAN);
  let mine = rowCommits(row, recent);
  const head = recent[0]?.sha;
  if (deep && mine.length === 0 && head && row.plannedShas?.length && repo.isAncestor && repo.commitMessage) {
    // Planned commits are recorded oldest first, one chain per attempt, and at most one attempt's chain is on the
    // branch: walk back from the newest and stop once the landed run has ended (one question per planned commit at
    // most; usually one per attempt).
    const seen = new Set(recent.map((c) => c.sha));
    const landed: string[] = [];
    for (const sha of [...new Set(row.plannedShas)].reverse()) {
      if (seen.has(sha)) continue;
      if (await repo.isAncestor(sha, head)) landed.push(sha);
      else if (landed.length) break;
    }
    mine = await Promise.all(landed.map(async (sha) => ({ sha, message: await repo.commitMessage!(sha) }))); // newest first
  }
  if (mine.length === 0) return null;
  const files: FileOutcome[] = [];
  for (const c of mine) {
    for (const line of c.message.split("\n")) {
      // Only a reason after both-changed; later lines win (the real trailers come last) (G2 r3 LOW).
      const m = /^Alembic-File: (?:(landed|combined)|both-changed ([a-z-]+)) (.+)$/.exec(line.trim());
      if (!m) continue;
      const entry: FileOutcome = m[1] ? { path: m[3]!, outcome: m[1] as FileOutcome["outcome"] } : { path: m[3]!, outcome: "both-changed", reason: m[2]! };
      const i = files.findIndex((f) => f.path === entry.path);
      if (i >= 0) files[i] = entry;
      else files.push(entry);
    }
  }
  // A course operation's line in words is its commit's first line (a theme's counts, shown on the overview).
  const summary = row.kind === "courseop" ? mine[0]!.message.split("\n")[0]?.trim() : undefined;
  return { status: "done", result: { head: head ?? mine[0]!.sha, at: mine[0]!.sha, commits: mine.map((c) => c.sha).reverse(), files, recovered: true, ...(summary ? { summary } : {}) } };
}

export interface FileOutcome {
  path: string;
  outcome: FileDecision["outcome"];
  reason?: string;
  /** A move: where the file came from (kept with the row's result, which is never compacted: "came out of Private"). */
  movedFrom?: string;
}

/* -------------------------------------------------------------------------- *
 * Processing one row
 * -------------------------------------------------------------------------- */

export type RowResult =
  | {
      status: "done";
      result: {
        head: string; commits: string[]; files: FileOutcome[]; recovered?: boolean; base?: string;
        /** A course operation's line in words, as in its commit (e.g. a theme's counts). */
        summary?: string;
        /**
         * The commit holding this row's own result (its last commit, or the head it was decided on when it made
         * none). Set for rows applied in a batch, whose `head` is the batch's new head (write-batching-v3 rule 5):
         * versions and items are read here, never at a head later rows of the batch may have changed.
         */
        at?: string;
      };
    }
  | { status: "refused"; reason: string }
  | { status: "retry"; error: string; retryAfterSeconds: number; access?: boolean; held?: true }
  | { status: "failed"; error: string };

const RANK: Record<Role, number> = { owner: 3, deputy: 2, "co-author": 1, agent: 0, operator: 0, none: 0 };

/** The role an agent changeset acts under: the invoker's now, capped at `rightsCap` (agent-runtime §10.4, §12 L7). */
async function cappedInvoker(row: QueueRow, store: QueueStore): Promise<Role> {
  if (!row.invokerId) return "none";
  const invoker = await store.roleOf(row.packageId, row.invokerId);
  const cap = row.payload.rightsCap;
  return cap && RANK[invoker] > RANK[cap] ? cap : invoker;
}

/** Permission re-check at execution (queue-and-jobs §2.5; agent-runtime §15 M4). */
async function permitted(row: QueueRow, store: QueueStore): Promise<string | null> {
  if (row.kind === "outside" || row.kind === "system") return null;
  if (row.kind === "changeset") {
    if (!row.invokerId) return "no invoker";
    const invoker = await cappedInvoker(row, store);
    if (invoker === "none") return "the person who asked is no longer a member";
    // Records have no edit action: they need an editor who asked, as any changeset does (the check below for content).
    if (!["owner", "deputy", "co-author"].includes(invoker)) return "the person who asked can't edit this course";
    const blocked = await store.changesetBlocked(row);
    if (blocked) return blocked;
    for (const f of row.payload.files) {
      if (isRecordsPath(f.path)) continue; // the type package's records: only its tools write them, never combined
      if (!canWritePath("agent", f.path, { invoker })) return `not allowed to change ${f.path}`;
    }
    return null;
  }
  if (!row.actorId) return "no actor";
  const role = await store.roleOf(row.packageId, row.actorId);
  if (role === "none") return "no longer a member of this course";
  for (const f of row.payload.files) if (!canWritePath(role, f.path)) return `not allowed to change ${f.path}`;
  return null;
}

export interface ProcessOptions {
  /** Format validation for combined texts (e.g. the FC-18 header parses). */
  validate?: (path: string, text: string) => boolean;
  /** Aborted when the attempt's deadline passes: it must not commit afterwards. */
  signal?: AbortSignal;
  /** The claim this attempt runs under (to re-check right before the ref move). */
  claim?: { holder: string; fence: string };
  /** The row's deep landed check was already made in this attempt (a batch decided again): look at recent history only. */
  landedChecked?: boolean;
  /** The head this attempt builds on was already checked against the line, and the move sets it (a batch: once). */
  lineChecked?: boolean;
}

/** Why a row waits while a change made on GitHub is being checked (door-c-v3 §2): plain words, the save stays "saving". */
export const WAITING_FOR_DOOR_C = "waiting while changes made on GitHub are checked";

/** Door C moved on: a row of Door C's written over a head that is no longer the branch's head. */
export const DOOR_C_SUPERSEDED = "the course changed again on GitHub; the newer change is checked instead";

/**
 * The line (door-c-v3 §2, G5 r3): rows are built only on the course's accepted current version (line_head), read from
 * the database (no GitHub call). The branch's head anywhere else is a change made on GitHub Door C hasn't judged yet:
 * every row waits (system rows, Publish's, course operations too), except Door C's own row declaring the exact head it
 * writes over (`over`). No line yet: rows go ahead unless Alembic's newest commit is missing from the head's history
 * (then the first look judges it). Returns where the line was (the move sets it from there), a wait, or null (no line
 * kept, or checked by the batch already).
 */
type LineCheck = { from: string | null } | { wait: RowResult } | null;
async function checkLine(row: QueueRow, store: QueueStore, repo: WorkingRepo, head: string, opts: ProcessOptions): Promise<LineCheck> {
  if (opts.lineChecked || !store.line) return null;
  const line = await store.line(row.packageId);
  if (!line) return null;
  const held: LineCheck = { wait: { status: "retry", error: WAITING_FOR_DOOR_C, retryAfterSeconds: 30, held: true } };
  if (row.kind === "system" && row.payload.force === true && typeof row.payload.over === "string") {
    // Over that exact head, and the line still the one it was judged against (G5 r5): else Door C judges anew.
    const judged = !("line" in row.payload) || (row.payload.line ?? null) === line.head;
    return head === row.payload.over && judged ? { from: line.head } : { wait: { status: "refused", reason: DOOR_C_SUPERSEDED } };
  }
  if (line.head !== null) return line.head === head ? { from: line.head } : held;
  if (line.own && line.own !== head && repo.isAncestor && !(await repo.isAncestor(line.own, head))) return held;
  return { from: null };
}

/** After a ref move: the line is the row's newest commit (compare-and-set; a lost race is the other writer's to judge). */
async function moveLine(store: QueueStore, packageId: string, line: LineCheck, to: string | undefined): Promise<void> {
  if (!line || !("from" in line) || !to || !store.advanceLine) return;
  await writeLine(store, packageId, line.from, to);
}

/**
 * The line's compare-and-set after a landed move: never fails the landed row, but a failed write is tried once more
 * and then logged, never swallowed (G5 r4 M1); the line then lags Alembic's own commit, which Door C takes into it
 * (the next push's before, Alembic's own push, the sweep) and a recovered row takes too.
 */
async function writeLine(store: QueueStore, packageId: string, from: string | null, to: string): Promise<boolean> {
  for (let tries = 0; ; tries++) {
    try {
      return await store.advanceLine!(packageId, from, to);
    } catch (e) {
      if (tries >= 1) {
        console.warn(`course ${packageId}: the line couldn't be moved to ${to.slice(0, 12)} (${e instanceof Error ? e.message : String(e)}); Door C takes it in later`);
        return false;
      }
    }
  }
}

/**
 * A row found landed after a crash (recovered): when the line is in the history of its last commit (the crash fell
 * between the move and the line's write), the line moves to it by compare-and-set (G5 r4 M1). One question to GitHub,
 * only for a recovered row whose commit isn't the line.
 */
async function lineToRecovered(store: QueueStore, repo: WorkingRepo, row: QueueRow, r: RowResult): Promise<void> {
  if (r.status !== "done" || r.result.recovered !== true || !store.line || !store.advanceLine) return;
  const last = r.result.commits.at(-1);
  if (!last) return;
  try {
    const l = await store.line(row.packageId);
    if (!l?.head || l.head === last || !repo.isAncestor || !(await repo.isAncestor(l.head, last))) return;
    await writeLine(store, row.packageId, l.head, last);
  } catch (e) {
    console.warn(`course ${row.packageId}: the line couldn't be checked after a recovered change (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * Did the branch take `target` although the move answered with an error (a 502, the client's own time limit after
 * GitHub applied the update, a replay that met a push)? Read the head: `target` on it (the head or an ancestor) is
 * `landed`; not on it is `no` (also when the repo can't be asked about ancestors and the head differs). A read that
 * fails twice is `unknown` (round 5, E1): the caller then neither records nor classifies, it retries, and the next attempt
 * settles it by the row's planned commits.
 */
type Landed = { landed: string } | "no" | "unknown";
async function landedAnyway(repo: WorkingRepo, target: string): Promise<Landed> {
  for (let tries = 0; tries < 2; tries++) { // a passing failure of the read is asked once more before "unknown"
    try {
      const head = await repo.head();
      if (head === target) return { landed: head };
      return repo.isAncestor && (await repo.isAncestor(target, head)) ? { landed: head } : "no";
    } catch {
      /* asked again, then unknown */
    }
  }
  return "unknown";
}
const UNSURE: RowResult = { status: "retry", error: "GitHub's answer was unclear; checking again shortly", retryAfterSeconds: 60 };

/**
 * The last gate before a ref moves (G2 r2 HIGH): the attempt's built commits are recorded on the row only while its
 * claim is current, and the move is stopped otherwise. With a store that records under its own fenced check
 * (`recordPlannedIfCurrent`, save speed second batch) that one call is the gate, and nothing is asked of the database
 * before the commits are built (the abort is still looked at); otherwise the claim is checked before building and again
 * before recording, as before. The commits are kept on the row itself too: a later round or check of this attempt
 * recognises them (round 4, D1), and makes the scan run (queue-and-jobs-v3 §3.1).
 */
function claimGate(row: QueueRow, store: QueueStore, opts: ProcessOptions) {
  const claim = opts.claim;
  const fenced = !!(claim && store.recordPlannedIfCurrent);
  const stillMine = async () => {
    if (opts.signal?.aborted) return false;
    if (claim && store.claimCurrent) return store.claimCurrent(row.id, claim.holder, claim.fence, row.attempts);
    return true;
  };
  return {
    beforeBuild: async () => (fenced ? opts.signal?.aborted !== true : stillMine()),
    record: async (shas: string[]) => {
      if (fenced) {
        if (opts.signal?.aborted || !(await store.recordPlannedIfCurrent!(row.id, claim!.holder, claim!.fence, row.attempts, shas))) throw new AttemptSuperseded();
      } else {
        if (!(await stillMine())) throw new AttemptSuperseded();
        if (claim && store.recordPlanned) await store.recordPlanned(row.id, claim.holder, claim.fence, row.attempts, shas);
      }
      row.plannedShas = [...(row.plannedShas ?? []), ...shas];
    },
  };
}

/** A row reclaimed this many times without landing is failed. */
export const MAX_ABANDONS = 8;

export async function processRow(row: QueueRow, store: QueueStore, repo: WorkingRepo, opts: ProcessOptions = {}): Promise<RowResult> {
  // A payload compacted after its row finished (0104) is never replayed; its CHECK keeps such a row finished anyway.
  if (isCompactedStub(row.payload)) return { status: "refused", reason: COMPACTED_REFUSAL };
  if (row.kind === "courseop") return processCourseOp(row, store, repo, opts);
  try {
    // 0. Every path must be a clean contract path (no dot segments etc.) and appear once (G2 r1 #8, r2 LOW).
    const paths = row.payload.files.map((f) => f.path);
    for (const p of paths) {
      try {
        normalizePath(p);
      } catch {
        return { status: "refused", reason: `invalid path ${JSON.stringify(p)}` };
      }
    }
    if (new Set(paths).size !== paths.length) return { status: "refused", reason: "the same file appears twice in one change" };

    // 1. Already landed? (crash after the ref move, or a stale holder.)
    const landed = await alreadyLanded(row, repo, opts.landedChecked !== true);
    if (landed) {
      await lineToRecovered(store, repo, row, landed);
      return landed;
    }
    if ((row.abandons ?? 0) >= MAX_ABANDONS) return { status: "failed", error: "abandoned repeatedly while being processed" };

    // 2. Still allowed? Asked while the head and the texts are read (save speed, second batch); its answer still comes
    // before anything else the row could end on (a waiting line, an unreadable head, a decision), as before.
    const denied = quiet(permitted(row, store));
    let allowed = false;
    const refusedFirst = async (): Promise<RowResult | null> => {
      if (allowed) return null;
      const why = await denied;
      if (why) return { status: "refused", reason: why };
      allowed = true;
      return null;
    };

    for (let round = 0; round < MAX_REDECIDE; round++) {
      let head: string;
      let line: LineCheck;
      try {
        head = await repo.head();
        line = await checkLine(row, store, repo, head, opts);
      } catch (e) {
        const refused = await refusedFirst();
        if (refused) return refused;
        throw e;
      }
      if (line && "wait" in line) return (await refusedFirst()) ?? line.wait;
      // `incoming`: the text decided on (the page's header kept, `keepPageHeader`); `repaired` when it isn't the text sent.
      const decisions: Array<{ file: RowFile; d: FileDecision; incoming?: string | null; repaired?: boolean }> = [];
      // The course's own type decides how its text files combine (read once, only when a text file is decided).
      const settings = settingsReader(repo, head);
      // The text decisions' reads, asked together (current and base texts, the settings), alongside the tree's.
      const pre = prefetchTexts(row, store, repo, head, settings);
      const refused = await refusedFirst();
      if (refused) return refused;
      // Non-text files, moves and deletes (contract v3 §11): decided on the tree, before the text files.
      const special = await decideFilesOnTree(row, store, repo, head, settings);
      if ("refused" in special) return { status: "refused", reason: special.refused };
      for (const file of row.payload.files) {
        // Figures, moves, and a picture's (or a private file's) removal: decided above.
        if (!textDecided(row, file)) continue;
        const currentText = await (pre.current.get(file.path) ?? repo.readFile(head, file.path));
        // A Door C undo restores exactly the last accepted state; no version rule (system rows only).
        if (row.kind === "system" && row.payload.force === true) {
          decisions.push({ file, d: { outcome: "landed", write: file.text, noop: currentText === file.text } });
          continue;
        }
        // The manifest changes only by compare-and-swap (write-path §4 rule 8, W-10): a system row
        // lands its new manifest only on exactly the version it was made from, and only a valid one.
        if (row.kind === "system" && file.path === "alembic.json") {
          if (file.baseVersion === null || currentText === null || (await sha256Hex(currentText)) !== file.baseVersion) {
            return { status: "refused", reason: "alembic.json: the course settings changed meanwhile; try again" };
          }
          let valid = false;
          try { valid = file.text !== null && WorkingManifestV3Schema.safeParse(JSON.parse(file.text)).success; } catch { /* not JSON */ }
          if (!valid) return { status: "refused", reason: "alembic.json: not a valid course manifest" };
          decisions.push({ file, d: { outcome: "landed", write: file.text, noop: currentText === file.text } });
          continue;
        }
        // A page keeps its header and its own uid whatever text comes for it (2026-12-11: select-all and type in the
        // editor saved six pages without theirs): a person's save, a restore, the assistant's change. Not Door C's
        // rows (they record what GitHub already holds) nor Alembic's own (course operations edit headers on purpose).
        const incoming = row.kind === "system" || row.kind === "outside" ? file.text : keepPageHeader(file.path, currentText, file.text);
        const repaired = incoming !== file.text;
        // A restore (history-v3 §3) is never combined: it lands on the version it was made from, else both are
        // kept with the current version on top (G0r1 B6).
        if (row.kind === "restore") {
          const current = currentText === null ? null : await sha256Hex(currentText);
          if (current === file.baseVersion || currentText === incoming) {
            decisions.push({ file, d: { outcome: "landed", write: incoming, noop: currentText === incoming }, incoming, repaired });
          } else {
            decisions.push({ file, d: { outcome: "both-changed", top: currentText, kept: incoming, reason: "restore-vs-edit" }, incoming, repaired });
          }
          continue;
        }
        // A log among the records (a `.jsonl` file) only grows at its end in an assistant's change: its type package
        // anchors its history on Alembic's copy (a hash-chained log), so a rewrite is never taken (agent-runtime §21).
        if (row.kind === "changeset" && isRecordsPath(file.path) && /\.jsonl$/i.test(file.path) && currentText !== null && file.text !== null && !file.text.startsWith(currentText)) {
          return { status: "refused", reason: `${file.path}: a log only grows; add lines at its end (an earlier line was changed or removed)` };
        }
        const baseText = file.baseVersion === null ? null : await (pre.base.get(file.path) ?? store.baseText(row.packageId, file.path, file.baseVersion));
        const typeKey = (await settings()).typeKey;
        const def = SITE_TYPES.get(typeKey)?.definition;
        if (!def) return { status: "refused", reason: new UnknownCourseType(typeKey).plain };
        const d = await decideFile({
          path: file.path,
          kind: kindForPath(file.path, def),
          baseVersion: file.baseVersion,
          baseText,
          currentText,
          incomingText: incoming,
          // Only on a first attempt that didn't wait through an outage: the editor may be long gone (spec §5, §7).
          fromOpenEditor: row.kind === "sync" && row.payload.fromOpenEditor === true && row.attempts <= 1 && row.afterOutage !== true,
          openItemWithOther: row.payload.openItemsWithOther?.includes(file.path) ?? false,
          allowRecords: row.kind === "changeset" || row.kind === "system",
          ...(opts.validate ? { validate: (t: string) => opts.validate!(file.path, t) } : {}),
        });
        if (d.outcome === "refused") return { status: "refused", reason: `${file.path}: ${d.reason === "records-stale" ? "the record changed since it was read; read it again and send the change again" : d.reason}` };
        decisions.push({ file, d, incoming, repaired });
      }

      // Records and content in one changeset: content lands by the version rule (a both-changed file raises the
      // usual item); a stale record has already refused the whole changeset above (agent-runtime §15: no bounce).

      // 3. Build the chain: kept versions first (only those not already in history), then the top.
      const kept: ChainEntry[] = [...special.kept];
      const top: ChainEntry[] = [...special.top];
      for (const { file, d, incoming = file.text } of decisions) {
        if (d.outcome === "landed") {
          if (!d.noop) top.push({ path: file.path, content: d.write });
        } else if (d.outcome === "combined") {
          top.push({ path: file.path, content: d.write });
        } else if (d.outcome === "both-changed") {
          const currentOnTop = d.top !== incoming;
          if (currentOnTop) {
            // The incoming version is kept: commit it, then restore the current version on top.
            kept.push({ path: file.path, content: d.kept });
            top.push({ path: file.path, content: d.top });
          } else {
            // The incoming version goes on top; the current one is already the head's version.
            top.push({ path: file.path, content: d.top });
          }
        }
      }
      // A status follows its file in the same commit (SITE-TYPE-CONTRACT §7): moves carry it, deletes drop it,
      // a restored file gets back the status it had.
      const statusWrite = await followStatus(row, repo, head, top, store, settings);
      if (statusWrite) top.push(statusWrite);
      const files: FileOutcome[] = [...special.outcomes, ...decisions.map(({ file, d, repaired }) => ({
        path: file.path,
        // Written, but not as sent (its header kept): never "landed", which says the course holds exactly the text sent
        // (the editor edits on from that version; the worker records it without reading it back). The editor then
        // brings in the course's text, the header back on screen, as after a change combined with a co-author's.
        outcome: repaired && d.outcome === "landed" ? "combined" as const : d.outcome,
        ...(d.outcome === "both-changed" ? { reason: d.reason } : {}),
      }))];
      if (kept.length === 0 && top.length === 0) {
        const competing = round > 0 ? await alreadyLanded(row, repo, false) : null; // a competing attempt landed it (G2 r3)
        // Door C's row with nothing to write: the head it was over already is what it wanted, so it is the line.
        if (!competing && row.payload.over) await moveLine(store, row.packageId, line, head);
        return competing ?? { status: "done", result: { head, commits: [], files } };
      }

      // One line, no control characters: user text can't forge trailer lines (G2 r3 LOW).
      // History shows this line to teachers: plain words, never the queue's own terms.
      const names = row.payload.files.map((f) => f.path.split("/").pop()).slice(0, 3).join(", ") + (row.payload.files.length > 3 ? ` and ${row.payload.files.length - 3} more` : "");
      const plain = row.kind === "sync" ? `Saved ${names}` : row.kind === "restore" ? `Restored ${names}` : row.kind === "changeset" ? `Changes by the assistant: ${names}` : row.kind === "outside" ? `Changes made on GitHub: ${names}` : `Updated ${names}`;
      // Per file (audit round 3 LOW): every file kept as the other version → the kept line; some → the summary names them.
      const keptPaths = decisions.filter(({ file, d, incoming = file.text }) => d.outcome === "both-changed" && d.top !== incoming).map(({ file }) => file.path);
      const allKept = keptPaths.length > 0 && keptPaths.length === decisions.length;
      const headline = (allKept && row.payload.keptSummary) || row.payload.summary || plain;
      // Some files kept aside: the summary stays the change's own (it shows on every page of the change); which pages
      // had this change's version kept beside them is a line per page, which only that page's History says
      // (blind round 4 T3).
      const summary = headline.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 200);
      const keptLines = allKept && row.payload.keptSummary ? "" : keptPaths.map((p) => `\nAlembic-Kept-Aside: ${p.replace(/[\u0000-\u001f\u007f]+/g, "")}`).join("");
      const fileLines = files
        .filter((f) => f.outcome !== "refused")
        .map((f) => `Alembic-File: ${f.outcome}${f.reason ? ` ${f.reason}` : ""} ${f.path}`)
        .join("\n");
      const steps = [
        ...(kept.length ? [{ message: `Kept version (both changed)\n\n${trailers(row, { "Alembic-Kept": "true" })}`, files: kept }] : []),
        ...(top.length ? [{ message: `${summary}\n\n${trailers(row)}\n${fileLines}${keptLines}`, files: top }] : []),
      ];
      // Scan again right before moving the ref: another holder may have landed this row (G2 finding 1).
      const meanwhile = await alreadyLanded(row, repo, false);
      if (meanwhile) return meanwhile;
      const gate = claimGate(row, store, opts);
      if (!(await gate.beforeBuild())) return { status: "retry", error: "attempt superseded", retryAfterSeconds: 0 };
      let built: string[] | null = null;
      try {
        const out = await repo.commitChain({
          expectedHead: head,
          steps,
          // Last gate before the ref moves: record the built commits, and stop if this attempt is no longer the live one (G2 r2 HIGH).
          ...(opts.signal ? { signal: opts.signal } : {}),
          beforeMove: async (shas) => {
            await gate.record(shas);
            built = shas;
          },
        });
        await moveLine(store, row.packageId, line, out.commitShas.at(-1));
        return { status: "done", result: { head: out.head, commits: out.commitShas, files, base: head } }; // base: the head it replaced
      } catch (e) {
        if (e instanceof AttemptSuperseded) return { status: "retry", error: "attempt superseded", retryAfterSeconds: 0 };
        // The move answered with an error, but it may have landed (write-batching rounds 3 and 4, C2b, D1b: also a
        // moved head, when a replayed update met a push after the first had landed): then it is done.
        const shas = built as string[] | null; // set in beforeMove (a closure: not narrowed)
        const now: Landed = shas && shas.length ? await landedAnyway(repo, shas[shas.length - 1]!) : "no";
        if (shas && typeof now === "object") {
          await moveLine(store, row.packageId, line, shas.at(-1));
          return { status: "done", result: { head: now.landed, at: shas[shas.length - 1]!, commits: shas, files, base: head, summary } };
        }
        if (now === "unknown") return UNSURE;
        if (isHeadMoved(e)) continue; // decide again on the new head (re-scanning first)
        throw e;
      }
    }
    return { status: "retry", error: "the course kept changing; trying again shortly", retryAfterSeconds: 30 };
  } catch (caught) {
    // A blob that is no longer on GitHub (contract v3 §11.2) is refused: the person still has the file.
    return outcomeOfError(caught, row);
  }
}

/**
 * Decide the entries the text version rule can't (contract v3 §11.2–§11.6),
 * on the tree at `head`:
 * - a blob reference lands only if the ledger has it with the path's kind;
 *   if the file changed since `baseBlob`, both are kept (the incoming one as a
 *   kept version, the current one on top), never combined;
 * - a move takes the source's blob and mode from the tree and deletes the
 *   source in the same commit; it is refused if the source changed;
 * - a delete or move of a listed chapter's part file is refused (only
 *   removeChapter takes a chapter's parts), as is deleting in private/
 *   without delete.private;
 * - text written to an SVG path must pass the SVG check, and text can't be
 *   written to a picture's path.
 */
async function decideFilesOnTree(row: QueueRow, store: QueueStore, repo: WorkingRepo, head: string, settingsOf: SettingsReader = settingsReader(repo, head)): Promise<
  { refused: string } | { kept: ChainEntry[]; top: ChainEntry[]; outcomes: FileOutcome[] }
> {
  const out = { kept: [] as ChainEntry[], top: [] as ChainEntry[], outcomes: [] as FileOutcome[] };
  const restoring = row.kind === "system" && row.payload.force === true; // Door C's undo: what it puts back was accepted before
  for (const f of row.payload.files) {
    if (restoring) break;
    const kind = fileKind(f.path);
    if (!f.blob && f.text !== null) {
      if (kind === null) return { refused: `${f.path}: not a kind of file this course can hold` };
      if (kind !== "text") return { refused: `${f.path}: a picture can't be saved as text` };
      if (isSvgPath(f.path)) {
        const problems = svgProblems(f.text);
        if (problems.length) return { refused: `${f.path}: ${problems[0]}` };
      }
    }
  }
  // The delete rules are for people's changes; Door C's undo and outside rows restore or record what is already so.
  const byPeople = row.kind !== "system" && row.kind !== "outside";
  const touchesTree = row.payload.files.some((f) => f.blob || f.movedFrom || (byPeople && f.text === null));
  if (!touchesTree) return out;
  if (!repo.treeAt) return { refused: "this repository can't list its files" };
  // The tree and the course's own type (extension-seams-v3 §6: its parts and licence files; one this Alembic lacks is
  // refused), read together.
  const [tree, settings] = await Promise.all([repo.treeAt(head), settingsOf()]);
  if (!SITE_TYPES.has(settings.typeKey)) return { refused: new UnknownCourseType(settings.typeKey).plain };
  const profile = profileFor({ type: settings.typeKey });
  const licenceFiles = licenceFileNames(settings.typeKey);
  // A listed chapter's parts are removed only with the chapter (§11.6).
  const listed = new Set(settings.manifest?.units.map((c) => c.slug) ?? []);
  const isListedPart = async (path: string) => {
    const part = unitPartForPath(path, profile);
    return !!part && listed.has(part.slug);
  };
  const role = row.actorId ? await store.roleOf(row.packageId, row.actorId) : null;
  // An agent changeset has no actor: its rights are the agent's, capped by the invoker's (G7 r3 H1).
  const invoker = row.kind === "changeset" && row.invokerId ? await cappedInvoker(row, store) : null;
  const mayWrite = (p: string) => (row.kind === "changeset" ? !!invoker && canWritePath("agent", p, { invoker }) : !!role && canWritePath(role, p));
  const mayDelete = async (path: string): Promise<string | null> => {
    // Never through file entries, whoever asks (G7 r3 H1): the settings, the licence files, server-only and
    // harness files have their own ways (course operations, setLicense, the server, the harness).
    if (path === "alembic.json" || licenceFiles.has(path) || isServerOnlyPath(path) || isRecordsPath(path)) return `${path}: this file can't be deleted or moved`;
    if (await isListedPart(path)) return `${path}: a chapter's parts are removed with the chapter`;
    if (path.startsWith("private/") && !(role && can(role, "delete.private"))) return `${path}: only the owner or deputy deletes private files`;
    return null;
  };
  for (const f of row.payload.files) {
    if (f.blob && row.kind === "system" && row.payload.force === true) {
      // Door C's undo puts back exactly the blob the course had (it is in the repo's history, not the upload ledger).
      const current = tree.get(f.path);
      if (current?.sha !== f.blob.sha) out.top.push({ path: f.path, blobSha: f.blob.sha, mode: current?.mode === "100755" ? "100755" : "100644" });
      out.outcomes.push({ path: f.path, outcome: "landed" });
    } else if (f.blob) {
      // A private file (private/files/, owner 2026-12-03) is any file, kept by its blob whatever its kind, text too;
      // its upload ledger row says "file". Everywhere else a blob is a picture of the kind its name says.
      // A term item's uploaded file (course-map-v3 §5, `current/<term>/files/<id>/`) is kept the same way: any kind the
      // add-on hands to students, its ledger row "file".
      const privateFile = isPrivateFilesPath(f.path) || isTermFilePath(f.path);
      const kind = privateFile ? "file" : fileKind(f.path);
      if (!kind || kind === "text") return { refused: `${f.path}: not a kind of file this course can hold` };
      if (row.kind === "restore") {
        // The second source of blobs (history-v3 §3): this path's own blob at the commit restored from, and its
        // bytes pass the same checks as an upload (G0r1 B1).
        if (!f.restoreOf || !repo.readBlob) return { refused: `${f.path}: nothing to restore from` };
        let from = f.path;
        if (f.restoreFrom !== undefined && f.restoreFrom !== f.path) {
          try { from = normalizePath(f.restoreFrom); } catch { return { refused: `invalid path ${JSON.stringify(f.restoreFrom)}` }; }
          const dir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
          const end = (p: string) => /(\.[^./]+)$/.exec(p.slice(p.lastIndexOf("/") + 1))?.[1]?.toLowerCase() ?? "";
          if (dir(from) !== dir(f.path) || end(from) !== end(f.path)) return { refused: `${f.path}: a file comes back only in its own folder, as its own kind` };
        }
        const then = await repo.treeAt(f.restoreOf).catch(() => null);
        if (then?.get(from)?.sha !== f.blob.sha) return { refused: `${f.path}: that version isn't in this course's history` };
        const problems = mediaProblems(kind, await repo.readBlob(f.blob.sha));
        if (problems.length) return { refused: `${f.path}: ${problems[0]}` };
      } else if (!store.blobKnown || !(await store.blobKnown(row.packageId, f.blob.sha, kind))) return { refused: `${f.path}: that file wasn't uploaded to this course` };
      const current = tree.get(f.path);
      const base = f.baseBlob ?? null;
      const mode = (current?.mode === "100755" ? "100755" : "100644") as "100644" | "100755";
      if ((current?.sha ?? null) === base || current?.sha === f.blob.sha) {
        if (current?.sha !== f.blob.sha) out.top.push({ path: f.path, blobSha: f.blob.sha, mode });
        out.outcomes.push({ path: f.path, outcome: "landed" });
      } else {
        // Both changed (§11.5): the incoming file as a kept version, the current one stays on top.
        out.kept.push({ path: f.path, blobSha: f.blob.sha, mode });
        out.top.push(current ? { path: f.path, blobSha: current.sha, mode } : { path: f.path, content: null });
        out.outcomes.push({ path: f.path, outcome: "both-changed", reason: "both-changed-file" });
      }
    } else if (f.movedFrom) {
      let from: string;
      try { from = normalizePath(f.movedFrom); } catch { return { refused: `invalid path ${JSON.stringify(f.movedFrom)}` }; }
      if (row.payload.files.some((g) => g.path === from)) return { refused: `${from}: moved and changed in one change` };
      const src = tree.get(from);
      if (!src) return { refused: `${from}: the file to move is no longer there` };
      if ((f.baseBlob ?? null) !== src.sha) return { refused: `${from}: it changed meanwhile; try again` };
      // Same extension, not just the same kind: a text file moved to an SVG name would skip the SVG check (audit r3 LOW-2).
      const ext = (p: string) => (p.split("/").pop() ?? "").toLowerCase().replace(/^[^.]*/, "");
      const kindFrom = fileKind(from);
      const kindTo = fileKind(f.path);
      if (ext(from) !== ext(f.path)) return { refused: `${f.path}: a move can't change the kind of file` };
      if (kindFrom !== kindTo) {
        // Between two kinds kept as they are (a private or term file and a picture; file-drive-v3 D2), never text: the
        // bytes must pass the new kind's check, as an upload's do. Anything else keeps its kind.
        if (!kindFrom || !kindTo || kindFrom === "text" || kindTo === "text" || !repo.readBlob) return { refused: `${f.path}: a move can't change the kind of file` };
        const problems = mediaProblems(kindTo, await repo.readBlob(src.sha));
        if (problems.length) return { refused: `${f.path}: ${problems[0]}` };
      }
      if (tree.has(f.path)) return { refused: `${f.path}: a file is already there` };
      if (!mayWrite(from)) return { refused: `not allowed to change ${from}` };
      const why = await mayDelete(from);
      if (why) return { refused: why };
      // The course type's own documents (its course-wide pages, its chapter parts) never move into Private (V6).
      if (f.path.startsWith("private/") && !from.startsWith("private/") && pageKindOf(SITE_TYPES.get(settings.typeKey)!.definition, from)) {
        return { refused: `${from}: the course type's own pages can't be moved into Private` };
      }
      // A text file's move may carry its new text (its links for the new place); only a text file, never a picture.
      if (f.text !== null && fileKind(from) !== "text") return { refused: `${f.path}: only a text file's move can carry text` };
      const mode = (src.mode === "100755" ? "100755" : "100644") as "100644" | "100755";
      out.top.push({ path: from, content: null }, f.text !== null ? { path: f.path, content: f.text } : { path: f.path, blobSha: src.sha, mode });
      out.outcomes.push({ path: f.path, outcome: "landed", movedFrom: from });
    } else if (f.text === null && byPeople) {
      const why = await mayDelete(f.path);
      if (why) return { refused: why };
      // A picture (or any file not kept as text, and every private file) goes by its blob, never through the text
      // rule: it is removed only when it is still the version the person saw (`baseBlob`); otherwise nothing changes
      // and they're told.
      const kind = fileKind(f.path);
      if ((kind && kind !== "text") || ((isPrivateFilesPath(f.path) || isTermFilePath(f.path)) && f.baseBlob)) {
        const current = tree.get(f.path);
        if (!current) { out.outcomes.push({ path: f.path, outcome: "landed" }); continue; }
        if ((f.baseBlob ?? null) !== current.sha) return { refused: `${f.path}: it changed meanwhile; look again before removing it` };
        out.top.push({ path: f.path, content: null });
        out.outcomes.push({ path: f.path, outcome: "landed" });
      }
    }
  }
  return out;
}

/** The new alembic.json when files in this commit move, go or come back with a status, or move in or out of the course pages' list; null when neither changes. */
/**
 * The public copy's paths under `current/` for This semester's one-time rule (closed-loop round 2, L5): `undefined`
 * when the store can't say (no such read), `null` when the read failed (closed-loop round 3: fail closed; the rule's
 * flag is never written on a guess, the next operation tries again).
 */
async function termPublishedOf(store: QueueStore, packageId: string): Promise<string[] | null | undefined> {
  if (!store.publishedPaths) return undefined;
  try { return (await store.publishedPaths(packageId)).filter((p) => p.startsWith("current/")); } catch { return null; }
}

async function followStatus(row: QueueRow, repo: WorkingRepo, head: string, top: readonly ChainEntry[], store: QueueStore, settings?: SettingsReader): Promise<ChainEntry | null> {
  if (top.some((e) => e.path === "alembic.json")) return null; // a settings write of its own decides the statuses
  const moves = row.payload.files.filter((f) => f.movedFrom).map((f) => ({ from: normalizePath(f.movedFrom!), to: f.path }));
  const moved = new Set(moves.map((m) => m.from));
  const deletes = top.filter((e) => "content" in e && e.content === null && !moved.has(e.path)).map((e) => e.path);
  const restoring = row.kind === "restore" ? row.payload.files.filter((f) => f.restoreOf) : [];
  // Edited pages (the course option "an edit returns a completed page to draft": owner's ruling 2026-10-30, default off).
  // A move's other files are links following it (page-move), not edits: they keep their status.
  const edited = (row.kind === "sync" || row.kind === "changeset" || row.kind === "restore") && !moves.length
    ? top.filter((e) => "content" in e && e.content !== null && !moves.some((m) => m.to === e.path)).map((e) => e.path) : [];
  if (!moves.length && !deletes.length && !restoring.length && !edited.length) return null;
  // The decision's own read of the settings when it made one (the same commit), else a read of its own.
  const text = settings ? await settings.text() : await repo.readFile(head, "alembic.json");
  if (text === null) return null;
  let manifest: Record<string, unknown>;
  try { manifest = JSON.parse(text) as Record<string, unknown>; } catch { return null; }
  const draftOn = (manifest.options as { editReturnsToDraft?: boolean } | undefined)?.editReturnsToDraft === true;
  let stored = manifest.status as StatusMap | undefined;
  // A term page read as completed by the one-time rule (round 2, L5) is completed for "an edit returns to draft" too
  // (closed-loop round 3): the rule is written first (its pages completed, its flag set), then the edited page goes
  // back to draft and stays one. Only on a public copy read for sure: a failed read writes nothing of the rule.
  let ruleWritten = false;
  if (draftOn && repo.listPaths && !termPagesStatusWritten(manifest) && edited.some((p) => p.startsWith("current/") && stored?.[p] === undefined)) {
    const published = await termPublishedOf(store, row.packageId);
    if (published?.length) {
      const legacy = legacyOnPages(manifest, await repo.listPaths(head), new Set(published));
      if (legacy.length) { stored = setStatuses(stored, legacy, "completed"); ruleWritten = true; }
    }
  }
  const draftAgain = draftOn ? edited.filter((p) => stored?.[p] === "completed") : [];
  const restored: Array<{ path: string; status: "completed" | "withdrawn" | undefined }> = [];
  for (const f of restoring) {
    if ((await repo.readFile(head, f.path)) !== null) continue; // an existing file keeps its status; only a file that comes back gets its old one
    let then: StatusMap | undefined;
    try { then = (JSON.parse((await repo.readFile(f.restoreOf!, "alembic.json")) ?? "{}") as { status?: StatusMap }).status; } catch { then = undefined; }
    restored.push({ path: f.path, status: then?.[f.path] });
  }
  const next = followFiles(stored, { moves, deletes: [...deletes, ...draftAgain], restored }) ?? (ruleWritten ? { ...stored } : null);
  // A course page's place in the list follows it too (owner 2026-12-06): moved out of Private into pages/, it joins
  // the list's end, so it is listed (by its own title) at once; moved into Private or deleted, it leaves the list.
  const pages = followCoursePages(manifest.pages, { moves, deletes });
  // A term item's page moved into Private switches its item off in the same commit (closed-loop round 1, P-M2): its files
  // leave the public copy at the next Publish; a page moved out of Private onto an item's page lands off too.
  const terms = followTermItems(manifest.terms as TermEntry[] | undefined, moves);
  if (!next && !pages && !terms) return null;
  const out: Record<string, unknown> = { ...manifest };
  if (next) {
    out.status = next;
    if (Object.keys(next).length === 0) delete out.status;
  }
  if (pages) {
    out.pages = pages;
    if (!pages.length) delete out.pages;
  }
  if (terms) out.terms = terms;
  if (ruleWritten) out.options = { ...((manifest.options as Record<string, unknown> | undefined) ?? {}), termPagesStatus: true };
  if (!WorkingManifestV3Schema.safeParse(out).success) return null;
  return { path: "alembic.json", content: `${JSON.stringify(out, null, 2)}\n` };
}

/** A chapter's manifest entry and part files at an earlier commit (restoreChapter reads the removal's parent). */
async function chapterAt(repo: WorkingRepo, commit: string, slug: string): Promise<ChapterSnapshot | undefined> {
  let text: string | null;
  try {
    text = await repo.readFile(commit, "alembic.json");
  } catch (e) {
    // The head was just readable, so a missing commit means there is nothing to restore, not lost access.
    const status = (e as { status?: unknown })?.status;
    if (status === 404 || status === 422) return undefined;
    throw e;
  }
  let chapter: ChapterSnapshot["chapter"] | undefined;
  let profile: ContentProfile;
  let was: StatusMap | undefined;
  let place: ChapterSnapshot["place"];
  try {
    const m = WorkingManifestV3Schema.parse(JSON.parse(text ?? "null"));
    chapter = m.units.find((c) => c.slug === slug);
    const index = m.units.findIndex((c) => c.slug === slug);
    // Where it was: the chapter before it (by name) and its index, so it can come back to its old place.
    if (index >= 0) place = { after: index > 0 ? m.units[index - 1]!.slug : null, index };
    profile = profileFor(m); // the course's own type's parts (an unknown type: nothing to restore)
    was = m.status;
  } catch {
    return undefined;
  }
  if (!chapter) return undefined;
  const files: ChapterSnapshot["files"] = [];
  const status: NonNullable<ChapterSnapshot["status"]> = {};
  for (const p of profile.unitParts) {
    const content = await repo.readFile(commit, p.path(slug));
    if (content === null) continue;
    files.push({ path: p.path(slug), content });
    const s = was?.[p.path(slug)];
    if (s) status[p.path(slug)] = s;
  }
  return { chapter, files, ...(Object.keys(status).length ? { status } : {}), ...(place ? { place } : {}) };
}

/**
 * A course operation (contract v3 §13.3): re-check the actor's right, then
 * apply the operation to the manifest and file list at the head, commit it,
 * and on a moved head decide again. Operations queued at the same moment
 * therefore land one after another; one that no longer applies is refused
 * with a reason, nothing written.
 */
async function processCourseOp(row: QueueRow, store: QueueStore, repo: WorkingRepo, opts: ProcessOptions): Promise<RowResult> {
  try {
    const op = parseCourseOp(row.payload.op);
    if (!op) return { status: "refused", reason: "not a course operation" };
    const landed = await alreadyLanded(row, repo);
    if (landed) {
      await lineToRecovered(store, repo, row, landed);
      return landed;
    }
    if ((row.abandons ?? 0) >= MAX_ABANDONS) return { status: "failed", error: "abandoned repeatedly while being processed" };
    if (!row.actorId) return { status: "refused", reason: "no actor" };
    const role = await store.roleOf(row.packageId, row.actorId);
    if (op.op === "setStatus") {
      // Draft ⇄ completed: anyone who may edit the page. Taking off the website and bringing back: the owner or deputy (SITE-TYPE-CONTRACT §6).
      const lead = can(role, "edit.course-files");
      if ((op.status === "withdrawn" || op.status === "public") && !lead) return { status: "refused", reason: "only the owner or deputy takes files off the website or brings them back" };
      const denied = op.paths.find((p) => !canWritePath(role, p));
      if (denied) return { status: "refused", reason: `not allowed to change ${denied.split("/").pop()}` };
    } else if (op.op === "setLicense" ? !can(role, "license.change") : !can(role, "edit.course-files")) {
      return { status: "refused", reason: op.op === "setLicense" ? "only the owner changes the licence" : op.op === "applyTheme" ? "only the owner or deputy changes the course's themes" : op.op === "setFrontPage" ? "only the owner or deputy changes the website's front page" : op.op.endsWith("CoursePage") ? "only the owner or deputy changes the course's own pages" : TERM_OPS.has(op.op) ? "only the owner or deputy changes This semester" : "only the owner or deputy changes the course's chapters and details" };
    }
    if (op.op === "setLicense" && store.upstreamLicences) {
      for (const original of (await store.upstreamLicences(row.packageId)) ?? []) {
        const check = relicenceCheck(original, op.license);
        if (!check.ok) return { status: "refused", reason: check.reason };
      }
    }
    if (!repo.listPaths) return { status: "failed", error: "this repository can't list files" };
    for (let round = 0; round < MAX_REDECIDE; round++) {
      const head = await repo.head();
      const line = await checkLine(row, store, repo, head, opts);
      if (line && "wait" in line) return line.wait;
      const [manifestText, paths] = await Promise.all([repo.readFile(head, "alembic.json"), repo.listPaths(head)]);
      // What some operations need from the repo: the removed chapter as it was, the current citation file.
      const ctx: Parameters<typeof applyCourseOp>[4] = {};
      if (op.op === "restoreChapter") {
        // Only from this course's own history (agent-runtime §12 M7, history-v3 H.8).
        if (repo.isAncestor && !(await repo.isAncestor(op.fromCommit, head))) return { status: "refused", reason: "that version isn't in this course's history" };
        ctx.snapshot = await chapterAt(repo, op.fromCommit, op.slug);
      }
      if (op.op === "setLicense") {
        let typeKey: string;
        try { typeKey = siteTypeKeyOf(JSON.parse(manifestText ?? "null") as { type?: unknown } | null); } catch { typeKey = ""; }
        // The course's own type's citation file (an unknown type: applyCourseOp refuses the operation).
        const cff = SITE_TYPES.has(typeKey) ? citationFileName(typeKey) : null;
        ctx.citation = cff ? await repo.readFile(head, cff) : null;
      }
      // A new term from the last term's pages: their text files (figures stay where they are, still linked).
      // Only the pages a copy takes (each item's page, `<id>.md`; closed-loop round 1, O-M2), read through mapLimit; never
      // the uploaded files, never a cut before the filter.
      if (op.op === "addTerm" && op.copyFrom) {
        let m: Parameters<typeof termsWithItems>[0] = {};
        try { m = JSON.parse(manifestText ?? "{}") as typeof m; } catch { m = {}; }
        const has = new Set(paths);
        const term = termsWithItems(m, paths).find((t) => t.slug === op.copyFrom);
        const pages = (term?.items ?? []).map((i) => termItemPath(term!.slug, i.id)).filter((p) => has.has(p));
        ctx.termFiles = (await mapLimit(pages, READ_CONCURRENCY, async (p) => ({ path: p, content: (await repo.readFile(head, p)) ?? "" })))
          .filter((f) => f.content !== "");
      }
      // A theme for one kind of page: every page of that kind as it is at this head (bounded; past ~50 reads the
      // worker reads the commit whole, adaptive-reads). applyCourseOp changes only their headers.
      if (op.op === "applyTheme") {
        let def: SiteType | undefined;
        try { def = siteTypeOf(JSON.parse(manifestText ?? "null") as { type?: unknown } | null).definition; } catch { def = undefined; }
        const pages = def ? themePagesOf(def, op.doc, paths) : [];
        if (pages.length > MAX_THEME_PAGES) return { status: "refused", reason: `that's more than ${MAX_THEME_PAGES} pages at once` };
        ctx.pages = (await mapLimit(pages, READ_CONCURRENCY, async (p) => ({ path: p, content: await repo.readFile(head, p) })))
          .filter((f): f is { path: string; content: string } => f.content !== null);
      }
      // This semester (course-map-v3 §5): what is public now (an older term's items start on when published: §7), the
      // folder of a term moved to Private by blob, and an item's page for its rename.
      // A term page's status (closed-loop round 2, L5): the public copy's paths too, for the one-time rule.
      // A failed read (closed-loop round 3) never lets the operation decide without it: it tries again shortly.
      if ((op.op === "setStatus" && op.paths.some((p) => p.startsWith("current/"))) || TERM_OPS.has(op.op)) {
        const published = await termPublishedOf(store, row.packageId);
        if (published === null) return { status: "retry", error: "the website's files couldn't be read; trying again shortly", retryAfterSeconds: 30 };
        if (published !== undefined) ctx.termPublished = published;
      }
      if (TERM_OPS.has(op.op)) {
        // A whole term into Private or back out (owner 2026-12-07): every file in its folders by blob, and its pages'
        // texts (their links are written for their new places). Bounded: a term this big is refused, never half-moved.
        let folders: string[] = [];
        if (op.op === "moveTermToPrivate") folders = [`current/${op.term}/`];
        if (op.op === "moveTermOutOfPrivate" || op.op === "forgetPrivateTerm") {
          let rec: ReturnType<typeof privateTermsOf>[number] | undefined;
          try { rec = privateTermsOf((JSON.parse(manifestText ?? "{}") as { privateTerms?: unknown }).privateTerms).find((r) => r.place === op.place); } catch { rec = undefined; }
          if (rec) folders = [rec.pages, rec.files];
        }
        if (folders.length) {
          const tree = repo.treeAt ? await repo.treeAt(head) : null;
          if (!tree) return { status: "failed", error: "this repository can't list files by version" };
          ctx.termBlobs = [...tree.entries()].filter(([p]) => folders.some((f) => p.startsWith(f))).map(([p, t]) => ({ path: p, blobSha: t.sha }));
          if (ctx.termBlobs.length > MAX_TERM_MOVE) return { status: "refused", reason: `that term has more than ${MAX_TERM_MOVE} files; move some of them first` };
          const pages = ctx.termBlobs.filter((f) => /\.md$/i.test(f.path)).map((f) => f.path);
          ctx.pages = (await mapLimit(pages, READ_CONCURRENCY, async (p) => ({ path: p, content: await repo.readFile(head, p) })))
            .filter((f): f is { path: string; content: string } => f.content !== null);
        }
        // Other pages that link into the moving term (O-M3): named by the caller, read here at the head (bounded by parse).
        if ((op.op === "moveTermToPrivate" || op.op === "moveTermOutOfPrivate") && op.followers?.length) {
          const has = new Set(paths);
          const named = op.followers.filter((p) => has.has(p));
          ctx.followers = (await mapLimit(named, READ_CONCURRENCY, async (p) => ({ path: p, content: await repo.readFile(head, p) })))
            .filter((f): f is { path: string; content: string } => f.content !== null);
        }
        // An item's title lives in its page's header (owner 2026-12-07): the operations that name an item read it.
        if (TERM_ITEM_OPS.has(op.op) && "id" in op && "term" in op && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(op.term) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(op.id)) {
          const page = `current/${op.term}/${op.id}.md`;
          const content = paths.includes(page) ? await repo.readFile(head, page) : null;
          if (content !== null) ctx.pages = [{ path: page, content }];
        }
      }
      // A course page's title lives in its header (owner 2026-12-06): renaming edits it in the same commit; a move or a
      // removal names the page by it (and a removal checks it is still the page the person saw).
      if ((op.op === "renameCoursePage" || op.op === "moveCoursePage" || op.op === "removeCoursePage") && paths.includes(op.path)) {
        const content = await repo.readFile(head, op.path);
        if (content !== null) ctx.pages = [{ path: op.path, content }];
      }
      // The course type's generated block (course-map-v3 §4.2): its document as it is at this head, for a chapter
      // operation (written in the same commit) and for the teacher's "bring it up to date".
      if (CHAPTER_OPS.has(op.op) || op.op === "refreshGeneratedBlock") {
        let gen: ReturnType<typeof generatedDocument> = null;
        try { gen = generatedDocument(siteTypeOf(JSON.parse(manifestText ?? "null") as { type?: unknown } | null).definition); } catch { gen = null; }
        if (gen) ctx.generatedDoc = { path: gen.doc.path, content: paths.includes(gen.doc.path) ? await repo.readFile(head, gen.doc.path) : null };
      }
      // A withdrawn file's status is the lead's while it stays withdrawn (SITE-TYPE-CONTRACT §7).
      if (op.op === "setStatus" && !can(role, "edit.course-files")) {
        let status: StatusMap | undefined;
        try { status = (JSON.parse(manifestText ?? "{}") as { status?: StatusMap }).status; } catch { status = undefined; }
        const held = op.paths.find((p) => status?.[p] === "withdrawn");
        if (held) return { status: "refused", reason: `${held.split("/").pop()} is off the website; the owner or deputy brings it back` };
      }
      const r = applyCourseOp(manifestText, new Set(paths), op, newDocId, ctx);
      if (!r.ok) return { status: "refused", reason: r.reason };
      const files: FileOutcome[] = r.writes.map((w) => ({ path: w.path, outcome: "landed" as const }));
      const summary = r.summary.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 200);
      const fileLines = files.map((f) => `Alembic-File: landed ${f.path}`).join("\n");
      const meanwhile = await alreadyLanded(row, repo, false);
      if (meanwhile) return meanwhile;
      const gate = claimGate(row, store, opts);
      if (!(await gate.beforeBuild())) return { status: "retry", error: "attempt superseded", retryAfterSeconds: 0 };
      let built: string[] | null = null;
      try {
        const out = await repo.commitChain({
          expectedHead: head,
          steps: [{ message: `${summary}\n\n${trailers(row)}\n${fileLines}`, files: r.writes }],
          ...(opts.signal ? { signal: opts.signal } : {}),
          beforeMove: async (shas) => {
            await gate.record(shas);
            built = shas;
          },
        });
        await moveLine(store, row.packageId, line, out.commitShas.at(-1));
        // base: what a restore reads (§13.4); summary: what it did, in words (a theme's counts, shown on the overview).
        return { status: "done", result: { head: out.head, commits: out.commitShas, files, base: head, summary, ...(r.generated ? { generated: r.generated } : {}) } };
      } catch (e) {
        if (e instanceof AttemptSuperseded) return { status: "retry", error: "attempt superseded", retryAfterSeconds: 0 };
        const shas = built as string[] | null; // set in beforeMove (a closure: not narrowed)
        const now: Landed = shas && shas.length ? await landedAnyway(repo, shas[shas.length - 1]!) : "no";
        if (shas && typeof now === "object") {
          await moveLine(store, row.packageId, line, shas.at(-1));
          return { status: "done", result: { head: now.landed, at: shas[shas.length - 1]!, commits: shas, files, base: head, ...(r.generated ? { generated: r.generated } : {}) } };
        }
        if (now === "unknown") return UNSURE;
        if (isHeadMoved(e)) continue;
        throw e;
      }
    }
    return { status: "retry", error: "the course kept changing; trying again shortly", retryAfterSeconds: 30 };
  } catch (caught) {
    return outcomeOfError(caught, row); // the same classification as a save's (round 5, E2: the time-limit rule)
  }
}

/**
 * Map a GitHub client error (it carries `status`, and `rateLimited`) onto the
 * queue's classes (queue-and-jobs §2.4): outage (5xx, rate limits, network)
 * → retry; lost access (401, 403 that isn't a rate limit, 404 on the repo)
 * → retry with "Reconnect GitHub"; a 422 that isn't a head move → refused
 * as deterministic. Anything else is returned unchanged.
 */
export function classifyRepoError(e: unknown): unknown {
  if (e instanceof RepoUnavailableError) return e;
  const status = (e as { status?: unknown })?.status;
  const rateLimited = (e as { rateLimited?: unknown })?.rateLimited === true;
  if (typeof status === "number") {
    if (status >= 500 || status === 429 || rateLimited) return new RepoUnavailableError("outage", "GitHub is not responding; trying again shortly");
    if (status === 401 || status === 403 || status === 404) return new RepoUnavailableError("access", "Alembic can't reach this course's repository; the owner needs to reconnect GitHub");
    if (status === 422) return new DeterministicRefusal(`GitHub refused the change (${status})`);
  }
  if (e instanceof TypeError && /fetch|network/i.test(e.message)) return new RepoUnavailableError("outage", "network error; trying again shortly");
  return e;
}

export class DeterministicRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeterministicRefusal";
  }
}

/* -------------------------------------------------------------------------- *
 * The loop for one course
 * -------------------------------------------------------------------------- */

/**
 * Drain a course's queue while holding its lease. Returns how many rows were
 * finished; stops when the course has nothing ready, or the lease is lost.
 * People's saves (`sync` rows) waiting together are applied as one batch
 * (write-batching-v3): see `drainBatch`.
 */
export const ROW_DEADLINE_MS = 45_000;
/** At most this many saves are applied together (write-batching-v3 rule 1). */
export const BATCH_MAX = 20;

type DrainOptions = ProcessOptions & { deadlineMs?: number };

/** A row's attempt, bounded by its deadline: when it passes, the attempt is aborted (it can no longer commit) and retried. */
async function attempt(row: QueueRow, store: QueueStore, repo: WorkingRepo, opts: DrainOptions, claim: { holder: string; fence: string }): Promise<RowResult> {
  const deadline = opts.deadlineMs ?? ROW_DEADLINE_MS;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    processRow(row, store, repo, { ...opts, signal: abort.signal, claim }),
    new Promise<RowResult>((res) => {
      timer = setTimeout(() => {
        abort.abort(); // the abandoned attempt can no longer move the ref
        res({ status: "retry", error: "took too long; trying again", retryAfterSeconds: 60 });
      }, deadline);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function finishRow(store: QueueStore, row: QueueRow, holder: string, fence: string, r: RowResult): Promise<void> {
  // Door C's row ending without writing (refused for its own reason, or failed): the head it was over is taken as the
  // line, so saves don't wait for ever (the failure shows among failed saves); superseded: Door C judges the newer head.
  // Only by compare-and-set from the line the row was judged against (G5 r5 L-A): a line that moved on since (Door C
  // judged a newer head) is left as it is, and the row's news is stale (no item). A row without it (from before): the
  // line is left; the sweep looks at a waiting course again.
  if (row.payload.over && (r.status === "failed" || (r.status === "refused" && r.reason !== DOOR_C_SUPERSEDED)) && store.line && store.advanceLine) {
    const judged = "line" in row.payload;
    const moved = judged && (await writeLine(store, row.packageId, row.payload.line ?? null, row.payload.over));
    // The owner was told the changes were put back (or undone): say they couldn't be written back (G5 r4 L2).
    if (moved || !judged) await store.doorCNotWritten?.(row).catch((e: unknown) => console.warn(`course ${row.packageId}: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (r.status === "done") await store.finish({ id: row.id, holder, fence, status: "done", result: r.result });
  else if (r.status === "refused") await store.finish({ id: row.id, holder, fence, status: "refused", result: { reason: r.reason } });
  else if (r.status === "failed") await store.finish({ id: row.id, holder, fence, status: "failed", error: r.error });
  // Held for Door C: not a try (G5 r2 M-C).
  else if (r.held && store.hold) await store.hold({ id: row.id, holder, fence, attempts: row.attempts, error: r.error, retryAfterSeconds: r.retryAfterSeconds });
  else await store.finish({ id: row.id, holder, fence, status: "retry", error: r.error, retryAfterSeconds: r.retryAfterSeconds, ...(r.access ? { result: { needsReconnect: true } } : {}) });
}

/**
 * What a repository error means for one row: exactly processRow's own classification (its catch), so a batch's
 * failed move ends each row as that row alone would have ended: an outage or lost access waits, a refusal GitHub
 * will repeat (a 422) refuses, and any other error fails the row once it has used MAX_ATTEMPTS.
 */
function outcomeOfError(caught: unknown, row: QueueRow): RowResult {
  const e = classifyRepoError(caught);
  if (e instanceof RepoUnavailableError) {
    return e.kind === "access"
      ? { status: "retry", error: e.message, retryAfterSeconds: 300, access: true }
      : { status: "retry", error: e.message, retryAfterSeconds: Math.min(900, 60 * 2 ** Math.max(0, row.attempts - 1)) };
  }
  if (e instanceof DeterministicRefusal) {
    return { status: "refused", reason: row.payload.files.some((f) => f.blob) ? "a file in this change is no longer on GitHub; please add it again" : e.message };
  }
  const msg = e instanceof Error ? e.message : String(e);
  // A request cut off by a time limit or an abort says nothing about the change (it may even have landed): wait.
  const name = (e as { name?: unknown })?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    // Bounded too (round 4, D2), but later: a landed move was already recognised before this (landedAnyway).
    if (row.attempts >= MAX_ATTEMPTS * 2) return { status: "failed", error: msg };
    return { status: "retry", error: "GitHub took too long to answer; trying again", retryAfterSeconds: 60 };
  }
  if (row.attempts >= MAX_ATTEMPTS) return { status: "failed", error: msg };
  return { status: "retry", error: msg, retryAfterSeconds: 60 };
}

/** Rows that met a refusal of their batch's move (a 422 one row's content may cause): applied one at a time next. */
const ALONE = new Set<string>();
const ALONE_MAX = 1000;
function markAlone(ids: string[]) {
  for (const id of ids) {
    if (ALONE.size >= ALONE_MAX) ALONE.delete(ALONE.values().next().value!);
    ALONE.add(id);
  }
}

/**
 * A person's save that may join a batch (write-batching-v3 rule 1): a `sync` row of text only. Uploads (a blob by
 * id) and moves keep going one at a time, as the spec's other rows do.
 */
export function batchable(row: Pick<QueueRow, "kind" | "payload">): boolean {
  return row.kind === "sync" && !isCompactedStub(row.payload) && !row.payload.files.some((f) => f.blob || f.movedFrom);
}

/** Before the claims are checked and the branch moved, and before a row is recorded: at least this much lease left. */
export const LEASE_NEED_SHORT_MS = 30_000;

/** A monotonic clock (the wall clock may jump). */
const monotonic = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * The course's lease as this drain sees it (queue-and-jobs-v3 §3.1, restating write-batching A3). With a store that
 * declares its lease length (`leaseMs`: every write fenced on a live lease in the database), it is renewed only when
 * less is left than the next step needs, by a conservative local clock started before the renewal was sent (the
 * database's `now()` is later, so its lease ends later). Safety never rests on it: a write after a lapse the clock
 * didn't foresee is refused by the database. Any other store is renewed before every step, as before.
 */
class Lease {
  private until = -Infinity;
  constructor(private readonly store: QueueStore, private readonly packageId: string, private readonly holder: string, readonly fence: string) {}
  /** The lease was (re)newed by a call sent at `sentAt` (monotonic ms). */
  renewedAt(sentAt: number): void {
    const ms = this.store.leaseMs?.();
    this.until = typeof ms === "number" && ms > 0 ? sentAt + ms : -Infinity;
  }
  /** Still ours, with at least `needMs` left (renewed when less is)? False: taken over (or unreachable): stop. */
  async renew(needMs: number): Promise<boolean> {
    if (this.until - monotonic() > needMs) return true;
    const sentAt = monotonic();
    if ((await this.store.acquire(this.packageId, this.holder).catch(() => null)) !== this.fence) return false;
    this.renewedAt(sentAt);
    return true;
  }
}

/** Before a row is decided: its deadline and a margin (50 s with the 45 s deadline: renewed at least every 10 s). */
const rowNeed = (opts: DrainOptions) => (opts.deadlineMs ?? ROW_DEADLINE_MS) + 5_000;

/**
 * Renew (or take) the lease and claim the course's next row: one call when the store can (0116 `committer_take`), else
 * `acquire` then `next`. `fence` null: the first call of a drain; given: nothing is claimed unless it is still the lease.
 */
async function takeNext(store: QueueStore, packageId: string, holder: string, fence: string | null): Promise<{ fence: string | null; row?: QueueRow; sentAt: number }> {
  const sentAt = monotonic();
  if (store.acquireNext) return { ...(await store.acquireNext(packageId, holder, fence)), sentAt };
  const f = await store.acquire(packageId, holder);
  if (f === null || (fence !== null && f !== fence)) return { fence: f, sentAt };
  const row = await store.next(packageId, holder, f);
  return { fence: f, ...(row ? { row } : {}), sentAt };
}

export async function drainCourse(packageId: string, holder: string, store: QueueStore, repo: WorkingRepo, limit = 50, opts: DrainOptions = {}): Promise<number> {
  let lease: Lease | null = null;
  let done = 0;
  while (done < limit) {
    // Renew the lease before every row, with the claim; stop if it was taken over (G2 finding 1).
    const t = await takeNext(store, packageId, holder, lease?.fence ?? null);
    if (t.fence === null || (lease && t.fence !== lease.fence)) break;
    lease ??= new Lease(store, packageId, holder, t.fence);
    lease.renewedAt(t.sentAt);
    const fence = lease.fence;
    const row = t.row;
    if (!row) break;
    if (batchable(row) && !ALONE.has(row.id) && store.nextInBatch && repo.buildChain && repo.moveRef) {
      const b = await drainBatch(row, packageId, holder, lease, store, repo, Math.min(BATCH_MAX, limit - done), opts);
      done += b.finished;
      if (b.stop) {
        if (b.held) done += await doorCRow(packageId, holder, lease, store, repo, opts);
        break;
      }
      if (!b.carry) continue;
      // A row the store handed the batch that may not join one (an upload): already claimed, it goes next, alone.
      if (!(await lease.renew(rowNeed(opts)))) break; // lease lost: the next holder reclaims it
      if (done >= limit) {
        await finishRow(store, b.carry, holder, fence, { status: "retry", error: "waiting for its turn", retryAfterSeconds: 0 });
        break;
      }
      ALONE.delete(b.carry.id);
      const r = await attempt(b.carry, store, repo, opts, { holder, fence });
      if (!(await lease.renew(LEASE_NEED_SHORT_MS))) break; // the next holder reclaims it (and finds it if it landed)
      await finishRow(store, b.carry, holder, fence, r);
      if (r.status === "retry") break;
      done++;
      continue;
    }
    ALONE.delete(row.id);
    const r = await attempt(row, store, repo, opts, { holder, fence });
    // Before the record, as a batch does (self-audit M1: the worker reads a combined text before finishing).
    if (!(await lease.renew(LEASE_NEED_SHORT_MS))) break;
    await finishRow(store, row, holder, fence, r);
    if (r.status === "retry") {
      if (r.held) done += await doorCRow(packageId, holder, lease, store, repo, opts);
      break; // strict order: the course waits for this row
    }
    done++;
  }
  return done;
}

/**
 * The front row waits off the line: Door C's own row over the head (what moves the line) runs anyway, out of order,
 * so nothing waits for ever behind a held row (G5 r3). 1 when it finished.
 */
async function doorCRow(packageId: string, holder: string, lease: Lease, store: QueueStore, repo: WorkingRepo, opts: DrainOptions): Promise<number> {
  const fence = lease.fence;
  if (!store.nextOver || !(await lease.renew(rowNeed(opts)))) return 0;
  const row = await store.nextOver(packageId, holder, fence);
  if (!row) return 0;
  const r = await attempt(row, store, repo, opts, { holder, fence });
  if (!(await lease.renew(LEASE_NEED_SHORT_MS))) return 0;
  await finishRow(store, row, holder, fence, r);
  return r.status === "retry" ? 0 : 1;
}

/* -------------------------------------------------------------------------- *
 * Applying waiting saves together (write-batching-v3)
 * -------------------------------------------------------------------------- */

type BatchCommit = { sha: string; parent: string; message: string; files: Map<string, ChainEntry> };

/**
 * The working repo as one batch sees it: its head is the batch's own newest
 * commit (the real head at first); commits are built on it for real but the
 * branch does not move (drainBatch moves it once, at the end). Reads are at
 * real SHAs (immutable), so they are shared within the batch: a file the batch
 * wrote is answered from the batch itself, other reads are made once.
 */
function batchRepo(real: WorkingRepo, start: string) {
  const created = new Map<string, BatchCommit>();
  const order: BatchCommit[] = [];
  const state = { head: start, tree: undefined as string | undefined, sealed: false };
  const memo = <T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => {
    let p = cache.get(key);
    if (!p) {
      p = load();
      cache.set(key, p);
      p.catch(() => cache.delete(key)); // a failed read is not remembered
    }
    return p;
  };
  const reads = new Map<string, Promise<string | null>>();
  const trees = new Map<string, Promise<Map<string, { sha: string; mode: string }>>>();
  const lists = new Map<string, Promise<string[]>>();
  const recents = new Map<string, Promise<Array<{ sha: string; message: string; byAlembic?: boolean }>>>();
  const repo: WorkingRepo = {
    async head() {
      return state.head;
    },
    readFile(ref, path) {
      let at = ref;
      for (let c = created.get(at); c; c = created.get(at)) {
        const e = c.files.get(path);
        if (e) {
          if ("content" in e) return Promise.resolve(e.content);
          break; // a blob by id: read it at this commit (a real object)
        }
        at = c.parent;
      }
      return memo(reads, `${at}\u0000${path}`, () => real.readFile(at, path));
    },
    ...(real.listPaths ? { listPaths: (ref: string) => memo(lists, ref, () => real.listPaths!(ref)) } : {}),
    ...(real.treeAt ? { treeAt: (ref: string) => memo(trees, ref, () => real.treeAt!(ref)) } : {}),
    ...(real.readBlob ? { readBlob: (sha: string) => real.readBlob!(sha) } : {}),
    ...(real.commitMessage ? { commitMessage: async (sha: string) => created.get(sha)?.message ?? real.commitMessage!(sha) } : {}),
    ...(real.isAncestor
      ? {
          async isAncestor(commit: string, head: string) {
            if (!created.has(head)) return real.isAncestor!(commit, head);
            for (let c = created.get(head); c; c = created.get(c.parent)) if (c.sha === commit) return true;
            return real.isAncestor!(commit, start);
          },
        }
      : {}),
    // As the real repo: its own commits (flagged below) are a row's only after that row's attempt built them, and
    // then they are on the row's planned commits too, so a row without planned commits has nothing here either.
    ...(real.landedByPlanOnly ? { landedByPlanOnly: true } : {}),
    async recentCommits(limit) {
      // The branch's history doesn't change under a batch that will move it from `start`: a change there makes the
      // move fail and the batch is decided again on a fresh view.
      const theirs = await memo(recents, String(limit), () => real.recentCommits(limit));
      const ours = [...order].reverse().map((c) => ({ sha: c.sha, message: c.message, byAlembic: true }));
      return [...ours, ...theirs].slice(0, limit);
    },
    async commitChain(input) {
      const gone = () => state.sealed || input.signal?.aborted === true;
      if (gone()) throw new AttemptSuperseded();
      if (input.expectedHead !== state.head) throw new HeadMoved();
      const built = await real.buildChain!({ parent: state.head, ...(state.tree ? { parentTree: state.tree } : {}), steps: input.steps });
      if (gone()) throw new AttemptSuperseded();
      // The row's commits are recorded before they can ever reach the branch (crash recovery, G2 r2).
      await input.beforeMove?.(built.commitShas);
      if (gone()) throw new AttemptSuperseded();
      if (input.expectedHead !== state.head) throw new HeadMoved();
      let parent = state.head;
      input.steps.forEach((step, i) => {
        const sha = built.commitShas[i]!;
        const c: BatchCommit = { sha, parent, message: step.message, files: new Map(step.files.map((f) => [f.path, f])) };
        created.set(sha, c);
        order.push(c);
        parent = sha;
      });
      state.head = built.head;
      state.tree = built.tree;
      return { commitShas: built.commitShas, head: built.head };
    },
  };
  return { repo, state };
}

/**
 * Apply a course's waiting saves together (write-batching-v3): `first` and the
 * `sync` rows directly after it (claimed one at a time, at most `max`), each
 * decided by processRow against the batch's course so far, exactly as against
 * the head after the rows before it (rule 2), each with its own commits (a
 * refused row adds none, rule 3). Then, with every row's claim still current,
 * the branch moves ONCE from the head the batch started on (rule 4); only
 * after that are the rows finished, each with the batch's new head and its own
 * commits (rule 5). If the move fails, or a claim was lost, or the batch ran
 * past its time, no row is finished as done: they all go back to the queue as
 * one retry. A head moved by someone else decides the whole batch again.
 */
async function drainBatch(
  first: QueueRow, packageId: string, holder: string, lease: Lease, store: QueueStore, repo: WorkingRepo, max: number, opts: DrainOptions,
): Promise<{ finished: number; stop: boolean; carry?: QueueRow; held?: boolean }> {
  const fence = lease.fence;
  const rows: QueueRow[] = [first];
  /** A claimed row that may not join the batch (the store should never hand one over; if it does, it goes next, alone). */
  let carry: QueueRow | undefined;
  const claim = { holder, fence };
  const deadline = opts.deadlineMs ?? ROW_DEADLINE_MS;
  const started = Date.now();
  const budget = () => deadline * rows.length - (Date.now() - started);
  /**
   * The lease is renewed before every row (as one by one), before the claims are checked, and before every finish,
   * when less is left than that step needs (queue-and-jobs-v3 §3.1; every time with a store that doesn't say its
   * lease length).
   */
  const renew = (needMs = LEASE_NEED_SHORT_MS) => lease.renew(needMs);
  const renewForRow = () => lease.renew(rowNeed(opts));
  /**
   * A claimed row that was not decided (or whose decision rested on commits that did not land) goes back to the
   * queue at once, its claim given back uncounted (not abandoned, no attempt used).
   */
  const putBack = async (row: QueueRow) => {
    if (store.release) await store.release(row.id, holder, fence, row.attempts);
    else await finishRow(store, row, holder, fence, { status: "retry", error: "waiting for its turn", retryAfterSeconds: 0 });
  };
  /** The lease is gone: nothing may be recorded; the next holder reclaims the rows (and finds any that landed). */
  const leaseLost = { finished: 0, stop: true };
  /** Set per round: what the rows were decided as, and where the batch stopped. */
  let results: RowResult[] = [];
  let stopAt: number | null = null;
  let start = "";
  /**
   * The branch did not take the batch (rule 4: no row it needed is done). The error is applied only to the rows
   * that needed the move, those with commits of their own, each as that row alone would end on it. Every other row
   * keeps its own outcome when it was decided on the branch as it is (the rows before the first commit: a save
   * that changed nothing, a refusal for its own reason), and a row found already landed is done wherever it stands;
   * rows decided on top of commits that did not land go back to the queue, as does every row after a waiting one.
   */
  const needsMove = (r: RowResult | undefined) => r?.status === "done" && r.result.recovered !== true && r.result.commits.length > 0;
  const endAll = async (why: (row: QueueRow) => RowResult): Promise<{ finished: number; stop: boolean }> => {
    const firstOwn = results.findIndex(needsMove);
    let finished = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const r = results[i];
      if (!(await renew())) return { finished, stop: true };
      if (stopAt !== null && i > stopAt) await putBack(row);
      else if (r === undefined) await finishRow(store, row, holder, fence, why(row)); // never decided here: the error is its own
      else if (needsMove(r)) await finishRow(store, row, holder, fence, why(row));
      else if (r.status === "done" && r.result.recovered === true) {
        await finishRow(store, row, holder, fence, { status: "done", result: { ...r.result, head: start } });
        finished++;
      } else if (i === stopAt) await finishRow(store, row, holder, fence, r);
      else if (firstOwn < 0 || i < firstOwn) {
        await finishRow(store, row, holder, fence, r.status === "done" ? { status: "done", result: { ...r.result, head: start, at: r.result.head } } : r);
        if (r.status !== "retry") finished++;
      } else await putBack(row);
    }
    if (carry) await putBack(carry);
    return { finished, stop: true };
  };

  for (let round = 0; ; round++) {
    const earlier = results; // the previous round's decisions (rows found already landed stay so)
    results = [];
    stopAt = null;
    let lineWait: RowResult | null = null;
    let line: LineCheck = null;
    try {
      start = await repo.head();
      // The line (door-c-v3 §2), checked once on the head the batch starts from: its rows build on that head or on the
      // batch's own commits on top of it, and the one move sets the line to its last commit.
      line = await checkLine(rows[0]!, store, repo, start, opts);
      if (line && "wait" in line) lineWait = line.wait;
    } catch (e) {
      if (!(await renew())) return leaseLost;
      let finished = 0;
      if (round === 0) {
        // As one by one: the row at the front meets the error (it is the only row claimed yet).
        await finishRow(store, rows[0]!, holder, fence, outcomeOfError(e, rows[0]!));
      } else {
        // Deciding again: a row already found on the branch is done; every other row goes back uncounted, none is
        // charged with an error it met only because the batch was being decided again (round 4, D3).
        for (let i = 0; i < rows.length; i++) {
          const r = earlier[i];
          if (r?.status === "done" && r.result.recovered === true) {
            await finishRow(store, rows[i]!, holder, fence, { status: "done", result: { ...r.result, at: r.result.at ?? r.result.commits.at(-1) ?? r.result.head } });
            finished++;
          } else await putBack(rows[i]!);
        }
      }
      if (round === 0) for (const row of rows.slice(1)) await putBack(row);
      if (carry) await putBack(carry);
      return { finished, stop: true };
    }
    if (lineWait) {
      // A change made on GitHub not handled yet: the whole batch waits, the front row as one by one, the rest uncounted.
      if (!(await renewForRow())) return leaseLost; // the front row may be tried alone below
      let finished = 0;
      let held = lineWait.status === "retry";
      for (let i = 0; i < rows.length; i++) {
        const r = earlier[i];
        if (r?.status === "done" && r.result.recovered === true) {
          await finishRow(store, rows[i]!, holder, fence, { status: "done", result: { ...r.result, at: r.result.at ?? r.result.commits.at(-1) ?? r.result.head } });
          finished++;
        } else if (i === 0 && round === 0) {
          // Tried before (its commits may be on the branch already: a crash between the move and the line, G5 r4 M1):
          // tried alone, which finds it landed and takes the line to it; otherwise it waits as one by one.
          const r = rows[0]!.plannedShas?.length ? await attempt(rows[0]!, store, repo, opts, claim) : lineWait;
          await finishRow(store, rows[0]!, holder, fence, r);
          if (r.status !== "retry") finished++;
          held = r.status === "retry" && r.held === true;
        } else await putBack(rows[i]!);
      }
      if (carry) await putBack(carry);
      return { finished, stop: finished === 0, held };
    }
    const b = batchRepo(repo, start);
    // The versions this batch's earlier rows wrote are merge bases for the later ones, as the worker would have
    // recorded them after each row (doc_versions) when the rows ran one by one.
    const versions = new Map<string, string>();
    const bstore = new Proxy(store, {
      get(t, k) {
        if (k === "baseText") {
          return async (p: string, path: string, version: string) => versions.get(`${path}\u0000${version}`) ?? t.baseText(p, path, version);
        }
        const v = Reflect.get(t, k, t) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const before: string[] = []; // the batch's head before each row; `stopAt`: a row that asked to be retried
    for (let i = 0; ; i++) {
      if (i === rows.length) {
        // Later rounds decide again exactly the rows already claimed.
        if (round > 0 || rows.length >= max || carry) break;
        if (!(await renewForRow())) return leaseLost;
        const next = await store.nextInBatch!(packageId, holder, fence, rows.map((r) => r.id)).catch(() => undefined);
        if (!next) break;
        if (!batchable(next) || ALONE.has(next.id)) {
          carry = next;
          break;
        }
        // One by one, a row before it that is on a later attempt moves the outage mark when it is finished, before
        // this one is claimed: so this one counts as waiting through an outage (round 3, C6).
        if (rows.some((r) => r.attempts > 1)) next.afterOutage = true;
        rows.push(next);
      } else if ((i > 0 || round > 0) && !(await renewForRow())) {
        return leaseLost;
      }
      before.push(b.state.head);
      // A batch decided again: each row's deep landed check was made in the first round (round 3 LOW).
      // A row found already landed in an earlier round stays so (self-audit: deciding it again looked only at the last
      // page of history, so a landing deeper than that was missed and its change applied a second time).
      const was = earlier[i];
      const r = round > 0 && was?.status === "done" && was.result.recovered === true
        ? was
        : await attempt(rows[i]!, bstore, b.repo, round > 0 ? { ...opts, landedChecked: true, lineChecked: true } : { ...opts, lineChecked: true }, claim);
      results.push(r);
      if (r.status === "retry") {
        b.state.sealed = true; // an abandoned attempt can't add to the batch any more
        stopAt = i;
        break;
      }
      if (r.status === "done") {
        const at = r.result.commits.at(-1) ?? r.result.head;
        const outcome = new Map(r.result.files.map((f) => [f.path, f.outcome]));
        for (const f of rows[i]!.payload.files) {
          if (f.text === null) continue;
          const text = outcome.get(f.path) === "landed" ? f.text : await b.repo.readFile(at, f.path).catch(() => null);
          if (text !== null) versions.set(`${f.path}\u0000${await sha256Hex(text)}`, text);
        }
      }
    }
    b.state.sealed = true;
    const decided = stopAt ?? results.length; // rows [0, decided) are decided; row `stopAt` waits
    const target = stopAt !== null ? before[stopAt]! : b.state.head;

    if (target !== start) {
      if (budget() <= 0) return endAll(() => ({ status: "retry", error: "took too long; trying again", retryAfterSeconds: 60 }));
      if (!(await renew())) return leaseLost;
      // Every row's claim must still be current right before the move (rule 4): one question when the store can.
      let lost = false;
      if (store.claimsCurrent) {
        lost = !(await store.claimsCurrent(rows.slice(0, decided).map((r) => ({ id: r.id, attempts: r.attempts })), holder, fence).catch(() => false));
      } else if (store.claimCurrent) {
        for (const row of rows.slice(0, decided)) {
          if (!(await store.claimCurrent(row.id, holder, fence, row.attempts).catch(() => false))) {
            lost = true;
            break;
          }
        }
      }
      if (lost) return endAll(() => ({ status: "retry", error: "attempt superseded", retryAfterSeconds: 0 }));
      const ownTime = AbortSignal.timeout(Math.max(1, budget()));
      try {
        const signal = AbortSignal.any([ownTime, ...(opts.signal ? [opts.signal] : [])]);
        await repo.moveRef!({ expectedHead: start, to: target, signal });
      } catch (e) {
        // The move answered with an error but may have landed (a 502, the client's own time limit after GitHub applied
        // it, or a replayed update that met a push after the first had landed: a moved head): then the batch is on
        // the branch and is recorded as such, never decided again on top of itself (rounds 3 and 4: C2, C3, D1).
        const check = await landedAnyway(repo, target);
        if (check === "unknown") return endAll(() => UNSURE); // neither recorded nor classified: the next attempt settles it
        const landed = typeof check === "object";
        if (!landed && isHeadMoved(e)) {
          if (round + 1 < MAX_REDECIDE) continue; // someone else changed the course: decide the batch again on it
          return endAll(() => ({ status: "retry", error: "the course kept changing; trying again shortly", retryAfterSeconds: 30 }));
        }
        if (!landed) {
          // Cut off by the batch's own time (or the caller's): a deadline always retries, as one by one.
          if (ownTime.aborted || opts.signal?.aborted) return endAll(() => ({ status: "retry", error: "took too long; trying again", retryAfterSeconds: 60 }));
          // GitHub refused the move for good, and more than one row needed it: the refusal may be one row's doing (a
          // rule on one path). Every row goes back uncounted and is applied alone next, so only that row is refused.
          if (classifyRepoError(e) instanceof DeterministicRefusal && results.filter(needsMove).length > 1) {
            if (!(await renew())) return leaseLost;
            markAlone([...rows, ...(carry ? [carry] : [])].map((r) => r.id));
            for (const row of rows) await putBack(row);
            if (carry) await putBack(carry);
            return { finished: 0, stop: false };
          }
          return endAll((row) => outcomeOfError(e, row));
        }
      }
      await moveLine(store, packageId, line, target);
    }

    // The branch holds the batch: record each row's own outcome, in order. Every done row reports the branch's head
    // now and the commit holding its own result (rule 5), a recovered one included.
    let finished = 0;
    for (let i = 0; i < decided; i++) {
      if (!(await renew())) return { finished, stop: true }; // the rest are found landed by the next holder
      const r = results[i]!;
      if (r.status === "done") {
        const at = r.result.at ?? r.result.commits.at(-1) ?? r.result.head;
        await finishRow(store, rows[i]!, holder, fence, { status: "done", result: { ...r.result, head: target, at } });
      } else {
        await finishRow(store, rows[i]!, holder, fence, r);
      }
      finished++;
    }
    if (stopAt !== null) {
      if (!(await renew())) return { finished, stop: true };
      await finishRow(store, rows[stopAt]!, holder, fence, results[stopAt]!);
      // Rows claimed in an earlier round but not reached in this one go back at once (strict order is kept: they
      // come after the row that waits).
      for (const row of rows.slice(stopAt + 1)) await putBack(row);
      if (carry) await putBack(carry);
      return { finished, stop: true }; // strict order: the course waits for this row
    }
    return { finished, stop: false, ...(carry ? { carry } : {}) };
  }
}
