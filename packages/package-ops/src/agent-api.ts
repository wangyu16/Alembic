/**
 * The agent endpoints' pure part (agent-runtime-v3 §4, §11, §14, §15): reading a hand-in, a question digest and an
 * event, with every list bounded and every path checked. No IO. The routes (apps/web /api/agent/*) add the token,
 * the registry and the queue.
 *
 * A hand-in (`POST /api/agent/changesets`):
 *   { changesetId, dependsOn?, files?: [{ path, baseVersion, text } | { path, baseVersion, text: null }
 *                                       | { path, movedFrom, baseVersion }],
 *     appends?: [{ path, baseVersion, append }],   // `.jsonl` records only: text added at the end, never combined
 *     courseOps?: [<course operation>],             // proposals for the owner or deputy, never writes
 *     digest?: { questions: [{ id, text, choices?, recommended?, detail?, refs?, words?, wordsSuggested?,
 *                              group?: { v: 1, places: [{ id, text, detail?, ref? }], more, fallback? } }] } }
 * A grouped question (family FC-16 v1 §3): one finding in many places, one question; its choices apply to every place
 * (`more` counts places not listed). A `group` whose `v` isn't 1 is dropped (the question stays); a malformed v1 group
 * refuses the hand-in. Unknown question, group and place fields are dropped.
 * A figure: { path, encoding: "base64", content, baseBlob? } — the upload checks apply (agent-runtime §11.1).
 */
import { can, canWritePath, isRecordsPath, normalizePath, repoForPath, type Role } from "@alembic/package-contract";
import { parseCourseOp, TERM_OPS, type CourseOp } from "./course-ops";
import type { RowFile } from "./course-committer";

/**
 * The hand-in's write rule (one rule for every place that asks it: the hand-in, the draft's fold, Keep, the tray and
 * the diff; phase 4 attack round H1): the agent may write a path its asker's rights allow (`canWritePath("agent", …)`,
 * capped by the invoker), or a Coursewerk records path, which no person's right covers (records arrive only through
 * the type package's tools, through the hand-in; the committer checks them again). A path no place of the course holds
 * is simply not writable (never an exception).
 */
export function agentMayWrite(path: string, invoker: Role): boolean {
  try { return isRecordsPath(path) || canWritePath("agent", path, { invoker }); } catch { return false; }
}

/**
 * Whether the person may be shown a drafted path (the tray, its diff): what the hand-in rule lets the assistant write
 * for them, and a private path (records under private/ too) only while they hold `edit.private` (§6, §7.1).
 */
export function draftPathShown(path: string, role: Role): boolean {
  if (!agentMayWrite(path, role)) return false;
  try { return repoForPath(path) !== "private" || can(role, "edit.private"); } catch { return false; }
}

export const HANDIN_LIMITS = {
  /** Files that aren't records, per changeset (§12 M6, §15 M1). */
  contentFiles: 50,
  /** Record entries per changeset. */
  recordFiles: 200,
  /** Text per file. */
  fileBytes: 4 * 1024 * 1024,
  /** Record text in one hand-in (§15 M2). */
  recordBytes: 4 * 1024 * 1024,
  /** Figures (non-text files) per hand-in, decoded: each as an upload, all together (§11.1, §12 M6). */
  figureBytes: 4 * 1024 * 1024,
  figuresTotalBytes: 40 * 1024 * 1024,
  courseOps: 10,
  /** Questions in a digest; one open digest per person (§14.1, §15 M5), so this is also the open-question cap. */
  questions: 20,
  questionText: 500,
  /** More text under a question (evidence, a short diff), and the course pages it links to. */
  questionDetail: 2000,
  questionRefs: 10,
  choices: 6,
  choiceText: 120,
  /** A grouped question (family FC-16 v1 §3): listed places, and each place's text and detail. */
  groupPlaces: 25,
  placeText: 500,
  placeDetail: 1000,
  /** Open question items per invoker per course (§14.1, §15 M5). */
  openQuestions: 20,
  /** Open proposals (course operations awaiting a lead) per job. */
  openProposals: 20,
  /** Hand-ins per job per hour. */
  handInsPerHour: 120,
  /** Records commits and bytes per job per hour (§14.5). */
  recordHandInsPerHour: 30,
  recordBytesPerHour: 20 * 1024 * 1024,
  /** Public records in total (§14, "public records"), and all records of a site (§13). */
  publicRecordBytes: 1024 * 1024,
  siteRecordBytes: 200 * 1024 * 1024, // owner 2026-11-07 (was 100 MB, 50 MB before 2026-11-01): General Chemistry's review records
} as const;

