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
import { createHash, randomUUID } from "node:crypto";
import { canWritePath, fileKind, isPrivateFilesPath, isRecordsPath, isServerOnlyPath, licenceFileNames, profileFor, siteTypeKeyOf, unitPartForPath } from "@alembic/package-contract";
import { planCourseImport } from "./course-import";
import { pageName } from "./page-name";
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
  /** All files of a course together, unpacked (bring-in's limit): a larger course can't come back. */
  unpacked: 200 * 1024 * 1024,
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
/**
 * A file Alembic keeps for itself, never taken back from a computer (bring-in's rule), and the licence files, which
 * follow the course's licence setting (audit round 1, item 3).
 */
const alembicOwn = (p: string) => p === "alembic.json" || p === ".gitignore" || p.startsWith(".github/") || p.startsWith(".alembic/") || p.startsWith("private/sources/") || isPrivateFilesPath(p) || licenceFileNames().has(p);
/** Why a file is left out of what comes back (the private files stay in Alembic: they are never handed out). */
const ownWhy = (p: string, licenceFiles: ReadonlySet<string>) => isPrivateFilesPath(p)
  ? "private files stay in Alembic (add or replace them in the course's Private tab)"
  : licenceFiles.has(p) ? "follows the course's licence setting (change the licence in Alembic)" : "only Alembic changes this file";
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
 * A source pointer as the owner's folder holds it (blind round G9, H1): none for a removed source (or a pointer that
 * can't be read: fail closed), and without the account id of whoever added it unless that is the owner. The owner may
 * see every live pointer (access `source.see-pointer`); a removed source, or another person's account id, isn't
 * theirs to carry away. The owner's own pointers are kept as they are.
 */
function pointerForOwner(bytes: Uint8Array, ownerId: string | undefined): Uint8Array | null {
  let p: unknown;
  try { p = JSON.parse(dec.decode(bytes)); } catch { return null; }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const o = p as Record<string, unknown>;
  if (o["removedAt"] !== undefined && o["removedAt"] !== null) return null;
  if (ownerId !== undefined && o["uploader"] === ownerId) return bytes;
  const { uploader: _drop, ...rest } = o;
  return enc.encode(`${JSON.stringify(rest, null, 2)}\n`);
}

/**
 * The course folder of a hand-out: the course's files at the hand-out version, except GitHub's and Alembic's own
 * (`.github/`, `.alembic/`) and the template's server-only notes. Source pointers stay for the sources not removed
 * (co-authors' sources go only as pointers, without their account ids: `ownerId` is the owner handing it out);
 * records stay whole. The tags are those of the files as handed out.
 */
