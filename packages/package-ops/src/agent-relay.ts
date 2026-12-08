/**
 * The relay of a conversation with the course assistant (assistant-sessions-v3 §4, §5, §14.3; phase 2): the program
 * that runs in the sandbox beside the long-running harness (`claude -p` in stream-json mode), as the course user,
 * installed at prepare as `/usr/local/lib/alembic/relay.mjs` (like `sync.mjs`) and started by the conversation's
 * `run.sh` (`conversationLaunchScript`) under `timeout`.
 *
 * What it does:
 * - starts the harness at once (pre-warm, §2.1: it waits silently on stdin) in its own session and process group;
 * - asks Alembic what to do next by a long poll of `GET /api/agent/inbox?after=<cursor>` (the cursor survives a relay
 *   restart in `.relay-state.json`; one open poll per job: a 429 waits its Retry-After, 1–30 s), and does it in order: a message (one in flight: the next is written only after the
 *   current turn's `result`), Stop (the `interrupt` control line, never a signal), a model change (`set_model`, between
 *   turns), a revert (files the person left out or discarded, between turns), a Keep that landed (`kept`: the working
 *   copy takes the kept versions as its base, between turns and before a revert, §20), the end; what waits for the
 *   turn's end survives a relay restart (`.relay-state.json`);
 * - before each message, brings the working copy up to the course's head (`sync.mjs sync`, keeping the assistant's
 *   own unsaved changes); after a step that may have written (at most once per `draftGapMs` during a turn: a step
 *   inside the gap arms one timer for the rest of it) and always at the turn's end, before its end line, sets the
 *   changed files aside in the conversation's draft (`sync.mjs draft`): the relay itself never reads a course file;
 * - maps the harness's stream-json to the closed event list (`text`, `step`, `step-done`, `file`, `progress`, `done`,
 *   `stopped`, `error`) and text/thinking deltas, batched to `POST /api/agent/stream` (at most `RELAY_LIMITS` per batch,
 *   about 4 a second, below the endpoint's 600 stored events a minute; 429 waits as told). Tool inputs never leave
 *   the sandbox: a step carries only the tool's name, the course-relative path of the file it works on, and for a
 *   command only which of a few known commands it is (`stepLine` maps those to plain verbs on the server). A tool's
 *   output never leaves either: a failed step reads "didn't work", except a course type's check (`node assistant/…`),
 *   whose first line is the type package's own words (§5);
 * - when the harness ends on its own (a crash), kills its whole process group (a killed harness leaves its tool
 *   commands running: §14.2 (d)), ends the turn in progress as an error and starts the harness again with `--resume`
 *   (the same session), a bounded number of times;
 * - on SIGTERM (`timeout` at the warm limit) or the end, kills the harness's group and exits.
 *
 * Plain Node (≥ 20), no dependencies. Kept as a string without backticks or "${" so it can be written into the sandbox
 * as it is; the limits are spliced in from `RELAY_LIMITS` so the tests and the script share one copy.
 */

import { COMMAND_KINDS, KNOWN_COMMANDS } from "./agent-conversations";

/** The relay's bounds (the endpoint's own are in agent-conversations.ts `CONVERSATION_LIMITS`; these stay under them). */
export const RELAY_LIMITS = Object.freeze({
  /** Per `POST /api/agent/stream` batch (endpoint: 40 events, 200 deltas, 512 KiB). */
  eventsPerBatch: 40,
  deltasPerBatch: 200,
  batchBytes: 400 * 1024,
  /** Stored events a rolling minute (endpoint: 600). Deltas are not stored and not counted. */
  eventsPerMinute: 500,
  /** One delta's text (endpoint keeps 8000), one `text` event's (endpoint: 32 000). */
  deltaChars: 8000,
  textChars: 30_000,
  /** `text` events per turn: past this a reply's text is still streamed, but not stored. */
  textEventsPerTurn: 50,
  /** A path in an event, a step-done error line, a progress line. */
  pathChars: 400,
  errorChars: 200,
  progressChars: 300,
  /** Items waiting to be sent: past this, deltas go first, then the oldest lines (never a turn's end). */
  queueItems: 5000,
  /** One stdout line of the harness (a Write of a large file is one line); a longer one is skipped whole. */
  lineBytes: 16 * 1024 * 1024,
  /** A message (endpoint: 8000 characters plus the person's notes). */
  messageChars: 20_000,
  /** Messages held while one is in flight (the server hands out one at a time; this is a guard). */
  heldMessages: 10,
  /** Items handled from one inbox answer (endpoint: 20). */
  inboxItems: 50,
  /** Paths in one revert. */
  revertPaths: 250,
  /** Kept items waiting for the turn's end, and files in one (a Keep holds at most 250 files; parts of ≤ 48 KiB). */
  keptItems: 50,
  keptFiles: 500,
  /** Harness restarts in the window before the relay gives up (the orchestrator then ends the conversation). */
  restartsPerWindow: 5,
  /** Alembic's own notes put before the next message (refusals, kept drafts). */
  notes: 10,
  noteChars: 600,
  /** Of the harness's stderr kept in `harness.err` (the worker's log only). */
  harnessErrBytes: 256 * 1024,
});

/** The relay's clocks (ms; `inboxWaitS` in seconds). `relay.json` may lower them (tests), never past these bounds. */
export const RELAY_TIMING = Object.freeze({
  inboxWaitS: 25,
  batchGapMs: 250,
  backoffMinMs: 1000,
  backoffMaxMs: 30_000,
  stopGraceMs: 10_000,
  controlMs: 5000,
  syncMs: 120_000,
  draftMs: 120_000,
  /**
   * Mid-turn, at most one set-aside (`sync.mjs draft`) per this gap: the server takes about 120 draft hand-ins an hour
   * per conversation. A writing step inside the gap arms one timer for the rest of it; the turn's end always sets aside.
   */
  draftGapMs: 30_000,
  /**
   * The model's silence (blind check 2026-12-08, §22): a reply whose AI call hasn't answered this long after its message
   * was written, or after the harness first reported a failed call (`api_retry`), ends as "couldn't reach the AI
   * service" (an interrupt, then the harness's group if it doesn't end the turn). The harness's own retries are bounded
   * too (HARNESS_ENV `CLAUDE_CODE_MAX_RETRIES`); this is the bound when the upstream hangs instead of failing.
   */
  modelWaitMs: 45_000,
  restartMinMs: 500,
  restartWindowMs: 10 * 60_000,
  shutdownFlushMs: 3000,
});

