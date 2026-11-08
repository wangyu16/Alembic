/**
 * Hand a course to my computer and back (Door E part b; docs/specs/v3/hand-out-v3.md). The durable logic:
 *
 * - `planBundle`: what the course folder holds when it is handed out, and each file's version then (the base of
 *   everything that comes back);
 * - `planHandBack`: a returned folder checked as any write is (bring-in's `planCourseImport`, with the course's own
 *   chapters), compared with the hand-out: what changed on the computer, against which version;
 * - `batchChanges`: those changes as queued system changes, content first and records last;
 * - `runHandBack`: the return, step by step, each step resumable (the dependencies are the database, the course's
 *   repository and Coursewerk's own check);
 * - `appendQueued`: Alembic's queued log entries appended after the computer's, each exactly once.
 *
 * Nothing here looks at what a course says: which files a course may hold is the site type's, the log's soundness is
 * Coursewerk's (its own check, run from its pinned release).
 */
import { createHash } from "node:crypto";
import { fileKind, isRecordsPath, isServerOnlyPath } from "@alembic/package-contract";
import { planCourseImport } from "./course-import";
import type { RowFile } from "./course-committer";

/** The course type's release can't be had or used here (no pin, a checksum mismatch, no such script): fail closed. */
export class ReleaseUnavailable extends Error {}
/** Coursewerk's chain check's answer. */
export type ChainCheck = { ok: boolean; problems: string[]; records: number | null; head: string | null };
/** A decision-log entry as Alembic queues it: Coursewerk's record without its place in the chain. */
export interface LogEntry { type: string; party: { role: string; name: string; model?: string }; payload: Record<string, unknown>; at?: string }

export const HANDOUT_LIMITS = {
  /** The returned zip (the front door refuses bodies near 100 MB; bring-in's limit). */
  zipBytes: 100 * 1024 * 1024,
  /** Files in a returned folder: bring-in's 5,000 is too few for a course with years of records (≈ 8,800). */
  files: 20_000,
  /** The owner's own source files put beside the course folder in the bundle. */
  sourcesBytes: 100 * 1024 * 1024,
  /** Text one queued change carries (the queue keeps it inline). */
  batchBytes: 6 * 1024 * 1024,
  /** A decision-log part Alembic writes when it appends (Coursewerk's site hand-back cuts at 3.5 MB). */
  logPartBytes: 3.5 * 1024 * 1024,
  /** A return that would remove more than half the pages handed out (at least this many) is the wrong folder. */
  wrongFolderMin: 10,
} as const;

export const HANDOUT_MARKER = ".alembic/handout.json";
/** Coursewerk's own record of a folder it has turned into its working form (site_import), until site_handback. */
const COURSEWERK_HOST = ".coursewerk-host.json";
const LOG_PART = /^private\/coursewerk\/LOG(?:\.(\d+))?\.jsonl$/;

export const isLogPart = (path: string) => LOG_PART.test(path);
const partNo = (path: string) => Number(LOG_PART.exec(path)?.[1] ?? 1);
/** Log parts in their order (LOG.jsonl, LOG.2.jsonl, …). */
export const logPartsIn = (paths: Iterable<string>) => [...paths].filter(isLogPart).sort((a, b) => partNo(a) - partNo(b));

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const gitBlob = (b: Uint8Array) => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");
const enc = new TextEncoder();
const dec = new TextDecoder();
const hidden = (p: string) => p.split("/").some((s) => s.startsWith("."));
/** A file Alembic keeps for itself, never taken back from a computer (bring-in's rule). */
const alembicOwn = (p: string) => p === "alembic.json" || p === ".gitignore" || p.startsWith(".github/") || p.startsWith(".alembic/") || p.startsWith("private/sources/");
/** Kept as text by the committer (an uploaded SVG is a picture: it goes by its blob, as an upload does). */
const isText = (p: string) => fileKind(p) === "text";

/** A file's version as Alembic compares it: `t:<sha256 of its text>` for text, `b:<git blob id>` for a picture. */
export function versionTag(path: string, bytes: Uint8Array): string {
  return isText(path) ? `t:${sha256(dec.decode(bytes))}` : `b:${gitBlob(bytes)}`;
}