/**
 * One question of the assistant's digest (§14.1, §22). Alembic shows it and returns the answer; it interprets none of
 * it. `detail`: more text (evidence, a short diff); `refs`: course pages it concerns (links); `words`: ask for the
 * person's own words ("required": no answer without them), `wordsSuggested` prefilled for them to keep or change.
 */
export interface DigestQuestion { id: string; text: string; choices?: string[]; recommended?: string; detail?: string; refs?: string[]; words?: "required" | "optional"; wordsSuggested?: string; group?: DigestGroup }

/**
 * A grouped question's places (family FC-16 v1 §3): the question's choices apply to every place, the `more` unlisted
 * ones included; the answer may name exceptions for listed places only.
 */
export interface DigestGroup { v: 1; places: DigestPlace[]; more: number; fallback?: string }
export interface DigestPlace { id: string; text: string; detail?: string; ref?: string }

export interface HandIn {
  changesetId: string;
  dependsOn: string | null;
  files: RowFile[];
  /** Figures, stored through the upload checks before the change is queued (§11.1). */
  figures: Array<{ path: string; bytes: Uint8Array; baseBlob: string | null }>;
  appends: Array<{ path: string; baseVersion: string; append: string }>;
  courseOps: CourseOp[];
  questions: DigestQuestion[];
  recordBytes: number;
}

const CHANGESET_ID = /^[A-Za-z0-9_-]{8,64}$/;
const VERSION = /^[0-9a-f]{64}$/;
const QID = /^[A-Za-z0-9_.-]{1,64}$/;
const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** One printable line (questions and choices reach a person's screen as plain text). */
const oneLine = (s: string) => !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s);

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * Read a hand-in for `invoker` (already capped by the job's rights cap). Paths are normalised and checked as the
 * agent's writes (records: only through the hand-in, never by a person's right).
 */