/**
 * The command lines a step may name (as `stepLine` on the server knows them: `KNOWN_COMMANDS`, one list); any other
 * command is named by nothing.
 */
export const RELAY_KNOWN_COMMANDS = KNOWN_COMMANDS;

const HEAD = String.raw`#!/usr/bin/env node
// The relay of a conversation with the course assistant (Alembic, assistant-sessions-v3 §4, §5). See agent-relay.ts.
import { spawn, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, appendFileSync, realpathSync } from "node:fs";
import { join, resolve, relative, sep, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";

`;

const BODY = String.raw`
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TURN_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TOOL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MODEL = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const END = new Set(["done", "stopped", "error"]);
const WRITES = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "Bash"]);
const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"]);
/**
 * The harness's own message for an AI call that failed for good ("API Error: 500 … check your inference gateway (host)"):
 * an assistant line it makes itself (model "<synthetic>", or marked by its error fields). Never shown: its words name
 * the gateway's host and status codes; the turn ends as "couldn't reach the AI service" instead (§22).
 */
function isApiError(o) {
  if (typeof o.error === "string" && o.error) return true;
  if (o.is_api_error_message === true) return true;
  const m = o.message && typeof o.message === "object" ? o.message : {};
  if (m.model !== "<synthetic>") return false;
  const c = Array.isArray(m.content) ? m.content : [];
  return c.some((b) => b && b.type === "text" && typeof b.text === "string" && /^\s*(API Error|Request timed out|Connection error|Unable to connect)/i.test(b.text));
}

function log(msg) { try { process.stderr.write(new Date().toISOString() + " relay: " + msg + "\n"); } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oneLine = (s, max) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");
const count = (v) => (Number.isSafeInteger(v) && v >= 0 && v < 1e9 ? v : 0);
const safeRel = (p) => typeof p === "string" && p.length > 0 && p.length <= LIMITS.pathChars && !p.startsWith("/") && !/[\u0000-\u001f\\]/.test(p) && !p.split("/").some((x) => x === ".." || x === "." || x === "" || x.startsWith("."));
function revertPaths(a) { return a.filter(safeRel).slice(0, LIMITS.revertPaths); }
/** A kept item as the relay keeps it (Alembic's own words, bounded): its key, inbox id, status and files (paths, hashes). */
function keptItem(it) {
  if (!it || typeof it !== "object" || typeof it.key !== "string" || !/^[A-Za-z0-9_-]{1,100}:[0-9]{1,4}$/.test(it.key) || !Number.isSafeInteger(it.id) || it.id <= 0) return null;
  const files = (Array.isArray(it.files) ? it.files : []).slice(0, LIMITS.keptFiles).filter((f) => f && typeof f === "object" && safeRel(f.path)).map((f) => {
    const o = { path: f.path, outcome: typeof f.outcome === "string" ? f.outcome.slice(0, 30) : "unknown", kind: ["text", "blob", "deleted"].includes(f.kind) ? f.kind : "other" };
    if (typeof f.version === "string" && /^[0-9a-f]{64}$/.test(f.version)) o.version = f.version;
    if (typeof f.blob === "string" && /^[0-9a-f]{40}$/.test(f.blob)) o.blob = f.blob;
    return o;
  });
  return { id: it.id, key: it.key, status: it.status === "done" ? "done" : "refused", files };
}
/** Which known command a command line runs (as the server's knownCommand): past "cd <folder> &&" and VAR=value. */
function knownCommand(raw) {
  const line = String(raw).split("\n").find((l) => l.trim()) || "";
  for (const part of line.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    if (!words.length || words[0] === "cd") continue;
    const head = words[0].replace(/^.*\//, "");
    if (head === "alembic" && words[1]) { const k = "alembic " + words[1]; return KNOWN.includes(k) ? k : null; }
    if (head === "node" && words[1] && /^(\.\/)?assistant\//.test(words[1])) return "node assistant/";
    return null;
  }
  return null;
}

/** The kind of any other command line (as the server's commandKind): a name from KINDS, never the command. */
function commandKind(raw) {
  const line = String(raw).split("\n").find((l) => l.trim()) || "";
  for (const part of line.split(/&&|\|\||;|\|/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    if (!words.length || words[0] === "cd") continue;
    const head = words[0].replace(/^.*\//, "");
    for (const k of Object.keys(KINDS)) if (KINDS[k].includes(head)) return k;
    return null;
  }
  return null;
}

// ---- The configuration (read once: a later change to relay.json changes nothing) -----------------------------------

const cfgPath = resolve(process.argv[2] || "relay.json");
let cfg;
try { cfg = JSON.parse(readFileSync(cfgPath, "utf8")); } catch { log("relay.json can't be read"); process.exit(2); }
const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === "string");
if (!cfg || cfg.version !== 1 || typeof cfg.cwd !== "string" || !isAbsolute(cfg.cwd) || !strings(cfg.argv) || !cfg.argv.length || !cfg.env || typeof cfg.env !== "object" || !Object.values(cfg.env).every((v) => typeof v === "string") || !strings(cfg.unsetEnv)) {
  log("relay.json isn't a relay configuration");
  process.exit(2);
}
const DIR = resolve(cfg.cwd);
const COURSE = resolve(DIR, typeof cfg.course === "string" ? cfg.course : "course");
if (!COURSE.startsWith(DIR + sep)) { log("the working copy must be inside the conversation's folder"); process.exit(2); }
// The same folders as the harness sees them (its working directory is the real path, links resolved).
let DIR_REAL = DIR;
let COURSE_REAL = COURSE;
try { DIR_REAL = realpathSync(DIR); COURSE_REAL = join(DIR_REAL, relative(DIR, COURSE)); } catch {}
const SYNC = typeof cfg.sync === "string" && isAbsolute(cfg.sync) ? cfg.sync : "/usr/local/lib/alembic/sync.mjs";
const SWEEP = cfg.sweepUser === true && process.platform === "linux";
const T = Object.assign({}, TIMING);
if (cfg.timing && typeof cfg.timing === "object") {
  for (const k of Object.keys(TIMING)) {
    const v = cfg.timing[k];
    if (Number.isFinite(v) && v >= 1 && v <= TIMING[k]) T[k] = v;
  }
}
const STATE_FILE = join(DIR, ".relay-state.json");
const HOST = process.env.ALEMBIC_HOST;
const HEADERS = { "x-alembic-sandbox": process.env.ALEMBIC_SANDBOX || "", "x-alembic-job": process.env.ALEMBIC_JOB || "", "x-alembic-job-secret": process.env.ALEMBIC_JOB_SECRET || "" };
if (!HOST || !HEADERS["x-alembic-job"] || !HEADERS["x-alembic-job-secret"]) { log("the job's settings are missing"); process.exit(2); }

// ---- State that survives a relay restart (no secret, no text) ------------------------------------------------------

const mi = cfg.argv.indexOf("--model");
// kept: Keeps that landed, not yet applied to the working copy (paths and hashes); acked: their inbox ids, applied, not
// yet told to Alembic; revert: files to put back between turns (null: none; "all"; or paths). All three survive a
// relay restart, so a Keep, a Leave out or a Discard read during a turn is never lost.
const state = { cursor: 0, sessionId: "", inFlight: null, model: mi > 0 ? cfg.argv[mi + 1] : "", harnessPgid: 0, kept: [], acked: [], revert: null };
try {
  const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  if (Number.isSafeInteger(s.cursor) && s.cursor >= 0) state.cursor = s.cursor;
  if (typeof s.sessionId === "string" && SESSION_ID.test(s.sessionId)) state.sessionId = s.sessionId;
  if (typeof s.inFlight === "string" && TURN_ID.test(s.inFlight)) state.inFlight = s.inFlight;
  if (typeof s.model === "string" && MODEL.test(s.model)) state.model = s.model;
  if (Number.isSafeInteger(s.harnessPgid) && s.harnessPgid > 1) state.harnessPgid = s.harnessPgid;
  if (Array.isArray(s.kept)) state.kept = s.kept.map(keptItem).filter(Boolean).slice(0, LIMITS.keptItems);
  if (Array.isArray(s.acked)) state.acked = s.acked.filter((x) => Number.isSafeInteger(x) && x > 0).slice(0, LIMITS.keptItems);
  if (s.revert === "all") state.revert = "all";
  else if (Array.isArray(s.revert)) state.revert = revertPaths(s.revert);
} catch {}
function saveState() {
  try { writeFileSync(STATE_FILE + ".tmp", JSON.stringify(state)); renameSync(STATE_FILE + ".tmp", STATE_FILE); } catch (e) { log("state not saved"); }
}

const stats = { posted: 0, rateLimited: 0, refusedBatches: 0, dropped: 0, malformed: 0, oversized: 0, crashes: 0 };

async function call(method, path, body, ms) {
  const headers = body === undefined ? HEADERS : Object.assign({ "content-type": "application/json" }, HEADERS);
  return fetch(HOST + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ms || 30000) });
}
const nextBackoff = (b) => Math.min(b ? b * 2 : T.backoffMinMs, T.backoffMaxMs);

// ---- Outbound: the closed event list and deltas, batched -----------------------------------------------------------

const out = [];
let wakeFlusher = null;
const storedAt = [];
function wake() { if (wakeFlusher) { const w = wakeFlusher; wakeFlusher = null; w(); } }
function bound() {
  while (out.length > LIMITS.queueItems) {
    // Never an item taken into a batch being posted (sealed): the batch's items leave by their count when it lands.
    let i = out.findIndex((x) => x.delta && !x.sealed);
    if (i < 0) i = out.findIndex((x) => x.ev && !x.sealed && !END.has(x.ev.kind));
    if (i < 0) break;
    out.splice(i, 1);
    stats.dropped++;
  }
}
function enqueueEvent(kind, turnId, payload) {
  if (typeof turnId !== "string" || !TURN_ID.test(turnId)) return;
  out.push({ ev: { kind, turnId, payload: payload || {} } });
  bound();
  wake();
}
function enqueueDelta(turnId, kind, text) {
  if (typeof turnId !== "string") return;
  if (kind === "thinking") {
    const last = out[out.length - 1];
    if (!(last && !last.sealed && last.delta && last.delta.turnId === turnId && last.delta.kind === "thinking")) out.push({ delta: { turnId, kind: "thinking" } });
  } else {
    let t = String(text);
    while (t.length) {
      const last = out[out.length - 1];
      // Only into a delta not yet taken into a batch (one being posted is sealed: what it carries is what was sent).
      if (last && !last.sealed && last.delta && last.delta.turnId === turnId && last.delta.kind === "text" && last.delta.text.length < LIMITS.deltaChars) {
        const room = LIMITS.deltaChars - last.delta.text.length;
        last.delta.text += t.slice(0, room);
        t = t.slice(room);
      } else {
        out.push({ delta: { turnId, kind: "text", text: t.slice(0, LIMITS.deltaChars) } });
        t = t.slice(LIMITS.deltaChars);
      }
    }
  }
  bound();
  wake();
}
function allowance() {
  const now = Date.now();
  while (storedAt.length && now - storedAt[0] > 60000) storedAt.shift();
  return LIMITS.eventsPerMinute - storedAt.length;
}

async function flusher() {
  let backoff = 0;
  let lastPost = 0;
  let authFails = 0;
  for (;;) {
    if (!out.length) {
      if (closing) return;
      await new Promise((r) => { wakeFlusher = r; setTimeout(r, 1000); });
      continue;
    }
    const gap = lastPost + T.batchGapMs - Date.now();
    if (gap > 0) await sleep(gap);
    const events = [];
    const deltas = [];
    let taken = 0;
    let stored = 0;
    let bytes = 32;
    const budget = allowance();
    for (const item of out) {
      const size = Buffer.byteLength(JSON.stringify(item.ev || item.delta), "utf8") + 2;
      if (bytes + size > LIMITS.batchBytes) {
        if (taken === 0) { out.shift(); stats.dropped++; }
        break;
      }
      if (item.ev) {
        if (events.length >= LIMITS.eventsPerBatch) break;
        const counted = !END.has(item.ev.kind);
        if (counted && stored >= budget) break;
        events.push(item.ev);
        if (counted) stored++;
      } else {
        if (deltas.length >= LIMITS.deltasPerBatch) break;
        deltas.push(item.delta);
      }
      item.sealed = true;
      taken++;
      bytes += size;
    }
    if (!taken) { await sleep(500); continue; }
    let res;
    try { res = await call("POST", "/api/agent/stream", { events, deltas }, 30000); } catch { backoff = nextBackoff(backoff); await sleep(backoff); continue; }
    lastPost = Date.now();
    if (res.ok) {
      const batch = out.splice(0, taken);
      for (const x of batch) if (x.ev && !END.has(x.ev.kind)) storedAt.push(lastPost);
      stats.posted++;
      backoff = 0;
      authFails = 0;
      continue;
    }
    if (res.status === 429) {
      stats.rateLimited++;
      const ra = Number(res.headers.get("retry-after"));
      backoff = ra > 0 ? Math.min(ra * 1000, 60000) : nextBackoff(backoff);
      await sleep(backoff);
      continue;
    }
    if (res.status === 400) {
      // Refused as a whole: what it held goes, but the turns' ends, which are tried once more on their own.
      stats.refusedBatches++;
      const batch = out.splice(0, taken);
      const ends = batch.filter((x) => x.ev && END.has(x.ev.kind) && !x.again).map((x) => ({ ev: x.ev, again: true }));
      out.unshift(...ends);
      log("a batch was refused (" + events.length + " events, " + deltas.length + " deltas)");
      continue;
    }
    if (res.status === 409) { out.splice(0, taken); shutdown(0, "the conversation has ended"); continue; }
    if ((res.status === 401 || res.status === 403) && ++authFails >= 3) { out.splice(0, out.length); shutdown(5, "the job isn't running"); return; }
    backoff = nextBackoff(backoff);
    await sleep(backoff);
  }
}

// ---- The harness ---------------------------------------------------------------------------------------------------

let h = null;
const starts = [];
let errBytes = 0;

function killGroup(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  try { process.kill(-pid, "SIGKILL"); } catch {}
  if (SWEEP) sweep();
}
/** On the box (sweepUser): every process of the course user outside the relay's own session (a tool that left its group). */
function sweep() {
  let txt = "";
  try { txt = execFileSync("ps", ["-u", String(process.getuid()), "-o", "pid=,sid="], { encoding: "utf8", timeout: 5000 }); } catch { return; }
  const rows = txt.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 2 && r[0] > 1);
  const mine = rows.find((r) => r[0] === process.pid);
  if (!mine) return;
  for (const [pid, sid] of rows) if (pid !== process.pid && sid !== mine[1]) { try { process.kill(pid, "SIGKILL"); } catch {} }
}

function startHarness(resume) {
  const argv = cfg.argv.slice();
  const m = argv.indexOf("--model");
  if (m > 0 && MODEL.test(state.model || "")) argv[m + 1] = state.model;
  const r = argv.indexOf("--resume");
  if (r > 0) argv.splice(r, 2);
  if (resume && SESSION_ID.test(resume)) argv.push("--resume", resume);
  const env = Object.assign({}, process.env, cfg.env);
  for (const k of cfg.unsetEnv) delete env[k];
  const proc = spawn(argv[0], argv.slice(1), { cwd: DIR, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  const me = { proc, pid: proc.pid, buf: [], bufLen: 0, skipping: false, exited: false, intentional: false, controls: new Map() };
  h = me;
  starts.push(Date.now());
  if (proc.pid) { state.harnessPgid = proc.pid; saveState(); }
  proc.stdout.on("data", (c) => onChunk(me, c));
  proc.stderr.on("data", (d) => {
    if (errBytes > LIMITS.harnessErrBytes) return;
    errBytes += d.length;
    try { appendFileSync(join(DIR, "harness.err"), d); } catch {}
  });
  proc.stdin.on("error", () => {});
  proc.on("error", () => onHarnessExit(me, null, "spawn"));
  proc.on("exit", (code, sig) => onHarnessExit(me, code, sig));
  log("harness started" + (resume && SESSION_ID.test(resume) ? " (resumed)" : ""));
}

function writeLine(o) {
  if (!h || h.exited) return false;
  try { h.proc.stdin.write(JSON.stringify(o) + "\n"); return true; } catch { return false; }
}

let reqN = 0;
const reqId = () => "r" + (++reqN) + "-" + randomBytes(4).toString("hex");
function control(request) {
  const me = h;
  if (!me || me.exited) return Promise.resolve(null);
  const id = reqId();
  return new Promise((res) => {
    const timer = setTimeout(() => { me.controls.delete(id); res(null); }, T.controlMs);
    me.controls.set(id, (o) => { clearTimeout(timer); me.controls.delete(id); res(o); });
    if (!writeLine({ type: "control_request", request_id: id, request })) { clearTimeout(timer); me.controls.delete(id); res(null); }
  });
}

function restartHarness(why) {
  const me = h;
  if (me) { me.intentional = true; h = null; killGroup(me.pid); }
  log("harness restarted: " + why);
  startHarness(state.sessionId);
}

function onHarnessExit(me, code, sig) {
  if (me.exited) return;
  me.exited = true;
  // Everything it started goes with it (phase 0: a killed harness left its tool command running).
  killGroup(me.pid);
  for (const r of [...me.controls.values()]) r(null);
  if (h !== me) return;
  h = null;
  if (closing || me.intentional) return;
  stats.crashes++;
  log("the harness ended (" + (sig || "exit " + code) + ")");
  const ending = turn ? finishTurn(turn, turn.stopping ? "stopped" : "error") : Promise.resolve();
  const recent = starts.filter((t) => Date.now() - t < T.restartWindowMs);
  if (recent.length >= LIMITS.restartsPerWindow) { ending.finally(() => shutdown(3, "the harness keeps ending")); return; }
  const wait = Math.min(T.restartMinMs * 2 ** Math.max(0, recent.length - 1), 30000);
  setTimeout(() => { if (!closing && !h) startHarness(state.sessionId); }, wait);
}

function onChunk(me, chunk) {
  let start = 0;
  for (;;) {
    const nl = chunk.indexOf(10, start);
    if (nl < 0) {
      const rest = chunk.subarray(start);
      if (!me.skipping && rest.length) {
        me.buf.push(rest);
        me.bufLen += rest.length;
        if (me.bufLen > LIMITS.lineBytes) { me.buf = []; me.bufLen = 0; me.skipping = true; stats.oversized++; }
      }
      return;
    }
    const part = chunk.subarray(start, nl);
    start = nl + 1;
    if (me.skipping) { me.skipping = false; continue; }
    if (me.bufLen + part.length > LIMITS.lineBytes) { me.buf = []; me.bufLen = 0; stats.oversized++; continue; }
    const line = me.buf.length ? Buffer.concat(me.buf.concat([part])).toString("utf8") : part.toString("utf8");
    me.buf = [];
    me.bufLen = 0;
    if (me === h && line.trim()) onLine(me, line);
  }
}

// ---- stream-json → the closed event list ---------------------------------------------------------------------------

/** The course-relative path of a file a tool works on, or nothing (outside the working copy, hidden, odd). */
function coursePath(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 4096 || /[\u0000-\u001f]/.test(raw)) return null;
  const full = resolve(DIR_REAL, raw);
  const root = full.startsWith(COURSE_REAL + sep) ? COURSE_REAL : full.startsWith(COURSE + sep) ? COURSE : null;
  if (!root) return null;
  const rel = relative(root, full).split(sep).join("/");
  if (!rel || rel.length > LIMITS.pathChars || rel.split("/").some((p) => p.startsWith("."))) return null;
  return rel;
}

/** What a step may say of its tool's input: a course path, or which known command it is. Never the input itself. */
function stepInput(name, input) {
  const o = input && typeof input === "object" ? input : {};
  if (FILE_TOOLS.has(name)) {
    const p = coursePath(o.file_path || o.notebook_path || o.path);
    return p ? { file_path: "/course/" + p } : {};
  }
  if (name === "Bash" && typeof o.command === "string") {
    const k = knownCommand(o.command);
    if (k) return { command: k };
    const kind = commandKind(o.command);
    if (kind) return { kind };
  }
  return {};
}

let turn = null;
const held = [];
const notes = [];
let pendingModel = null;

function note(s) { if (notes.length < LIMITS.notes) notes.push(oneLine(s, LIMITS.noteChars)); }

function onLine(me, line) {
  let o;
  try { o = JSON.parse(line); } catch { stats.malformed++; return; }
  if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.type !== "string") { stats.malformed++; return; }
  try { handleLine(me, o); } catch (e) { stats.malformed++; }
}

function handleLine(me, o) {
  if (typeof o.session_id === "string" && SESSION_ID.test(o.session_id) && o.session_id !== state.sessionId) { state.sessionId = o.session_id; saveState(); }
  if (o.type === "control_response") {
    const r = o.response && typeof o.response === "object" ? o.response : {};
    const cb = me.controls.get(r.request_id);
    if (cb) cb(r);
    return;
  }
  const t = turn;
  if (!t || !t.written) return;
  // The harness tells of a failed AI call it will try again: from the first one, the model's silence is bounded.
  if (o.type === "system" && o.subtype === "api_retry") { watchModel(t); return; }
  if (o.type === "stream_event" || (o.type === "assistant" && !isApiError(o))) modelAnswered(t);
  if (o.type === "assistant" && isApiError(o)) { if (!apiRefused(o)) t.api = true; return; }
  if (o.type === "stream_event") {
    const ev = o.event && typeof o.event === "object" ? o.event : {};
    if (ev.type === "content_block_start" && ev.content_block && (ev.content_block.type === "thinking" || ev.content_block.type === "redacted_thinking")) enqueueDelta(t.id, "thinking");
    else if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta" && typeof ev.delta.text === "string") enqueueDelta(t.id, "text", ev.delta.text);
    return;
  }
  if (o.type === "assistant") {
    const content = o.message && Array.isArray(o.message.content) ? o.message.content : [];
    for (const b of content.slice(0, 100)) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        for (let i = 0; i < b.text.length && t.texts < LIMITS.textEventsPerTurn; i += LIMITS.textChars, t.texts++) enqueueEvent("text", t.id, { text: b.text.slice(i, i + LIMITS.textChars) });
      } else if (b.type === "tool_use" && typeof b.name === "string") {
        const name = b.name.slice(0, 64);
        const id = typeof b.id === "string" && TOOL_ID.test(b.id) ? b.id : null;
        const input = stepInput(name, b.input);
        if (id) t.tools.set(id, { name, check: input.command === "node assistant/" });
        enqueueEvent("step", t.id, Object.assign({ tool: name, input }, id ? { id } : {}));
      }
    }
    return;
  }
  if (o.type === "user") {
    const content = o.message && Array.isArray(o.message.content) ? o.message.content : [];
    let wrote = false;
    for (const b of content.slice(0, 100)) {
      if (!b || typeof b !== "object" || b.type !== "tool_result") continue;
      const id = typeof b.tool_use_id === "string" && TOOL_ID.test(b.tool_use_id) ? b.tool_use_id : null;
      if (!id) { wrote = true; continue; }
      const tool = t.tools.get(id);
      const payload = { id };
      if (b.is_error === true) {
        payload.ok = false;
        payload.error = tool && tool.check ? firstLine(b.content) || "The course type's check didn't pass." : "This step didn't work.";
      } else payload.ok = true;
      enqueueEvent("step-done", t.id, payload);
      if (!tool || WRITES.has(tool.name)) wrote = true;
    }
    if (wrote) draftSoon(t);
    // The model's next call follows the tool results: its silence is bounded again.
    watchModel(t);
    return;
  }
  if (o.type === "result") {
    const kind = o.subtype === "success" && o.is_error !== true && !t.api ? "done" : t.stopping ? "stopped" : "error";
    finishTurn(t, kind);
  }
}

/**
 * A failed call the gateway refused on purpose (a 4xx other than 408/429: the budget, a field it doesn't take): not
 * "unreachable"; its turn ends with the plain error line (or the budget's, which Alembic reads from the hold).
 */
function apiRefused(o) {
  let code = Number.isSafeInteger(o.api_error_status) ? o.api_error_status : 0;
  if (!code) {
    const c = o.message && Array.isArray(o.message.content) ? o.message.content : [];
    const b = c.find((x) => x && x.type === "text" && typeof x.text === "string");
    const m = b ? /API Error:?\s*(\d{3})\b/i.exec(b.text) : null;
    code = m ? Number(m[1]) : 0;
  }
  return code >= 400 && code < 500 && code !== 408 && code !== 429;
}

/** The model's silence is bounded from now (the message written, or a failed call reported), unless already. */
function watchModel(t) {
  if (t.modelTimer || t.finishing || turn !== t) return;
  t.modelTimer = setTimeout(() => {
    t.modelTimer = null;
    if (turn !== t || t.finishing || t.stopping) return;
    log("no answer from the AI service in " + T.modelWaitMs + " ms");
    t.api = true;
    control({ subtype: "interrupt" });
    t.timer = setTimeout(() => { if (turn === t && !t.finishing) { restartHarness("an interrupt wasn't answered"); finishTurn(t, "error"); } }, T.stopGraceMs);
  }, T.modelWaitMs);
}
function modelAnswered(t) { if (t.modelTimer) { clearTimeout(t.modelTimer); t.modelTimer = null; } }

/** The first line of a course type's check's words (its own, §5), bounded. */
function firstLine(content) {
  let s = "";
  if (typeof content === "string") s = content;
  else if (Array.isArray(content)) { const b = content.find((x) => x && x.type === "text" && typeof x.text === "string"); s = b ? b.text : ""; }
  const l = s.split("\n").map((x) => x.trim()).find((x) => x);
  return oneLine(l || "", LIMITS.errorChars);
}

// ---- The working copy: sync before a turn, drafts after steps, reverts between turns --------------------------------

function runSync(args, ms, input) {
  return new Promise((res) => {
    let outTxt = "";
    let p;
    try { p = spawn(process.execPath, [SYNC].concat(args), { cwd: DIR, env: process.env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }); } catch { res({ code: -1, lines: [] }); return; }
    if (input !== undefined) { p.stdin.on("error", () => {}); p.stdin.end(input); }
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} }, ms);
    p.stdout.on("data", (d) => { if (outTxt.length < 1024 * 1024) outTxt += d.toString("utf8"); });
    p.stderr.on("data", (d) => log("sync.mjs " + args[0] + ": " + oneLine(d.toString("utf8"), 300)));
    p.on("error", () => { clearTimeout(timer); res({ code: -1, lines: [] }); });
    p.on("close", (code) => { clearTimeout(timer); res({ code, lines: outTxt.split("\n").filter(Boolean).slice(0, 2000) }); });
  });
}

let drafting = null;
let draftAgain = null;
let draftAt = 0;
let draftTimer = null;
/**
 * A writing step's set-aside, paced (the server caps draft hand-ins an hour): at once when the last set-aside started
 * at least draftGapMs ago, else one timer for the rest of the gap (one, however many steps write meanwhile). The timer
 * does nothing for a turn that has ended or is ending: the turn's end sets aside itself (finishTurnNow).
 */
function draftSoon(t) {
  if (draftTimer || closing || turn !== t || t.finishing) return;
  const wait = draftAt + T.draftGapMs - Date.now();
  if (wait <= 0) { scheduleDraft(t.id); return; }
  draftTimer = setTimeout(() => { draftTimer = null; if (!closing && turn === t && !t.finishing) scheduleDraft(t.id); }, wait);
}
function clearDraftTimer() { if (draftTimer) { clearTimeout(draftTimer); draftTimer = null; } }
/** One draft run at a time; asked again while one runs: once more after it. turnId "" (between turns): no lines. */
function scheduleDraft(turnId) {
  if (drafting) { draftAgain = turnId; return drafting; }
  drafting = (async () => {
    let id = turnId;
    for (;;) {
      draftAgain = null;
      await draftOnce(id);
      if (draftAgain === null) break;
      id = draftAgain;
    }
    drafting = null;
  })();
  return drafting;
}
async function draftOnce(turnId) {
  draftAt = Date.now();
  const r = await runSync(["draft", COURSE], T.draftMs);
  for (const l of r.lines) {
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (!o || typeof o !== "object") continue;
    if (typeof o.file === "string" && o.file.length <= LIMITS.pathChars) enqueueEvent("file", turnId, { path: o.file, added: count(o.added), removed: count(o.removed) });
    else if (Array.isArray(o.refused)) {
      const what = o.refused.filter((s) => typeof s === "string").slice(0, 5).map((s) => s.slice(0, 200)).join(", ");
      const why = oneLine(o.reason, LIMITS.errorChars);
      note("Alembic couldn't set aside " + (what || "a change") + " for the teacher: " + why);
      enqueueEvent("progress", turnId, { text: oneLine("A change couldn't be set aside for you: " + why, LIMITS.progressChars) });
    }
  }
}

async function revertNow(paths) {
  const r = await runSync(paths === "all" ? ["revert", COURSE, "--all"] : ["revert", COURSE, "--"].concat(paths), T.syncMs);
  if (r.code !== 0) log("revert ended " + r.code);
  return r.code === 0;
}

/**
 * Keeps that landed (assistant-sessions-v3 §20): the working copy takes the kept versions as its base (sync.mjs kept,
 * once per item), the files changed again go to the draft over their new base, and Alembic hears which items were
 * applied (so it stops moving the draft's entries for them).
 */
async function applyKept() {
  if (!state.kept.length) return;
  const items = state.kept.slice();
  const r = await runSync(["kept", COURSE], T.syncMs, JSON.stringify(items));
  const done = new Set();
  for (const l of r.lines) { try { const o = JSON.parse(l); if (o && typeof o.applied === "string") done.add(o.applied); } catch {} }
  if (r.code !== 0) log("kept ended " + r.code);
  const applied = items.filter((x) => done.has(x.key));
  if (!applied.length) return;
  state.kept = state.kept.filter((x) => !done.has(x.key));
  state.acked = state.acked.concat(applied.map((x) => x.id)).slice(-LIMITS.keptItems);
  saveState();
  // The files changed again since they were kept (and a refused Keep's files) go to the draft now, over their base.
  await scheduleDraft("");
  await ackKept();
}
async function ackKept() {
  if (!state.acked.length) return;
  const ids = state.acked.slice(0, 50);
  try {
    const res = await call("GET", "/api/agent/inbox?after=" + state.cursor + "&wait=0&applied=" + ids.join(","), undefined, 30000);
    if (res.ok) { state.acked = state.acked.filter((x) => !ids.includes(x)); saveState(); }
  } catch {}
}

/** What waits for the turn's end, in this order: the model, the Keeps that landed, then the files to put back. */
async function betweenTurns() {
  if (pendingModel) { const m = pendingModel; pendingModel = null; await setModel(m); }
  // A Keep before a revert: a file kept and then changed again is put back to its kept text, never to the version the
  // assistant first read.
  await applyKept();
  if (state.revert !== null) {
    const p = state.revert;
    if (await revertNow(p)) { if (state.revert === p) state.revert = null; saveState(); }
  }
}

async function setModel(model) {
  if (!MODEL.test(model) || model === state.model) return;
  if (h && !h.exited) await control({ subtype: "set_model", model });
  state.model = model;
  saveState();
}

// ---- Turns: one message in flight ----------------------------------------------------------------------------------

async function onMessage(item) {
  if (turn) {
    if (held.length < LIMITS.heldMessages) held.push(item); else enqueueEvent("error", item.turnId, {});
    return;
  }
  const t = { id: item.turnId, written: false, stopping: false, finishing: false, tools: new Map(), texts: 0, timer: null, modelTimer: null, api: false };
  turn = t;
  state.inFlight = t.id;
  saveState();
  await betweenTurns();
  const s = await runSync(["sync", COURSE, "--json"], T.syncMs);
  const kept = [];
  for (const l of s.lines) { try { const o = JSON.parse(l); if (o && typeof o.kept === "string") kept.push(o.kept.slice(0, 200)); } catch {} }
  if (kept.length) note("The course's copy of " + kept.slice(0, 5).join(", ") + (kept.length > 5 ? " and others" : "") + " changed since you read it; your unsaved changes there are kept as they are");
  if (turn !== t) return;
  if (t.stopping) { finishTurn(t, "stopped"); return; }
  if (item.model && item.model !== state.model) await setModel(item.model);
  if (!h) startHarness(state.sessionId);
  const pre = notes.splice(0);
  let text = item.text;
  if (pre.length) text = "(" + pre.join("; ") + ")\n\n" + text;
  t.written = writeLine({ type: "user", message: { role: "user", content: text.slice(0, LIMITS.messageChars + LIMITS.notes * LIMITS.noteChars) }, parent_tool_use_id: null, session_id: state.sessionId || "" });
  if (!t.written) finishTurn(t, "error"); else watchModel(t);
}

let finishingNow = null;
function finishTurn(t, kind) {
  if (t.finishing) return finishingNow || Promise.resolve();
  t.finishing = true;
  const p = finishTurnNow(t, kind);
  finishingNow = p;
  p.finally(() => { if (finishingNow === p) finishingNow = null; });
  return p;
}
async function finishTurnNow(t, kind) {
  if (t.timer) clearTimeout(t.timer);
  modelAnswered(t);
  clearDraftTimer();
  // Every file it changed is set aside before its end line (the tray is whole when the reply ends).
  if (drafting) await drafting;
  if (t.written) await scheduleDraft(t.id);
  // An AI call that failed for good (the harness's own error, or the model's silence): said as such by Alembic (§22).
  enqueueEvent(kind, t.id, kind === "error" && t.api ? { reason: "unreachable" } : {});
  if (turn === t) { turn = null; state.inFlight = null; saveState(); }
  if (closing) return;
  if (!turn) {
    await betweenTurns();
    if (!turn && held.length) onMessage(held.shift());
  }
}

function onStop(item) {
  const t = turn;
  if (t && t.id === item.turnId) {
    if (t.stopping) return;
    t.stopping = true;
    if (t.written) {
      // Stop is only the interrupt control message, never a signal (SIGINT ends the harness: §14.2 (c)).
      control({ subtype: "interrupt" });
      // A harness that doesn't end the turn: its group goes, the turn ends as stopped, the harness resumes.
      t.timer = setTimeout(() => { if (turn === t && !t.finishing) { restartHarness("a Stop wasn't answered"); finishTurn(t, "stopped"); } }, T.stopGraceMs);
    }
    return;
  }
  const i = held.findIndex((x) => x.turnId === item.turnId);
  if (i >= 0) held.splice(i, 1);
  enqueueEvent("stopped", item.turnId, {});
}

async function handle(it) {
  switch (it.type) {
    case "message":
      if (typeof it.turnId !== "string" || !TURN_ID.test(it.turnId) || typeof it.text !== "string" || !it.text.trim()) return;
      if (it.text.length > LIMITS.messageChars) { enqueueEvent("error", it.turnId, {}); return; }
      await onMessage({ turnId: it.turnId, text: it.text, model: typeof it.model === "string" && MODEL.test(it.model) ? it.model : "" });
      return;
    case "stop":
      if (typeof it.turnId === "string" && TURN_ID.test(it.turnId)) onStop(it);
      return;
    case "set_model":
      if (typeof it.model !== "string" || !MODEL.test(it.model)) return;
      if (turn) pendingModel = it.model; else await setModel(it.model);
      return;
    case "revert": {
      let paths = "all";
      if (Array.isArray(it.paths)) {
        paths = revertPaths(it.paths);
        if (!paths.length) return;
      }
      state.revert = state.revert === "all" || paths === "all" ? "all" : [...new Set((state.revert || []).concat(paths))].slice(0, LIMITS.revertPaths);
      saveState();
      if (!turn) await betweenTurns();
      return;
    }
    case "kept": {
      const k = keptItem(it);
      if (!k) return;
      if (!state.kept.some((x) => x.key === k.key) && state.kept.length < LIMITS.keptItems) state.kept.push(k);
      saveState();
      // While a turn runs, after it (the harness's files aren't changed under it).
      if (!turn) await betweenTurns();
      return;
    }
    case "end":
      await shutdown(0, "the conversation ended");
      return;
    default:
      return;
  }
}

async function inboxLoop() {
  let backoff = 0;
  let authFails = 0;
  while (!closing) {
    let res;
    const acking = state.acked.slice(0, 50);
    try { res = await call("GET", "/api/agent/inbox?after=" + state.cursor + "&wait=" + T.inboxWaitS + (acking.length ? "&applied=" + acking.join(",") : ""), undefined, (T.inboxWaitS + 20) * 1000); }
    catch { backoff = nextBackoff(backoff); await sleep(backoff); continue; }
    if (res.ok && acking.length) { state.acked = state.acked.filter((x) => !acking.includes(x)); saveState(); }
    if (res.status === 409) { await shutdown(0, "not a running conversation"); return; }
    if (res.status === 401 || res.status === 403) {
      if (++authFails >= 3) { await shutdown(5, "the job isn't running"); return; }
      await sleep(T.backoffMinMs);
      continue;
    }
    if (res.status === 429) {
      // One open long poll per job: another is still open (a relay restart's old one, say). Wait as told (1–30 s, 1 s
      // when not told), not the doubling backoff, and never toward the end.
      const ra = Number(res.headers.get("retry-after"));
      backoff = 0;
      await sleep(ra > 0 ? Math.min(Math.max(ra * 1000, 1000), 30000) : 1000);
      continue;
    }
    if (!res.ok) { backoff = nextBackoff(backoff); await sleep(backoff); continue; }
    backoff = 0;
    authFails = 0;
    let body;
    try { body = await res.json(); } catch { continue; }
    if (!body || typeof body !== "object") continue;
    if (body.end === true) { await shutdown(0, "the conversation ended"); return; }
    const items = Array.isArray(body.items) ? body.items.slice(0, LIMITS.inboxItems) : [];
    for (const it of items) {
      if (closing) return;
      if (!it || typeof it !== "object" || !Number.isSafeInteger(it.id) || it.id <= state.cursor) continue;
      try { await handle(it); } catch (e) { log("an inbox item failed: " + oneLine(String(it.type), 20)); }
      state.cursor = it.id;
      saveState();
    }
  }
}

// ---- The end ---------------------------------------------------------------------------------------------------------

let closing = false;
async function shutdown(code, why) {
  if (closing) return;
  closing = true;
  clearDraftTimer();
  log("ending: " + why + " " + JSON.stringify(stats));
  const me = h;
  if (me) { me.intentional = true; try { me.proc.stdin.end(); } catch {} killGroup(me.pid); }
  if (turn && !turn.finishing) { turn.finishing = true; enqueueEvent(turn.stopping ? "stopped" : "error", turn.id, {}); }
  state.inFlight = null;
  saveState();
  const until = Date.now() + T.shutdownFlushMs;
  // A turn being ended (its last files set aside) gets its end line out first, within the same bound.
  if (finishingNow) await Promise.race([finishingNow, sleep(T.shutdownFlushMs)]);
  while (out.length && Date.now() < until) await sleep(50);
  process.exit(code);
}
for (const [sig, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
  process.on(sig, () => { if (h) killGroup(h.pid); shutdown(code, sig); });
}
process.on("exit", () => { if (h && !h.exited) killGroup(h.pid); });
process.on("uncaughtException", (e) => { log("error: " + oneLine(e && e.message ? e.message : String(e), 200)); shutdown(4, "an error"); });
process.on("unhandledRejection", (e) => { log("error: " + oneLine(e && e.message ? e.message : String(e), 200)); shutdown(4, "an error"); });

// ---- Start -----------------------------------------------------------------------------------------------------------

// A harness an earlier relay of this conversation left (this relay restarted): its whole group goes first.
if (state.harnessPgid && state.harnessPgid !== process.pid) killGroup(state.harnessPgid);
state.harnessPgid = 0;
if (state.inFlight) { enqueueEvent("error", state.inFlight, {}); state.inFlight = null; }
saveState();
// Pre-warm (§2.1): the harness starts now and waits silently on stdin; resumed when this relay restarted.
startHarness(state.sessionId);
flusher();
// What an earlier relay read and hadn't applied yet (a Keep that landed, files to put back) goes first.
betweenTurns().catch(() => {}).finally(() => inboxLoop());
`;

/**
 * The relay as written into the sandbox (`/usr/local/lib/alembic/relay.mjs`): no backticks and no "${" in it (it goes
 * through a quoted heredoc); its limits and clocks spliced in as JSON.
 */
export const RELAY_SCRIPT =
  HEAD +
  "const LIMITS = " + JSON.stringify(RELAY_LIMITS) + ";\n" +
  "const TIMING = " + JSON.stringify(RELAY_TIMING) + ";\n" +
  "const KNOWN = " + JSON.stringify(RELAY_KNOWN_COMMANDS) + ";\n" +
  "const KINDS = " + JSON.stringify(COMMAND_KINDS) + ";\n" +
  BODY;