/* -------------------------------------------------------------------------- *
 * Handing out
 * -------------------------------------------------------------------------- */

export interface BundlePlan {
  /** The course folder: path → bytes. */
  files: Map<string, Uint8Array>;
  /** Each file's version at the hand-out (path → tag). */
  tags: Record<string, string>;
  /** The decision log's parts at the hand-out, in order, by blob id. */
  logParts: Array<{ path: string; blob: string }>;
  log: { head: string | null; records: number };
  bytes: number;
}

/**
 * The course folder of a hand-out: the course's files at the hand-out version, except GitHub's and Alembic's own
 * (`.github/`, `.alembic/`) and the template's server-only notes. Source pointers stay (co-authors' sources go only
 * as pointers); records stay whole.
 */
export function planBundle(tree: Iterable<{ path: string; bytes: Uint8Array }>): BundlePlan {
  const files = new Map<string, Uint8Array>();
  const tags: Record<string, string> = {};
  let bytes = 0;
  for (const f of [...tree].sort((a, b) => a.path.localeCompare(b.path))) {
    if (f.path.startsWith(".github/") || f.path.startsWith(".alembic/") || f.path === ".gitignore") continue;
    if (isServerOnlyPath(f.path) && !f.path.startsWith("private/sources/")) continue;
    files.set(f.path, f.bytes);
    tags[f.path] = versionTag(f.path, f.bytes);
    bytes += f.bytes.length;
  }
  const parts = logPartsIn(files.keys());
  const log = parts.map((p) => dec.decode(files.get(p)!)).join("");
  const lines = log.split("\n").filter((l) => l.trim());
  let head: string | null = null;
  try { const h = (JSON.parse(lines.at(-1) ?? "null") as { hash?: unknown } | null)?.hash; head = typeof h === "string" && /^[0-9a-f]{64}$/.test(h) ? h : null; } catch { /* a broken last line: no head */ }
  return { files, tags, logParts: parts.map((p) => ({ path: p, blob: gitBlob(files.get(p)!) })), log: { head, records: lines.length }, bytes };
}

/** The hand-out's marker in the folder: which course and which hand-out (it lets a return find its hand-out). */
export function handoutMarker(i: { packageId: string; handoutId: string; title: string; at: string }): Uint8Array {
  return enc.encode(`${JSON.stringify({ alembic: "handout", course: i.packageId, handout: i.handoutId, title: i.title, at: i.at }, null, 2)}\n`);
}