export function parseHandIn(body: unknown, invoker: Role): ParseResult<HandIn> {
  if (!isObj(body)) return { ok: false, reason: "the hand-in must be a JSON object" };
  const changesetId = body["changesetId"];
  if (typeof changesetId !== "string" || !CHANGESET_ID.test(changesetId)) return { ok: false, reason: "changesetId: 8–64 letters, digits, - or _" };
  const dependsOn = body["dependsOn"] ?? null;
  if (dependsOn !== null && (typeof dependsOn !== "string" || !CHANGESET_ID.test(dependsOn) || dependsOn === changesetId)) return { ok: false, reason: "dependsOn: another changesetId" };

  const seen = new Set<string>();
  const path = (raw: unknown, what: string): string | { error: string } => {
    if (typeof raw !== "string") return { error: `${what}: a path` };
    let p: string;
    try { p = normalizePath(raw); } catch { return { error: `${what}: not a path Alembic accepts` }; }
    if (p !== raw) return { error: `${what}: write the path in its plain form (${p})` };
    return p;
  };
  // A path no place of the course holds is simply not writable (never an exception: L1 of the C4 attack round).
  const writable = (p: string) => agentMayWrite(p, invoker);

  const files: RowFile[] = [];
  const figures: HandIn["figures"] = [];
  let content = 0, records = 0, recordBytes = 0, figureBytes = 0;
  const rawFiles = body["files"] ?? [];
  if (!Array.isArray(rawFiles)) return { ok: false, reason: "files: a list" };
  for (const [k, f] of rawFiles.entries()) {
    if (!isObj(f)) return { ok: false, reason: `files[${k}]: an object` };
    const p = path(f["path"], `files[${k}].path`);
    if (typeof p !== "string") return { ok: false, reason: p.error };
    if (seen.has(p)) return { ok: false, reason: `${p}: appears twice` };
    seen.add(p);
    if (!writable(p)) return { ok: false, reason: `${p}: the assistant may not change this file` };
    const base = f["baseVersion"] ?? null;
    if (base !== null && (typeof base !== "string" || !VERSION.test(base))) return { ok: false, reason: `${p}: baseVersion is the sha256 of the text read, or null for a new file` };
    if (f["encoding"] === "base64") {
      // A figure: a non-text file, stored through the upload checks before anything is queued (§11.1).
      if (isRecordsPath(p)) return { ok: false, reason: `${p}: records are text` };
      const raw = f["content"];
      if (typeof raw !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw) || raw.length % 4 !== 0) return { ok: false, reason: `${p}: content is base64` };
      const bytes = new Uint8Array(Buffer.from(raw, "base64"));
      if (!bytes.length) return { ok: false, reason: `${p}: the file is empty` };
      if (bytes.length > HANDIN_LIMITS.figureBytes) return { ok: false, reason: `${p}: larger than 4 MB` };
      figureBytes += bytes.length;
      if (figureBytes > HANDIN_LIMITS.figuresTotalBytes) return { ok: false, reason: "at most 40 MB of figures per hand-in" };
      const bb = f["baseBlob"] ?? null;
      if (bb !== null && (typeof bb !== "string" || !/^[0-9a-f]{40}$/.test(bb))) return { ok: false, reason: `${p}: baseBlob is the id of the file it replaces` };
      figures.push({ path: p, bytes, baseBlob: bb as string | null });
      content++;
      continue;
    }
    if ("movedFrom" in f) {
      const from = path(f["movedFrom"], `files[${k}].movedFrom`);
      if (typeof from !== "string") return { ok: false, reason: from.error };
      if (isRecordsPath(p) || isRecordsPath(from)) return { ok: false, reason: `${p}: records are never moved` };
      if (!writable(from)) return { ok: false, reason: `${from}: the assistant may not move this file` };
      if (seen.has(from)) return { ok: false, reason: `${from}: appears twice` };
      seen.add(from);
      files.push({ path: p, baseVersion: null, text: null, movedFrom: from, baseBlob: null });
    } else {
      const text = f["text"];
      if (text !== null && typeof text !== "string") return { ok: false, reason: `${p}: text is a string, or null to delete` };
      if (typeof text === "string" && bytes(text) > HANDIN_LIMITS.fileBytes) return { ok: false, reason: `${p}: larger than 4 MB` };
      if (text === null && isRecordsPath(p)) return { ok: false, reason: `${p}: records are never deleted` };
      if (text === null && base === null) return { ok: false, reason: `${p}: a delete needs the version that was read` };
      files.push({ path: p, baseVersion: base as string | null, text: text as string | null });
    }
    if (isRecordsPath(p)) { records++; recordBytes += typeof f["text"] === "string" ? bytes(f["text"] as string) : 0; } else content++;
  }

  const appends: HandIn["appends"] = [];
  const rawAppends = body["appends"] ?? [];
  if (!Array.isArray(rawAppends)) return { ok: false, reason: "appends: a list" };
  for (const [k, a] of rawAppends.entries()) {
    if (!isObj(a)) return { ok: false, reason: `appends[${k}]: an object` };
    const p = path(a["path"], `appends[${k}].path`);
    if (typeof p !== "string") return { ok: false, reason: p.error };
    if (!isRecordsPath(p) || !/\.jsonl$/i.test(p)) return { ok: false, reason: `${p}: only .jsonl records are appended to` };
    if (seen.has(p)) return { ok: false, reason: `${p}: appears twice` };
    seen.add(p);
    const base = a["baseVersion"];
    if (typeof base !== "string" || !VERSION.test(base)) return { ok: false, reason: `${p}: baseVersion is the sha256 of the log read` };
    const text = a["append"];
    if (typeof text !== "string" || text === "") return { ok: false, reason: `${p}: append is the text to add` };
    records++;
    recordBytes += bytes(text);
    appends.push({ path: p, baseVersion: base, append: text });
  }
  if (content > HANDIN_LIMITS.contentFiles) return { ok: false, reason: `at most ${HANDIN_LIMITS.contentFiles} files that aren't records per hand-in` };
  if (records > HANDIN_LIMITS.recordFiles) return { ok: false, reason: `at most ${HANDIN_LIMITS.recordFiles} records per hand-in` };
  if (recordBytes > HANDIN_LIMITS.recordBytes) return { ok: false, reason: "at most 4 MB of record text per hand-in" };

  const courseOps: CourseOp[] = [];
  const rawOps = body["courseOps"] ?? [];
  if (!Array.isArray(rawOps) || rawOps.length > HANDIN_LIMITS.courseOps) return { ok: false, reason: `courseOps: a list of at most ${HANDIN_LIMITS.courseOps}` };
  for (const [k, o] of rawOps.entries()) {
    const op = parseCourseOp(o);
    if (!op) return { ok: false, reason: `courseOps[${k}]: not a course operation` };
    // A course's themes are chosen by the owner or deputy in Course options, from the themes the editors have.
    if (op.op === "applyTheme") return { ok: false, reason: `courseOps[${k}]: the course's themes are chosen in Course options` };
    // So is the website's front page (owner 2026-11-28: Course options → Front page).
    if (op.op === "setFrontPage") return { ok: false, reason: `courseOps[${k}]: the website's front page is chosen in Course options` };
    // The course's own pages (owner 2026-12-06) are added, renamed, ordered and removed by the owner or deputy in Course.
    if (op.op.endsWith("CoursePage")) return { ok: false, reason: `courseOps[${k}]: the course's own pages are changed in Course` };
    // This semester (course-map-v3 V5, §5): the assistant never starts a term, never switches a term item on, never moves
    // a term to Private; the owner or deputy does all of it on This semester.
    if (TERM_OPS.has(op.op)) return { ok: false, reason: `courseOps[${k}]: This semester is changed by the owner or deputy on its page` };
    // Nor marks a term page completed or draft (closed-loop round 1, P-L3): a term page's status decides whether it goes
    // out with its item, so marking it is switching it on; the owner or deputy does that on This semester.
    if (op.op === "setStatus" && op.paths.some((p) => p === "current" || p.startsWith("current/"))) return { ok: false, reason: `courseOps[${k}]: This semester's pages are marked by the owner or deputy on its page` };
    // The teacher's own choices (course-map-v3 §4.1, §4.2): where a detail comes from, and bringing the course type's
    // generated list up to date the first time, are made in Settings and on Chapters, never proposed.
    if (op.op === "setDetailSource") return { ok: false, reason: `courseOps[${k}]: where a course detail comes from is chosen in Settings` };
    if (op.op === "refreshGeneratedBlock") return { ok: false, reason: `courseOps[${k}]: the chapter list is brought up to date on Chapters` };
    courseOps.push(op);
  }

  const q = parseDigest(body["digest"]);
  if (!q.ok) return q;
  if (!files.length && !figures.length && !appends.length && !courseOps.length && !q.value.length) return { ok: false, reason: "the hand-in is empty" };
  return { ok: true, value: { changesetId, dependsOn: dependsOn as string | null, files, figures, appends, courseOps, questions: q.value, recordBytes } };
}