export function planBundle(tree: Iterable<{ path: string; bytes: Uint8Array }>, opts: { ownerId?: string } = {}): BundlePlan {
  const files = new Map<string, Uint8Array>();
  const tags: Record<string, string> = {};
  let bytes = 0;
  for (const f of [...tree].sort((a, b) => a.path.localeCompare(b.path))) {
    if (f.path.startsWith(".github/") || f.path.startsWith(".alembic/") || f.path === ".gitignore") continue;
    if (isServerOnlyPath(f.path) && !f.path.startsWith("private/sources/")) continue;
    // The private files (any kind, up to 95 MB each) stay in Alembic: never edited on a computer, never in the zip.
    if (isPrivateFilesPath(f.path)) continue;
    const kept = f.path.startsWith("private/sources/") ? (f.path.endsWith(".json") ? pointerForOwner(f.bytes, opts.ownerId) : null) : f.bytes;
    if (!kept) continue;
    files.set(f.path, kept);
    tags[f.path] = versionTag(f.path, kept);
    bytes += kept.length;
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

/** Said when a zip holds no course folder: one plain sentence, no file names. */
export const NO_COURSE_FOLDER = "This zip doesn't hold the course folder. Choose the zip you downloaded from Alembic, or zip the course folder itself, and bring it back again.";

/**
 * The course folder in a returned zip (names in one Unicode form): the zip's top when the course's own files are there
 * (the course folder zipped itself), else the one folder at the top that holds them, as when the download is sent
 * back as it was, the course folder beside the "– my sources" folder (blind round H2, U1). Other folders at the top
 * are left out (the sources stay as they are in Alembic). Null when no course folder is found, or more than one.
 */
export function courseFolderOf(files: ReadonlyMap<string, Uint8Array>): { files: Map<string, Uint8Array>; ignored: string[] } | null {
  const given = new Map<string, Uint8Array>();
  for (const [p, b] of files) given.set(p.normalize("NFC"), b);
  if (given.has("alembic.json") || given.has(HANDOUT_MARKER)) return { files: given, ignored: [] };
  const tops = new Set([...given.keys()].filter((p) => p.includes("/")).map((p) => p.split("/")[0]!));
  const courses = [...tops].filter((t) => given.has(`${t}/alembic.json`) || given.has(`${t}/${HANDOUT_MARKER}`));
  if (courses.length !== 1) return null;
  const top = `${courses[0]}/`;
  const out = new Map<string, Uint8Array>();
  for (const [p, b] of given) if (p.startsWith(top)) out.set(p.slice(top.length), b);
  return { files: out, ignored: [...tops].filter((t) => t !== courses[0]) };
}

/** Said when a folder's own records are damaged (blind round G9, H5): what's wrong is listed, then what to do. */
export const DAMAGED_RECORDS = "Some of the course's own records in this folder are damaged (cut short or unreadable), so it can't be brought back:";
export const DAMAGED_WHAT_TO_DO = "What to do: zip the folder again from an undamaged copy, or download the course again here and copy the pages you changed into it, then bring it back.";
const DAMAGED_MARKER = "The note that tells Alembic which hand-out this folder came from is damaged.";

/**
 * The folder's own records that are damaged (blind round G9, H5): the course's settings file present but not a
 * readable settings object (a title and a chapter list), and, on a normal return, a review-history record changed on
 * the computer that can't be read at all. Only whether a file can be read is looked at, never what it says.
 */
function damagedRecords(given: ReadonlyMap<string, Uint8Array>, tags: Readonly<Record<string, string>>, late: boolean): string[] {
  const out: string[] = [];
  const settings = given.get("alembic.json");
  if (settings) {
    let m: unknown = null;
    try { m = JSON.parse(dec.decode(settings)); } catch { /* cut short */ }
    const o = m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, unknown>) : null;
    if (!o || typeof o["title"] !== "string" || !Array.isArray(o["units"])) out.push("The course's settings file (its title and chapters) is cut short or damaged.");
  }
  if (!late) {
    let records = 0;
    for (const [p, b] of given) {
      if (!isRecordsPath(p) || !p.endsWith(".json") || tags[p] === versionTag(p, b)) continue;
      try { JSON.parse(dec.decode(b)); } catch { records++; }
    }
    if (records) out.push(records === 1 ? "A file of the course's review history is cut short or damaged." : `${records} files of the course's review history are cut short or damaged.`);
  }
  return out;
}

export function readHandoutMarker(files: ReadonlyMap<string, Uint8Array>): { course: string; handout: string; title?: string } | null {
  const b = files.get(HANDOUT_MARKER);
  if (!b) return null;
  try {
    const m = JSON.parse(dec.decode(b)) as { alembic?: unknown; course?: unknown; handout?: unknown; title?: unknown };
    return m.alembic === "handout" && typeof m.course === "string" && typeof m.handout === "string"
      ? { course: m.course, handout: m.handout, ...(typeof m.title === "string" && m.title.trim() ? { title: m.title.trim().slice(0, 200) } : {}) } : null;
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
  /** The returned records, private and public (path → text): the log's parts and every record, for Coursewerk's check. */
  returnedRecords: Map<string, string>;
  /** Parts of a listed chapter missing from the folder: kept (a chapter's parts go only with the chapter). */
  keptParts: string[];
  /** The course's settings file (chapters, title) was changed, removed or cut short on the computer: not brought back. */
  settingsChanged: boolean;
  /** The zip held the sources' folder beside the course folder (the download as it was): not brought back. */
  sourcesFolderIgnored: boolean;
}

export type HandBackPlanResult = { ok: true; plan: HandBackPlan } | { ok: false; message: string; problems: string[] };

export function planHandBack(i: {
  files: ReadonlyMap<string, Uint8Array>;
  packageId: string;
  /** The course's own chapters and title now (a folder's are never taken). */
  units: ReadonlyArray<{ slug: string; title: string }>;
  title: string;
  /** The course's own type (its settings' `type`; none: the default type). */
  type?: string | undefined;
  /** Each file's version at the hand-out. */
  tags: Readonly<Record<string, string>>;
  late: boolean;
}): HandBackPlanResult {
  // Names as a computer may spell them (macOS zips decomposed accents): compared in one form (audit item 13).
  const picked = courseFolderOf(i.files);
  if (!picked) return { ok: false, message: NO_COURSE_FOLDER, problems: [] };
  const given = picked.files;
  const damaged = [...(given.has(HANDOUT_MARKER) && !readHandoutMarker(given) ? [DAMAGED_MARKER] : []), ...damagedRecords(given, i.tags, i.late)];
  if (damaged.length) return { ok: false, message: DAMAGED_RECORDS, problems: [...damaged, DAMAGED_WHAT_TO_DO] };
  const host = given.get(COURSEWERK_HOST);
  if (host) {
    let state: unknown = null;
    try { state = (JSON.parse(dec.decode(host)) as { state?: unknown }).state; } catch { /* unreadable: treated as not handed back */ }
    if (state !== "handed-back") {
      return { ok: false, message: "Coursewerk hasn't packed this folder for Alembic yet:", problems: ["Ask Coursewerk to hand the course back (its hand-back step), then zip the folder again."] };
    }
  }
  // Every file checked as a write, with the course's own chapters (bring-in's checks; records up to 16 MB).
  const files = new Map<string, Uint8Array>();
  for (const [p, b] of given) if (p !== "alembic.json" && p !== "SHA256SUMS") files.set(p, b);
  files.set("alembic.json", enc.encode(JSON.stringify({ title: i.title, units: i.units, ...(i.type ? { type: i.type } : {}) })));
  const planned = planCourseImport({ files, sums: null, packageId: i.packageId, title: i.title, ready: [], largeRecords: true });
  if (!planned.ok) return { ok: false, message: "The folder can't be brought back:", problems: planned.problems };
  const { plan } = planned;
  // The course's own type (planCourseImport refused one this Alembic doesn't carry).
  const profile = profileFor(plan.manifest);
  const licenceFiles = licenceFileNames(siteTypeKeyOf(plan.manifest));

  const changes: HandBackChange[] = [];
  const leftOut = plan.leftOut.filter((x) => !hidden(x.path) && !(alembicOwn(x.path) && i.tags[x.path] === (given.get(x.path) ? versionTag(x.path, given.get(x.path)!) : undefined)));
  let unchanged = 0, recordsIgnored = 0;
  const returnedRecords = new Map<string, string>();
  const ownerMay = (p: string) => { try { return canWritePath("owner", p); } catch { return false; } };
  for (const f of plan.files) {
    if (f.path === "alembic.json") continue;
    const records = isRecordsPath(f.path);
    if (records && i.late) { recordsIgnored++; continue; }
    const bytes = "text" in f ? enc.encode(f.text) : f.bytes;
    if (records && "text" in f) returnedRecords.set(f.path, f.text);
    const was = i.tags[f.path];
    const now = versionTag(f.path, bytes);
    if (was === now) { unchanged++; continue; }
    // Only what the owner could change in Alembic (records are Coursewerk's, checked by its own check).
    if (alembicOwn(f.path) || (!records && !ownerMay(f.path))) {
      leftOut.push({ path: f.path, why: ownWhy(f.path, licenceFiles) });
      continue;
    }
    const kind = was ? "change" : "add";
    if ("text" in f && isText(f.path)) changes.push({ path: f.path, kind, text: f.text, baseVersion: was?.startsWith("t:") ? was.slice(2) : null });
    else changes.push({ path: f.path, kind, bytes, baseBlob: was?.startsWith("b:") ? was.slice(2) : null });
  }

  // What was handed out and isn't in the folder at all (a file left out for a reason is not "removed").
  const keptRecords: string[] = [];
  const keptPictures: string[] = [];
  const keptParts: string[] = [];
  const problems: string[] = [];
  const listed = new Set(i.units.map((u) => u.slug));
  let contentOut = 0, removed = 0;
  for (const [path, was] of Object.entries(i.tags)) {
    if (alembicOwn(path) || hidden(path) || isServerOnlyPath(path)) continue;
    const records = isRecordsPath(path);
    if (!records) contentOut++;
    if (given.has(path.normalize("NFC"))) continue;
    if (records) {
      if (i.late) continue;
      if (isLogPart(path)) problems.push("Part of the course's review history is missing from the folder.");
      else keptRecords.push(path);
      continue;
    }
    if (!was.startsWith("t:")) { keptPictures.push(path); continue; }
    const part = unitPartForPath(path, profile);
    if (part && listed.has(part.slug)) { keptParts.push(path); continue; }
    if (!ownerMay(path)) continue;
    removed++;
    changes.push({ path, kind: "delete", text: null, baseVersion: was.slice(2) });
  }
  if (problems.length) return { ok: false, message: "The course's review history is incomplete in this folder:", problems: [...new Set(problems)] };
  const gone = removed + keptPictures.length + keptParts.length;
  if (contentOut >= HANDOUT_LIMITS.wrongFolderMin && gone * 2 > contentOut) {
    return { ok: false, message: "This zip is missing most of the course:", problems: [`${gone} of the ${contentOut} files handed out aren't in it. Zip the whole course folder (the one with the chapters' folders in it) and bring it back again.`] };
  }
  const settingsWas = i.tags["alembic.json"], settingsNow = given.get("alembic.json");
  const settingsChanged = settingsWas !== undefined && (settingsNow === undefined || versionTag("alembic.json", settingsNow) !== settingsWas);
  return { ok: true, plan: { changes: changes.sort((a, b) => a.path.localeCompare(b.path)), unchanged, leftOut, keptRecords: keptRecords.sort(), keptPictures: keptPictures.sort(), keptParts: keptParts.sort(), settingsChanged, sourcesFolderIgnored: picked.ignored.length > 0, recordsIgnored, returnedRecords } };
}

/**
 * The changes as queued system changes of at most `max` bytes of text each: content first, records after it, the log's
 * parts last and always together; a file larger than `max` alone.
 */
export function batchChanges(files: readonly RowFile[], max: number = HANDOUT_LIMITS.batchBytes): RowFile[][] {
  const size = (f: RowFile) => (f.text?.length ?? 0) + 200;
  const groups = new Map<string, RowFile[]>();
  const order = (p: string) => (isLogPart(p) ? `private/coursewerk/LOG ${String(partNo(p)).padStart(6, "0")}` : p);
  for (const f of [...files].sort((a, b) => Number(isRecordsPath(a.path)) - Number(isRecordsPath(b.path)) || order(a.path).localeCompare(order(b.path)))) {
    const key = isLogPart(f.path) ? "private/coursewerk/LOG*" : f.path;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  // Content, then the other records, then the log: a stop part-way never leaves a log naming records that didn't land.
  const rank = (p: string) => (isLogPart(p) ? 2 : isRecordsPath(p) ? 1 : 0);
  const ordered = [...groups.entries()].sort(([a, x], [b, y]) => rank(x[0]!.path) - rank(y[0]!.path) || a.localeCompare(b));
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

/** "Ana's computer" (or "the computer"): where a returned version came from. */
export function computerOf(name: string | null): string {
  const who = name?.trim().replace(/\s+/g, " ").slice(0, 80);
  return who ? `${who}’s computer` : "the computer";
}

/**
 * A stored text that names the owner's computer ("Ana’s computer"), said to whoever reads it: "your computer" to the
 * owner, the owner's name to everyone else (decided at display time; the item's payload carries both).
 */
export function computerForViewer(text: string, payload: { computer?: unknown; computerOwner?: unknown } | null | undefined, viewerId: string | null | undefined): string {
  const phrase = typeof payload?.computer === "string" ? payload.computer : null;
  if (!phrase || !viewerId || payload?.computerOwner !== viewerId) return text;
  return text.split(phrase).join("your computer");
}

/** History's line when the computer's version of a page was kept aside (the page shows the version from Alembic). */
export function keptSummaryFor(name: string | null): string {
  return `The version from ${computerOf(name)} is kept beside this one: choose in Needs you`;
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
  course(): Promise<{ units: Array<{ slug: string; title: string }>; title: string; type?: string | undefined }>;
  /** Claim the bundle (handback_begin): a repeat answers with the first one's row; `attempt` numbers each check. */
  begin(handoutId: string, bundleSha: string): Promise<{ id: string; status: string; late: boolean; repeat: boolean; result?: unknown; at?: string; attempt?: number }>;
  /** The decision log as it was handed out (its parts joined, read by blob id). */
  earlierLog(h: HandoutRow): Promise<string>;
  /** Coursewerk's chain check (from its pinned release), given the returned private records. */
  chainCheck(returnedRecords: ReadonlyMap<string, string>, earlier: string): Promise<ChainCheck>;
  /** A changed picture into the course's store (the upload path's checks and ledger). */
  storeFigure(path: string, bytes: Uint8Array): Promise<{ sha: string; size: number }>;
  /** Remember a text version at the hand-out commit (the committer's merge base). */
  rememberBase(versions: Array<{ path: string; version: string }>, commit: string): Promise<void>;
  /** Queue one system change (idempotent by key). `keptSummary`: History's line when the computer's version is kept aside. */
  enqueue(i: { idem: string; files: RowFile[]; summary: string; keptSummary?: string; fromComputer?: string; dependsOn: string | null }): Promise<string>;
  /** The files changed in Alembic since the hand-out (null when that can't be told cheaply): "changed in both places". */
  changedSince?(h: HandoutRow): Promise<ReadonlySet<string> | null>;
  /** The return now lands; false when it was stopped meanwhile (taken back): what it queued is then stopped too. */
  staged(id: string, rows: string[], result: Record<string, unknown>, attempt?: number): Promise<boolean | void>;
  /** `attempt`: only that attempt is refused (a replaced one stops only its own changes). */
  refuse(id: string, status: "refused" | "failed", message: string, problems: string[] | null, attempt?: number): Promise<void>;
  /** Still staging (pictures uploading, changes queueing): keeps the attempt from being taken for abandoned. */
  touch?(id: string, attempt: number): Promise<void>;
  /** A late return: offer the assistant's check of the pages that came in (Needs you). */
  lateReview?(paths: string[]): Promise<void>;
  /** The status of this bundle if it was brought back before (the summary says so first). */
  known?(handoutId: string, bundleSha: string): Promise<string | null>;
}

export type HandBackOutcome =
  | { ok: true; handbackId: string; repeat: boolean; status: string; late: boolean; result: Record<string, unknown> }
  | { ok: false; message: string; problems: string[]; handbackId?: string };

export type HandBackStage = "checking" | "records" | "saving";

const REVIEW_RECORD = /\/verification\/|verification record|binds review|prompt part|problems with the review records/i;
export const REVIEW_RECORD_MISSING = "A review record that the course's review history lists is missing from the folder. Bring back the whole course folder, with every review record it was handed out with, and try again.";
export const REVIEW_RECORD_CHANGED = "A review record was changed or added by hand on the computer. Review records can't be edited: put back the ones the folder was handed out with (or undo the edit), then bring the folder back again.";

/**
 * Coursewerk's problems as a few plain outcomes (audit item 15): the owner never reads a record file's name or a hash.
 * The originals are kept with the return for diagnosis.
 */
export function plainChainProblems(raw: readonly string[]): string[] {
  const out = new Set<string>();
  for (const p of raw) {
    // The review records the log binds (Coursewerk's `--records`, FC-16 O5): what's wrong, and what to do.
    if (REVIEW_RECORD.test(p)) out.add(/is missing\b/i.test(p) ? REVIEW_RECORD_MISSING : REVIEW_RECORD_CHANGED);
    else if (/lost \d+ record|is missing|holds no records|no decision log|gaps|cannot be read/i.test(p)) out.add("Part of the course's review history is missing from the folder.");
    else if (/differs|rewritten|prefix|link|hash|edited|sequence|reordered|inserted|deleted/i.test(p)) out.add("The course's review history was changed on the computer, not only added to.");
    else out.add("The course's review history doesn't check out.");
  }
  return [...out];
}

function findHandout(input: { packageId: string; files: ReadonlyMap<string, Uint8Array> }, all: HandoutRow[]): HandoutRow | { message: string; problems: string[] } {
  const folder = courseFolderOf(input.files)?.files ?? input.files;
  const marker = readHandoutMarker(folder);
  // A damaged note is never read as "no note" (which would take the course's latest hand-out): G9, H5.
  if (!marker && folder.has(HANDOUT_MARKER)) return { message: DAMAGED_RECORDS, problems: [DAMAGED_MARKER, DAMAGED_WHAT_TO_DO] };
  if (marker && marker.course !== input.packageId) return { message: marker.title ? `This is the folder of another course, “${marker.title}”.` : "This is the folder of another course.", problems: ["Bring it back on that course's page."] };
  const h = marker ? all.find((x) => x.id === marker.handout) : all[0];
  if (!h) return { message: all.length ? "This folder is from a hand-out this course no longer knows." : "This course hasn't been handed to a computer.", problems: [] };
  return h;
}

type Checked = { ok: true; plan: HandBackPlan; units: ReadonlyArray<{ slug: string; title: string }> } | { ok: false; status: "refused" | "failed"; message: string; problems: string[]; raw?: string[] };

/** The folder checked as a return of `h` (every file; the records with Coursewerk's check on a normal return). */
async function checkBundle(input: { packageId: string; files: ReadonlyMap<string, Uint8Array> }, h: HandoutRow, late: boolean, deps: HandBackDeps, stage: (s: HandBackStage) => void): Promise<Checked> {
  const course = await deps.course();
  const planned = planHandBack({ files: input.files, packageId: input.packageId, units: course.units, title: course.title, type: course.type, tags: h.tags, late });
  if (!planned.ok) return { ok: false, status: "refused", message: planned.message, problems: planned.problems };
  const { plan } = planned;
  const units = course.units;
  if (late) return { ok: true, plan, units };
  // A course with no decision log, handed out and brought back without one, has no chain to continue (audit item 1).
  if (!h.logParts.length && !logPartsIn(plan.returnedRecords.keys()).length) return { ok: true, plan, units };
  stage("records");
  let check: ChainCheck;
  try {
    // No log handed out: the returned one continues an empty log (Coursewerk accepts that).
    check = await deps.chainCheck(plan.returnedRecords, h.logParts.length ? await deps.earlierLog(h) : "");
  } catch (e) {
    if (e instanceof ReleaseUnavailable) return { ok: false, status: "failed", message: "The course's review history can't be checked right now. Try again in a few minutes.", problems: [] };
    throw e;
  }
  if (!check.ok) return { ok: false, status: "refused", message: "The course's review history was changed on the computer in a way that can't come back:", problems: plainChainProblems(check.problems), raw: check.problems };
  return { ok: true, plan, units };
}

/**
 * What a return brings, for the owner: counts, and each page by its title (never a file's path), flagged when it was
 * also changed in Alembic since the hand-out ("will need your choice" if the two changes meet).
 */
function summaryOf(plan: HandBackPlan, units: ReadonlyArray<{ slug: string; title: string }>, both: ReadonlySet<string> | null, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const count = (kind: string) => plan.changes.filter((c) => c.kind === kind && !isRecordsPath(c.path)).length;
  const pages = plan.changes.filter((c) => !isRecordsPath(c.path)).map((c) => ({ title: pageName(c.path, units), path: c.path, kind: c.kind, both: !!both?.has(c.path) }));
  return {
    changed: count("change"), added: count("add"), removed: count("delete"), unchanged: plan.unchanged,
    records: plan.changes.filter((c) => isRecordsPath(c.path)).length, recordsIgnored: plan.recordsIgnored,
    keptRecords: plan.keptRecords.length, keptPictures: plan.keptPictures.length,
    keptParts: plan.keptParts.slice(0, 100).map((p) => pageName(p, units)),
    pages: pages.slice(0, 500), bothCount: pages.filter((p) => p.both).length, settingsChanged: plan.settingsChanged, sourcesFolderIgnored: plan.sourcesFolderIgnored,
    leftOut: plan.leftOut.slice(0, 100), leftOutText: plainLeftOut(plan.leftOut, units).slice(0, 100), leftOutCount: plan.leftOut.length, ...extra,
  };
}

/**
 * What was left out, in plain sentences, never a file's path (blind round H2, U4): pages of a chapter the course
 * doesn't have are told together per chapter, with what to do; anything else by its name and why.
 */
export function plainLeftOut(left: ReadonlyArray<{ path: string; why: string }>, units: ReadonlyArray<{ slug: string; title: string }>): string[] {
  const out: string[] = [];
  const byChapter = new Map<string, number>();
  for (const x of left) {
    const ch = /belongs to a chapter "([^"]+)"/.exec(x.why)?.[1];
    if (ch) { byChapter.set(ch, (byChapter.get(ch) ?? 0) + 1); continue; }
    const name = x.path.split("/").pop() ?? x.path;
    const title = /\.md$/i.test(name) ? pageName(x.path, units) : name;
    out.push(`“${title}” was left out: ${x.why.replace(/^this file /, "it ")}.`);
  }
  for (const [ch, n] of byChapter) {
    // The chapter as the folder names it, in words ("chapter-nine" → "chapter nine"); never a file's name or path.
    const words = ch.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    const called = words ? ` called “${words}”` : "";
    out.unshift(`${n === 1 ? "A page" : `${n} pages`} for a chapter${called} that this course doesn't have ${n === 1 ? "was" : "were"} left out: add the chapter in Alembic first, then bring it back.`);
  }
  return out;
}

async function bothPlaces(deps: HandBackDeps, h: HandoutRow): Promise<ReadonlySet<string> | null> {
  if (!deps.changedSince) return null;
  try { return await deps.changedSince(h); } catch { return null; }
}

export type HandBackPreview =
  | { ok: true; late: boolean; repeat: boolean; summary: Record<string, unknown> }
  | { ok: false; message: string; problems: string[] };

/**
 * What bringing the folder back would do, before anything changes (the summary the owner confirms with one click):
 * the same checks as the return, nothing claimed, nothing queued.
 */
export async function previewHandBack(input: { packageId: string; files: ReadonlyMap<string, Uint8Array>; bundleSha: string }, deps: HandBackDeps, stage: (s: HandBackStage) => void = () => {}): Promise<HandBackPreview> {
  stage("checking");
  const h = findHandout(input, await deps.handouts());
  if ("message" in h) return { ok: false, ...h };
  const before = deps.known ? await deps.known(h.id, input.bundleSha) : null;
  if (before === "done") return { ok: true, late: false, repeat: true, summary: {} };
  const late = h.state === "back" || h.state === "taken-back";
  const c = await checkBundle(input, h, late, deps, stage);
  if (!c.ok) return { ok: false, message: c.message, problems: c.problems.slice(0, 100) };
  return { ok: true, late, repeat: false, summary: summaryOf(c.plan, c.units, await bothPlaces(deps, h)) };
}

export async function runHandBack(
  input: { packageId: string; files: ReadonlyMap<string, Uint8Array>; bundleSha: string; personName: string | null },
  deps: HandBackDeps,
  stage: (s: HandBackStage) => void = () => {},
): Promise<HandBackOutcome> {
  stage("checking");
  const h = findHandout(input, await deps.handouts());
  if ("message" in h) return { ok: false, ...h };

  const claim = await deps.begin(h.id, input.bundleSha);
  if (claim.repeat && claim.status === "checking") return { ok: false, message: "This zip is still being checked from your last try. Wait a minute, then reload the page.", problems: [], handbackId: claim.id };
  if (claim.repeat) return { ok: true, handbackId: claim.id, repeat: true, status: claim.status, late: claim.late, result: (claim.result as Record<string, unknown> | null) ?? {} };
  const id = claim.id, late = claim.late;
  // Each check is its own attempt: its changes get keys of their own, so a refused attempt's rows are never reused (item 2).
  const attempt = claim.attempt ?? randomUUID().slice(0, 8);
  const n = typeof claim.attempt === "number" ? claim.attempt : undefined;
  const touch = async () => { if (n !== undefined && deps.touch) await deps.touch(id, n); };
  const refuse = async (status: "refused" | "failed", message: string, problems: string[], raw?: string[]): Promise<HandBackOutcome> => {
    await deps.refuse(id, status, `${message}${problems.length ? ` ${problems.slice(0, 3).join(" ")}` : ""}`, (raw ?? problems).length ? (raw ?? problems).slice(0, 100) : null, n);
    return { ok: false, message, problems: problems.slice(0, 100), handbackId: id };
  };
  try {
    const c = await checkBundle(input, h, late, deps, stage);
    if (!c.ok) return await refuse(c.status, c.message, c.problems, c.raw);
    const { plan } = c;

    stage("saving");
    const rows: RowFile[] = [];
    const bases: Array<{ path: string; version: string }> = [];
    for (const ch of plan.changes) {
      if (ch.bytes) {
        const stored = await deps.storeFigure(ch.path, ch.bytes);
        rows.push({ path: ch.path, baseVersion: null, text: null, blob: stored, baseBlob: ch.baseBlob ?? null });
        await touch();
      } else {
        if (ch.baseVersion) bases.push({ path: ch.path, version: ch.baseVersion });
        rows.push({ path: ch.path, baseVersion: ch.baseVersion ?? null, text: ch.text ?? null });
      }
    }
    if (bases.length) await deps.rememberBase(bases, h.head);
    const summary = handBackSummary(input.personName, late);
    const batches = batchChanges(rows);
    const queued: string[] = [];
    for (const [k, batch] of batches.entries()) {
      const part = batches.length > 1 ? ` (part ${k + 1} of ${batches.length})` : "";
      queued.push(await deps.enqueue({ idem: `handback:${id}:${attempt}:${k}`, files: batch, summary: `${summary}${part}`, keptSummary: keptSummaryFor(input.personName), fromComputer: computerOf(input.personName), dependsOn: queued.at(-1) ?? null }));
      await touch();
    }
    const result = summaryOf(plan, c.units, null, { parts: queued.length });
    if ((await deps.staged(id, queued, result, n)) === false) {
      return { ok: false, message: "The course was taken back while it was coming in, so nothing more came in.", problems: [], handbackId: id };
    }
    if (late && deps.lateReview) {
      const pages = plan.changes.filter((ch) => !isRecordsPath(ch.path) && ch.kind !== "delete").map((ch) => ch.path);
      if (pages.length) await deps.lateReview(pages).catch(() => {});
    }
    return { ok: true, handbackId: id, repeat: false, status: "landing", late, result };
  } catch (e) {
    await deps.refuse(id, "failed", "Something went wrong while bringing it back. Drop the same zip again.", null, n).catch(() => {});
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
  /** Set aside an entry Coursewerk won't write (kept with its reason, never appended, blocking nothing). */
  setAside?(seq: number, reason: string): Promise<void>;
  /** Tie entries `from`..`to` to the change that appends them (queued_log_tie): how many were tied. */
  tie(from: number, to: number, row: string): Promise<number>;
}

/**
 * Append the hand-out's queued entries after the log the course holds now (hand-out-v3 §5). Idempotent and safe to
 * run from several places at once: entries tied to a change wait for it; the change's key names the entries and the
 * try, so two runs queue the same change; the change lands only on the log it was built from.
 */
export async function appendQueued(handoutId: string, deps: AppendDeps, retried = false): Promise<"done" | "waiting" | "queued"> {
  await deps.settle();
  const { entries, attempts } = await deps.open();
  if (!entries.length) return "done";
  if (entries.some((e) => e.appendRow)) return "waiting";
  const parts = await deps.logParts();
  const log = parts.map((p) => p.text).join("");
  let lines: string[];
  try {
    lines = await deps.build(log, entries.map((e) => e.entry));
  } catch (e) {
    if (e instanceof ReleaseUnavailable || !deps.setAside || retried) throw e;
    // One of them Coursewerk won't write: find it, one by one, and set it aside (kept with Coursewerk's reason, never
    // appended), so it never blocks the rest or a later hand-out (audit round 2). Then the rest, in their order.
    let probe = log;
    for (const q of entries) {
      try {
        const [line] = await deps.build(probe, [q.entry]);
        probe += line!;
      } catch (err) {
        if (err instanceof ReleaseUnavailable) throw err;
        await deps.setAside(q.seq, (err as Error).message);
      }
    }
    return appendQueued(handoutId, deps, true);
  }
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