export function readHandoutMarker(files: ReadonlyMap<string, Uint8Array>): { course: string; handout: string } | null {
  const b = files.get(HANDOUT_MARKER);
  if (!b) return null;
  try {
    const m = JSON.parse(dec.decode(b)) as { alembic?: unknown; course?: unknown; handout?: unknown };
    return m.alembic === "handout" && typeof m.course === "string" && typeof m.handout === "string" ? { course: m.course, handout: m.handout } : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- *
 * Bringing back
 * -------------------------------------------------------------------------- */

export interface HandBackChange {
  path: string;
  kind: "add" | "change" | "delete";
  /** New text, or null for a delete. */
  text?: string | null;
  /** A picture's bytes. */
  bytes?: Uint8Array;
  /** The text version handed out (base), or null for a new file. */
  baseVersion?: string | null;
  /** The picture handed out (git blob id), or null for a new one. */
  baseBlob?: string | null;
}

export interface HandBackPlan {
  changes: HandBackChange[];
  unchanged: number;
  leftOut: Array<{ path: string; why: string }>;
  /** Record files handed out but not in the returned folder: kept, never deleted by a return. */
  keptRecords: string[];
  /** Pictures handed out but not in the returned folder: kept (a picture is removed only in Alembic, where it is seen). */
  keptPictures: string[];
  /** A late return: the records it carried, not taken. */
  recordsIgnored: number;
  /** The returned decision log's parts (path → text), for the chain check (normal returns). */
  returnedLog: Map<string, string>;
}

export type HandBackPlanResult = { ok: true; plan: HandBackPlan } | { ok: false; message: string; problems: string[] };

export function planHandBack(i: {
  files: ReadonlyMap<string, Uint8Array>;
  packageId: string;
  /** The course's own chapters and title now (a folder's are never taken). */
  units: ReadonlyArray<{ slug: string; title: string }>;
  title: string;
  /** Each file's version at the hand-out. */
  tags: Readonly<Record<string, string>>;
  late: boolean;
}): HandBackPlanResult {
  const host = i.files.get(COURSEWERK_HOST);
  if (host) {
    let state: unknown = null;
    try { state = (JSON.parse(dec.decode(host)) as { state?: unknown }).state; } catch { /* unreadable: treated as not handed back */ }
    if (state !== "handed-back") {
      return { ok: false, message: "Coursewerk hasn't packed this folder for Alembic yet:", problems: ["Ask Coursewerk to hand the course back (its hand-back step), then zip the folder again."] };
    }
  }
  // Every file checked as a write, with the course's own chapters (bring-in's checks; records up to 16 MB).
  const files = new Map<string, Uint8Array>();
  for (const [p, b] of i.files) if (p !== "alembic.json" && p !== "SHA256SUMS") files.set(p, b);
  files.set("alembic.json", enc.encode(JSON.stringify({ title: i.title, units: i.units })));
  const planned = planCourseImport({ files, sums: null, packageId: i.packageId, title: i.title, ready: [], largeRecords: true });
  if (!planned.ok) return { ok: false, message: "The folder can't be brought back:", problems: planned.problems };
  const { plan } = planned;

  const changes: HandBackChange[] = [];
  let unchanged = 0, recordsIgnored = 0;
  const returnedLog = new Map<string, string>();
  for (const f of plan.files) {
    if (f.path === "alembic.json") continue;
    if (isRecordsPath(f.path) && i.late) { recordsIgnored++; continue; }
    const bytes = "text" in f ? enc.encode(f.text) : f.bytes;
    if (isLogPart(f.path) && "text" in f) returnedLog.set(f.path, f.text);
    const was = i.tags[f.path];
    const now = versionTag(f.path, bytes);
    if (was === now) { unchanged++; continue; }
    const kind = was ? "change" : "add";
    if ("text" in f && isText(f.path)) changes.push({ path: f.path, kind, text: f.text, baseVersion: was?.startsWith("t:") ? was.slice(2) : null });
    else changes.push({ path: f.path, kind, bytes, baseBlob: was?.startsWith("b:") ? was.slice(2) : null });
  }

  // What was handed out and isn't in the folder at all (a file left out for a reason is not "removed").
  const keptRecords: string[] = [];
  const keptPictures: string[] = [];
  const problems: string[] = [];
  let contentOut = 0, removed = 0;
  for (const [path, was] of Object.entries(i.tags)) {
    if (alembicOwn(path) || hidden(path) || isServerOnlyPath(path)) continue;
    const records = isRecordsPath(path);
    if (!records) contentOut++;
    if (i.files.has(path)) continue;
    if (records) {
      if (i.late) continue;
      if (isLogPart(path)) problems.push(`${path}: a part of the course's records log is missing`);
      else keptRecords.push(path);
      continue;
    }
    if (!was.startsWith("t:")) { keptPictures.push(path); continue; }
    removed++;
    changes.push({ path, kind: "delete", text: null, baseVersion: was.slice(2) });
  }
  if (problems.length) return { ok: false, message: "The course's records are incomplete in this folder:", problems };
  if (contentOut >= HANDOUT_LIMITS.wrongFolderMin && (removed + keptPictures.length) * 2 > contentOut) {
    return { ok: false, message: "This zip is missing most of the course:", problems: [`${removed} of the ${contentOut} files handed out aren't in it. Zip the whole course folder (the one with the chapters' folders in it) and bring it back again.`] };
  }
  // Noise left out: hidden files (the computer's, Coursewerk's working notes) and Alembic's own files handed out as they were.
  const leftOut = plan.leftOut.filter((x) => !hidden(x.path) && !(alembicOwn(x.path) && i.tags[x.path] === (i.files.get(x.path) ? versionTag(x.path, i.files.get(x.path)!) : undefined)));
  return { ok: true, plan: { changes: changes.sort((a, b) => a.path.localeCompare(b.path)), unchanged, leftOut, keptRecords: keptRecords.sort(), keptPictures: keptPictures.sort(), recordsIgnored, returnedLog } };
}

/**
 * The changes as queued system changes of at most `max` bytes of text each: content first, records last (records
 * travel after their content); a log's parts always together; a file larger than `max` alone.
 */
export function batchChanges(files: readonly RowFile[], max: number = HANDOUT_LIMITS.batchBytes): RowFile[][] {
  const size = (f: RowFile) => (f.text?.length ?? 0) + 200;
  const groups = new Map<string, RowFile[]>();
  const order = (p: string) => (isLogPart(p) ? `private/coursewerk/LOG ${String(partNo(p)).padStart(6, "0")}` : p);
  for (const f of [...files].sort((a, b) => Number(isRecordsPath(a.path)) - Number(isRecordsPath(b.path)) || order(a.path).localeCompare(order(b.path)))) {
    const key = isLogPart(f.path) ? "private/coursewerk/LOG*" : f.path;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const ordered = [...groups.entries()].sort(([a, x], [b, y]) => Number(isRecordsPath(x[0]!.path)) - Number(isRecordsPath(y[0]!.path)) || a.localeCompare(b));
  const batches: RowFile[][] = [];
  let cur: RowFile[] = [], curBytes = 0, curRecords = false;
  for (const [, g] of ordered) {
    const b = g.reduce((n, f) => n + size(f), 0);
    const records = isRecordsPath(g[0]!.path);
    // Records never share a change with content: if content didn't land, its records don't either.
    if (cur.length && (curBytes + b > max || records !== curRecords)) { batches.push(cur); cur = []; curBytes = 0; }
    cur.push(...g); curBytes += b; curRecords = records;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export function handBackSummary(name: string | null, late: boolean): string {
  const who = name?.trim().replace(/\s+/g, " ").slice(0, 80);
  const from = who ? `${who}’s computer` : "a computer";
  return late ? `Edited elsewhere: brought back from ${from} after it was taken back` : `Brought back from ${from}`;
}

/* -------------------------------------------------------------------------- *
 * The return, step by step
 * -------------------------------------------------------------------------- */

export interface HandoutRow {
  id: string;
  packageId: string;
  state: "out" | "returning" | "back" | "taken-back";
  head: string;
  at: string;
  tags: Record<string, string>;
  logParts: Array<{ path: string; blob: string }>;
}

export interface HandBackDeps {
  /** The course's hand-outs, newest first. */
  handouts(): Promise<HandoutRow[]>;
  /** The course's chapters and title now. */
  course(): Promise<{ units: Array<{ slug: string; title: string }>; title: string }>;
  /** Claim the bundle (handback_begin): a repeat answers with the first one's row. */
  begin(handoutId: string, bundleSha: string): Promise<{ id: string; status: string; late: boolean; repeat: boolean; result?: unknown; at?: string }>;
  /** The decision log as it was handed out (its parts joined, read by blob id). */
  earlierLog(h: HandoutRow): Promise<string>;
  /** Coursewerk's chain check (from its pinned release). */
  chainCheck(returnedLog: ReadonlyMap<string, string>, earlier: string): Promise<ChainCheck>;
  /** A changed picture into the course's store (the upload path's checks and ledger). */
  storeFigure(path: string, bytes: Uint8Array): Promise<{ sha: string; size: number }>;
  /** Remember a text version at the hand-out commit (the committer's merge base). */
  rememberBase(versions: Array<{ path: string; version: string }>, commit: string): Promise<void>;
  /** Queue one system change (idempotent by key). */
  enqueue(i: { idem: string; files: RowFile[]; summary: string; dependsOn: string | null }): Promise<string>;
  staged(id: string, rows: string[], result: Record<string, unknown>): Promise<void>;
  refuse(id: string, status: "refused" | "failed", message: string, problems: string[] | null): Promise<void>;
  /** A late return: offer the assistant's check of the pages that came in (Needs you). */
  lateReview?(paths: string[]): Promise<void>;
}

export type HandBackOutcome =
  | { ok: true; handbackId: string; repeat: boolean; status: string; late: boolean; result: Record<string, unknown> }
  | { ok: false; message: string; problems: string[]; handbackId?: string };

export type HandBackStage = "checking" | "records" | "saving";

export async function runHandBack(
  input: { packageId: string; files: ReadonlyMap<string, Uint8Array>; bundleSha: string; personName: string | null },
  deps: HandBackDeps,
  stage: (s: HandBackStage) => void = () => {},
): Promise<HandBackOutcome> {
  stage("checking");
  const marker = readHandoutMarker(input.files);
  if (marker && marker.course !== input.packageId) return { ok: false, message: "This is the folder of another course.", problems: ["Bring it back on that course's page."] };
  const all = await deps.handouts();
  const h = marker ? all.find((x) => x.id === marker.handout) : all[0];
  if (!h) return { ok: false, message: all.length ? "This folder is from a hand-out this course no longer knows." : "This course hasn't been handed to a computer.", problems: [] };

  const claim = await deps.begin(h.id, input.bundleSha);
  if (claim.repeat) return { ok: true, handbackId: claim.id, repeat: true, status: claim.status, late: claim.late, result: (claim.result as Record<string, unknown> | null) ?? {} };
  const id = claim.id, late = claim.late;
  const refuse = async (status: "refused" | "failed", message: string, problems: string[]): Promise<HandBackOutcome> => {
    await deps.refuse(id, status, `${message}${problems.length ? ` ${problems.slice(0, 3).join(" ")}` : ""}`, problems.length ? problems.slice(0, 100) : null);
    return { ok: false, message, problems: problems.slice(0, 100), handbackId: id };
  };
  try {
    const course = await deps.course();
    const planned = planHandBack({ files: input.files, packageId: input.packageId, units: course.units, title: course.title, tags: h.tags, late });
    if (!planned.ok) return await refuse("refused", planned.message, planned.problems);
    const { plan } = planned;

    if (!late) {
      stage("records");
      let check: ChainCheck;
      try {
        check = await deps.chainCheck(plan.returnedLog, await deps.earlierLog(h));
      } catch (e) {
        if (e instanceof ReleaseUnavailable) return await refuse("failed", "The course's records can't be checked right now. Try again in a few minutes.", []);
        throw e;
      }
      if (!check.ok) return await refuse("refused", "The course's records were changed on the computer in a way that can't come back:", check.problems);
    }

    stage("saving");
    const rows: RowFile[] = [];
    const bases: Array<{ path: string; version: string }> = [];
    for (const c of plan.changes) {
      if (c.bytes) {
        const stored = await deps.storeFigure(c.path, c.bytes);
        rows.push({ path: c.path, baseVersion: null, text: null, blob: stored, baseBlob: c.baseBlob ?? null });
      } else {
        if (c.baseVersion) bases.push({ path: c.path, version: c.baseVersion });
        rows.push({ path: c.path, baseVersion: c.baseVersion ?? null, text: c.text ?? null });
      }
    }
    if (bases.length) await deps.rememberBase(bases, h.head);
    const summary = handBackSummary(input.personName, late);
    const batches = batchChanges(rows);
    const queued: string[] = [];
    for (const [k, batch] of batches.entries()) {
      const part = batches.length > 1 ? ` (part ${k + 1} of ${batches.length})` : "";
      queued.push(await deps.enqueue({ idem: `handback:${id}:${k}`, files: batch, summary: `${summary}${part}`, dependsOn: queued.at(-1) ?? null }));
    }
    const count = (kind: string) => plan.changes.filter((c) => c.kind === kind && !isRecordsPath(c.path)).length;
    const result = {
      changed: count("change"), added: count("add"), removed: count("delete"), unchanged: plan.unchanged,
      records: plan.changes.filter((c) => isRecordsPath(c.path)).length, recordsIgnored: plan.recordsIgnored,
      keptRecords: plan.keptRecords.length, keptPictures: plan.keptPictures.length, leftOut: plan.leftOut.slice(0, 100), leftOutCount: plan.leftOut.length, parts: queued.length,
    };
    await deps.staged(id, queued, result);
    if (late && deps.lateReview) {
      const pages = plan.changes.filter((c) => !isRecordsPath(c.path) && c.kind !== "delete").map((c) => c.path);
      if (pages.length) await deps.lateReview(pages).catch(() => {});
    }
    return { ok: true, handbackId: id, repeat: false, status: "landing", late, result };
  } catch (e) {
    await deps.refuse(id, "failed", "Something went wrong while bringing it back. Drop the same zip again.", null).catch(() => {});
    throw e;
  }
}

/* -------------------------------------------------------------------------- *
 * Queued log entries
 * -------------------------------------------------------------------------- */

/**
 * The log's parts with `lines` appended: onto the end of the last part while it stays within `max`, then into new
 * parts (LOG.<n+1>.jsonl …), as Coursewerk's site hand-back cuts them. Returns only the parts that change.
 */
export function appendToParts(parts: ReadonlyArray<{ path: string; text: string }>, lines: readonly string[], max: number = HANDOUT_LIMITS.logPartBytes): Array<{ path: string; text: string; base: string | null }> {
  const out = new Map<string, { path: string; text: string; base: string | null }>();
  let last = parts.length ? { ...parts[parts.length - 1]! } : { path: "private/coursewerk/LOG.jsonl", text: "" };
  let n = parts.length ? partNo(last.path) : 1;
  let base: string | null = parts.length ? sha256(last.text) : null;
  for (const line of lines) {
    if (last.text.length && Buffer.byteLength(last.text) + Buffer.byteLength(line) > max) {
      n += 1;
      last = { path: `private/coursewerk/LOG.${n}.jsonl`, text: "" };
      base = null;
    }
    last.text += line;
    out.set(last.path, { path: last.path, text: last.text, base });
  }
  return [...out.values()];
}

export interface QueuedEntry { seq: number; entry: LogEntry; appendRow: string | null }

export interface AppendDeps {
  /** Mark entries whose change landed as appended; untie those whose change didn't (queued_log_settle). */
  settle(): Promise<void>;
  /** The hand-out's entries not yet appended, in order, and how many tries there were. */
  open(): Promise<{ entries: QueuedEntry[]; attempts: number }>;
  /** The decision log's parts at the course's head now. */
  logParts(): Promise<Array<{ path: string; text: string }>>;
  /** Coursewerk's records for the entries (nextRecord, from its pinned release). */
  build(log: string, entries: LogEntry[]): Promise<string[]>;
  enqueue(i: { idem: string; files: RowFile[]; summary: string }): Promise<string>;
  /** Tie entries `from`..`to` to the change that appends them (queued_log_tie): how many were tied. */
  tie(from: number, to: number, row: string): Promise<number>;
}

/**
 * Append the hand-out's queued entries after the log the course holds now (hand-out-v3 §5). Idempotent and safe to
 * run from several places at once: entries tied to a change wait for it; the change's key names the entries and the
 * try, so two runs queue the same change; the change lands only on the log it was built from.
 */
export async function appendQueued(handoutId: string, deps: AppendDeps): Promise<"done" | "waiting" | "queued"> {
  await deps.settle();
  const { entries, attempts } = await deps.open();
  if (!entries.length) return "done";
  if (entries.some((e) => e.appendRow)) return "waiting";
  const parts = await deps.logParts();
  const lines = await deps.build(parts.map((p) => p.text).join(""), entries.map((e) => e.entry));
  const writes = appendToParts(parts, lines);
  const from = entries[0]!.seq, to = entries.at(-1)!.seq;
  const row = await deps.enqueue({
    idem: `log-append:${handoutId}:${from}-${to}:${attempts}`,
    files: writes.map((w) => ({ path: w.path, baseVersion: w.base, text: w.text })),
    summary: "Course records: decisions made in Alembic while the course was on a computer",
  });
  await deps.tie(from, to, row);
  return "queued";
}