/** A question digest (§14.1, §15 M5): bounded, plain text, unique ids, a recommendation among the choices. */
export function parseDigest(raw: unknown): ParseResult<DigestQuestion[]> {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!isObj(raw) || !Array.isArray(raw["questions"])) return { ok: false, reason: "digest: { questions: [...] }" };
  const list = raw["questions"] as unknown[];
  if (list.length > HANDIN_LIMITS.questions) return { ok: false, reason: `digest: at most ${HANDIN_LIMITS.questions} questions` };
  const out: DigestQuestion[] = [];
  const ids = new Set<string>();
  for (const [k, q] of list.entries()) {
    if (!isObj(q)) return { ok: false, reason: `digest.questions[${k}]: an object` };
    const id = q["id"], text = q["text"], choices = q["choices"], rec = q["recommended"];
    const detail = q["detail"], refs = q["refs"], words = q["words"], suggested = q["wordsSuggested"];
    if (typeof id !== "string" || !QID.test(id) || ids.has(id)) return { ok: false, reason: `digest.questions[${k}].id: unique, at most 64 letters, digits, . - _` };
    ids.add(id);
    if (typeof text !== "string" || !text.trim() || text.length > HANDIN_LIMITS.questionText || !oneLine(text.replace(/\n/g, " "))) return { ok: false, reason: `digest.questions[${k}].text: 1–${HANDIN_LIMITS.questionText} characters of plain text` };
    let cs: string[] | undefined;
    if (choices !== undefined) {
      if (!Array.isArray(choices) || choices.length < 2 || choices.length > HANDIN_LIMITS.choices || choices.some((c) => typeof c !== "string" || !c.trim() || c.length > HANDIN_LIMITS.choiceText || !oneLine(c))) {
        return { ok: false, reason: `digest.questions[${k}].choices: 2–${HANDIN_LIMITS.choices} one-line choices of at most ${HANDIN_LIMITS.choiceText} characters` };
      }
      cs = choices as string[];
      if (new Set(cs).size !== cs.length) return { ok: false, reason: `digest.questions[${k}].choices: each choice once` };
    }
    if (rec !== undefined && (typeof rec !== "string" || !cs || !cs.includes(rec))) return { ok: false, reason: `digest.questions[${k}].recommended: one of the choices` };
    if (detail !== undefined && (typeof detail !== "string" || detail.length > HANDIN_LIMITS.questionDetail)) return { ok: false, reason: `digest.questions[${k}].detail: at most ${HANDIN_LIMITS.questionDetail} characters` };
    let rs: string[] | undefined;
    if (refs !== undefined) {
      if (!Array.isArray(refs) || refs.length > HANDIN_LIMITS.questionRefs || refs.some((r) => typeof r !== "string")) return { ok: false, reason: `digest.questions[${k}].refs: at most ${HANDIN_LIMITS.questionRefs} course paths` };
      try { rs = [...new Set((refs as string[]).map((r) => normalizePath(r)))]; } catch { return { ok: false, reason: `digest.questions[${k}].refs: course paths` }; }
    }
    if (words !== undefined && words !== "required" && words !== "optional") return { ok: false, reason: `digest.questions[${k}].words: "required" or "optional"` };
    if (suggested !== undefined && (typeof suggested !== "string" || !suggested.trim() || suggested.length > HANDIN_LIMITS.questionText || words === undefined)) return { ok: false, reason: `digest.questions[${k}].wordsSuggested: up to ${HANDIN_LIMITS.questionText} characters, with words` };
    const g = parseGroup(q["group"], cs, typeof detail === "string" ? detail : undefined, `digest.questions[${k}].group`);
    if (!g.ok) return g;
    out.push({
      id, text: text.trim(), ...(cs ? { choices: cs } : {}), ...(typeof rec === "string" ? { recommended: rec } : {}),
      ...(typeof detail === "string" && detail.trim() ? { detail: detail.trim() } : {}), ...(rs?.length ? { refs: rs } : {}),
      ...(words ? { words: words as "required" | "optional" } : {}), ...(typeof suggested === "string" ? { wordsSuggested: suggested.trim() } : {}),
      ...(g.value ? { group: g.value } : {}),
    });
  }
  return { ok: true, value: out };
}

/**
 * A question's `group` (family FC-16 v1 §3). Absent, not an object, or `v` other than 1: no group (a newer shape is
 * shown as an older Alembic shows it). A v1 group must be whole: on a question with choices, 1–25 places with unique
 * ids, plain one-line text, bounded detail, one course path as ref, and `more` a whole number ≥ 0.
 */
function parseGroup(raw: unknown, choices: string[] | undefined, detail: string | undefined, at: string): ParseResult<DigestGroup | undefined> {
  if (!isObj(raw) || raw["v"] !== 1) return { ok: true, value: undefined };
  if (!choices) return { ok: false, reason: `${at}: only on a question with choices` };
  const places = raw["places"], more = raw["more"];
  if (!Array.isArray(places) || places.length < 1 || places.length > HANDIN_LIMITS.groupPlaces) return { ok: false, reason: `${at}.places: 1–${HANDIN_LIMITS.groupPlaces} places` };
  if (typeof more !== "number" || !Number.isSafeInteger(more) || more < 0) return { ok: false, reason: `${at}.more: a whole number, 0 or more` };
  const out: DigestPlace[] = [];
  const ids = new Set<string>();
  for (const [j, p] of places.entries()) {
    const pat = `${at}.places[${j}]`;
    if (!isObj(p)) return { ok: false, reason: `${pat}: an object` };
    const id = p["id"], text = p["text"], detail = p["detail"], ref = p["ref"];
    if (typeof id !== "string" || !QID.test(id) || ids.has(id)) return { ok: false, reason: `${pat}.id: unique, at most 64 letters, digits, . - _` };
    ids.add(id);
    if (typeof text !== "string" || !text.trim() || text.length > HANDIN_LIMITS.placeText || !oneLine(text) || /[\r\n]/.test(text)) return { ok: false, reason: `${pat}.text: 1–${HANDIN_LIMITS.placeText} characters of plain text` };
    if (detail !== undefined && (typeof detail !== "string" || detail.length > HANDIN_LIMITS.placeDetail)) return { ok: false, reason: `${pat}.detail: at most ${HANDIN_LIMITS.placeDetail} characters` };
    let r: string | undefined;
    if (ref !== undefined) {
      if (typeof ref !== "string") return { ok: false, reason: `${pat}.ref: one course path` };
      try { r = normalizePath(ref); } catch { return { ok: false, reason: `${pat}.ref: one course path` }; }
    }
    out.push({ id, text: text.trim(), ...(typeof detail === "string" && detail.trim() ? { detail: detail.trim() } : {}), ...(r ? { ref: r } : {}) });
  }
  // The places in words for a host that doesn't show the list (audit 2026-11-19, L-1): one line of the question's detail,
  // which Needs you leaves out when it shows the list.
  const fallback = raw["fallback"];
  if (fallback !== undefined && (typeof fallback !== "string" || !fallback.trim() || fallback.length > HANDIN_LIMITS.questionDetail || /\n/.test(fallback) || !oneLine(fallback) || !(detail ?? "").split("\n").includes(fallback))) {
    return { ok: false, reason: `${at}.fallback: one line of the question's detail` };
  }
  return { ok: true, value: { v: 1, places: out, more, ...(typeof fallback === "string" ? { fallback } : {}) } };
}

/**
 * The event kinds, the same list as the database's (agent_session_events.kind, migration 0069): extension-seams-v3 §3.
 * A `question` event is a line in the activity log like any other; it raises no Needs-you item (the assistant asks
 * through a hand-in's digest, §14.1).
 */
export const EVENT_KINDS = ["message", "tool", "progress", "question", "handover-note"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
const MAX_EVENT_BYTES = 64 * 1024;
/** What a kind this build doesn't know may look like; it is kept as `progress` with `payload.kind`. */
const FUTURE_KIND = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * An event (§4.4). A kind from a newer assistant than this build knows is stored as `progress` with its kind in
 * `payload.kind`, never refused and never stored under a kind the database doesn't have.
 */
export function parseEvent(raw: unknown): ParseResult<{ kind: EventKind; payload: Record<string, unknown> }> {
  if (!isObj(raw)) return { ok: false, reason: "an event is { kind, payload }" };
  const kind = raw["kind"];
  if (typeof kind !== "string" || !FUTURE_KIND.test(kind)) return { ok: false, reason: `kind: one of ${EVENT_KINDS.join(", ")} (or a newer kind: lowercase letters, digits and hyphens)` };
  const payload = raw["payload"] ?? {};
  if (!isObj(payload)) return { ok: false, reason: "payload: an object" };
  const known = (EVENT_KINDS as readonly string[]).includes(kind);
  // `line` marks a progress line of `alembic progress` (bounded on its own route): never set through this one.
  const { line: _line, ...rest } = payload as Record<string, unknown>;
  const stored = known ? rest : { ...rest, kind };
  if (bytes(JSON.stringify(stored)) > MAX_EVENT_BYTES) return { ok: false, reason: "payload: at most 64 KiB" };
  return { ok: true, value: { kind: known ? (kind as EventKind) : "progress", payload: stored } };
}

/** The text a `.jsonl` append writes, when the log is still the version it was read at (else null: stale). */
export function appliedAppend(current: string | null, currentVersion: string | null, a: { baseVersion: string; append: string }): string | null {
  if (current === null || currentVersion !== a.baseVersion) return null;
  const sep = current === "" || current.endsWith("\n") ? "" : "\n";
  return `${current}${sep}${a.append}${a.append.endsWith("\n") ? "" : "\n"}`;
}

/**
 * `alembic progress "<text>"` (owner 2026-12-01): one short line the person sees in the job's growing progress list
 * ("Chapter 5 Gases: checked"). Plain text on one line, at most `chars` characters (longer is cut with "…"), at most
 * `perMinute` a minute and `perJob` in all for one job; stored as a `progress` event with `payload.line = true`.
 */
export const PROGRESS_LIMITS = { chars: 200, perMinute: 12, perJob: 500 } as const;

/** The line as stored: control and invisible formatting characters out, spaces collapsed, cut to the limit. */
export function parseProgressLine(raw: unknown): ParseResult<{ text: string }> {
  const t = isObj(raw) ? raw["text"] : undefined;
  if (typeof t !== "string") return { ok: false, reason: 'a progress line is {"text": "<plain text>"}' };
  if (t.length > PROGRESS_LIMITS.chars * 10) return { ok: false, reason: `text: one short line (at most ${PROGRESS_LIMITS.chars} characters)` };
  const plain = t
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return { ok: false, reason: "text: some plain words" };
  const chars = [...plain];
  return { ok: true, value: { text: chars.length > PROGRESS_LIMITS.chars ? `${chars.slice(0, PROGRESS_LIMITS.chars - 1).join("").trimEnd()}…` : plain } };
}
