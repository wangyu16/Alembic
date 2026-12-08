/**
 * `alembic pull <folder>` and `alembic push <folder>` inside a job (agent-runtime-v3 §21): a working copy of the
 * course, so a type package's scripts run unchanged on a plain folder. The script below runs in the sandbox (node ≥ 20,
 * as the course user); it talks to Alembic only through the job's agent endpoints and adds no way around them: every
 * change it hands in is an ordinary hand-in, checked and combined by the committer like any other.
 *
 * pull: the course at its head as one archive, with `.alembic/pull.json` (each file's version or blob id). It never
 *   overwrites changes not handed in yet.
 * push: what changed against the pull: changed and new text files (based on the version pulled, so edits made
 *   meanwhile are combined), deletions, pictures (base64, based on the blob pulled), and records that only grew at the
 *   end as appends. Split within the hand-in limits, handed in one after another (`dependsOn`), each waited for; when
 *   all have landed, the folder is pulled again. Inside a conversation (assistant-sessions-v3 §6) a hand-in is set aside
 *   in the conversation's draft instead (status `draft`): push doesn't wait for it to land and doesn't pull again (the
 *   folder keeps the change, which is now the assistant's unsaved draft).
 *
 * The conversation's working copy (assistant-sessions-v3 §3, phase 2):
 * sync: bring the folder up to the course's head and keep the assistant's own unsaved changes (`SYNC_MERGE_RULE`).
 *   One `changes` call since the pull's commit, then each changed file read (`file`, or `private-file`, or the archive
 *   once for pictures); with no usable commit (not an ancestor, too much changed) the whole archive, merged by the same
 *   rule. `--base` keeps a copy of each text file as pulled in `.alembic/base/` (line counts and offline revert).
 * draft: hand the files changed since the last draft into the conversation's draft (`POST /api/agent/draft`), split
 *   within the hand-in limits; prints one JSON line per file set aside (`{file, added, removed}`: a path and two counts,
 *   never its text) and one per refusal. `.alembic/sent.json` remembers what was sent, so a file is sent again only
 *   when it changed again.
 * revert: put files back as they were (the person left them out or discarded the draft): the base copy when it is the
 *   pulled version, else the course's copy now; a file the assistant created goes.
 * kept: a Keep landed (§20): the kept files' base becomes the kept version, so a later Undo or a co-author's edit is
 *   brought in by sync like any course change, and the kept text never comes back as a draft.
 *
 * Kept as a string without backticks or "${" so it can be written into the sandbox as it is.
 */

import { createHash } from "node:crypto";
import { writeTarGz } from "./tar-write";

/**
 * `alembic sync`'s merge rule (assistant-sessions-v3 §3.3, §21's "never overwrite changes not handed in"), per path,
 * with the pull's record as the base:
 * - unchanged here (as pulled) → the course's version now (written, or removed when the course removed it);
 * - changed here (the assistant's unsaved draft) and changed in the course → the draft is kept, untouched, and its base
 *   stays the version the assistant read (Keep combines the two by the version rule, or keeps both); said once;
 * - changed here to exactly what the course now has (e.g. the person kept it) → adopted: no longer a draft;
 * - removed here → stays removed (a draft deletion); removed in both → forgotten;
 * - new here → kept as it is; a link or folder where a file was is never written through;
 * - a Keep landed (§20, `kept`): the kept version is the file's base, so the kept text counts as unchanged here (an
 *   Undo or a co-author's edit on top of it comes in like any course change; each kept file is looked at by the next
 *   sync even when the changes since the pull's commit don't list it).
 * Nothing outside the folder is read or written; hidden files are never part of the course.
 */
export const SYNC_MERGE_RULE = "unchanged → the course's version; the assistant's unsaved change → kept (base unchanged); equal → adopted; kept by the person → the kept version is the base; links never followed";

export const SYNC_SCRIPT = String.raw`#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, rmSync, existsSync, mkdtempSync, renameSync } from "node:fs";
import { join, dirname, relative, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

const LIMITS = { contentFiles: 50, recordEntries: 200, fileBytes: 4 * 1024 * 1024, recordBytes: 4 * 1024 * 1024, figureBytes: 4 * 1024 * 1024, figuresTotal: 40 * 1024 * 1024, bodyBytes: 10 * 1024 * 1024 };
const META = ".alembic/pull.json";

function die(msg, code) { process.stderr.write(msg + "\n"); process.exit(code || 1); }
function say(msg) { process.stdout.write(msg + "\n"); }

const env = {};
for (const line of readFileSync(join(process.env.HOME, ".alembic-env"), "utf8").split("\n")) {
  const m = /^export ([A-Z_]+)=(.*)$/.exec(line);
  if (m) env[m[1]] = m[2];
}
const HEADERS = { "x-alembic-sandbox": env.ALEMBIC_SANDBOX, "x-alembic-job": env.ALEMBIC_JOB, "x-alembic-job-secret": env.ALEMBIC_JOB_SECRET };
const HOST = env.ALEMBIC_HOST;

async function call(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(HOST + path, { method, headers: body === undefined ? HEADERS : Object.assign({ "content-type": "application/json" }, HEADERS), body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(300000) });
    } catch (e) {
      if (attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
    if ((res.status === 429 || res.status === 503) && attempt < 5) { await sleep(3000 * (attempt + 1)); continue; }
    return res;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const blobSha = (b) => createHash("sha1").update("blob " + b.length + "\0").update(b).digest("hex");

/** Every file under dir (relative, "/"-separated), hidden files and folders left out; links are noted as problems. */
function walk(dir, problems) {
  const out = [];
  const visit = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith(".")) continue;
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) { problems.push("links can't be handed in: " + relative(dir, p)); continue; }
      if (st.isDirectory()) visit(p);
      else if (st.isFile()) out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  if (existsSync(dir)) visit(dir);
  return out;
}

function readMeta(dir) {
  const p = join(dir, META);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

/** Is a new file text? Its extension isn't a picture or other media kind, and its bytes are UTF-8 without NUL. */
function looksText(meta, path, bytes) {
  const ext = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
  if (/\.(ketcher|plot)\.svg$/i.test(path)) return true;
  if (meta.media.includes(ext)) return false;
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; } catch { return false; }
}

/** What changed in dir against its pull: entries ready for hand-ins, and what a hand-in would refuse (problems). */
function changes(dir, meta) {
  const isRecord = (p) => meta.records.some((r) => p.startsWith(r + "/"));
  const out = [];
  const problems = [];
  out.problems = problems;
  const local = new Set(walk(dir, problems));
  for (const path of local) {
    const bytes = readFileSync(join(dir, path));
    const was = meta.files[path];
    const text = was ? was.kind === "text" : looksText(meta, path, bytes);
    if (text) {
      const t = bytes.toString("utf8");
      if (was && was.version === sha256(t)) continue;
      if (Buffer.byteLength(t, "utf8") > LIMITS.fileBytes) { problems.push(path + " is over 4 MB; a file must stay under that (split a log into parts)"); continue; }
      if (was && isRecord(path) && t.length > was.length && sha256(t.slice(0, was.length)) === was.version) {
        out.push({ kind: "append", record: true, path, entry: { path, baseVersion: was.version, append: t.slice(was.length) }, bytes: Buffer.byteLength(t.slice(was.length), "utf8") });
      } else {
        out.push({ kind: "file", record: isRecord(path), path, entry: { path, baseVersion: was ? was.version : null, text: t }, bytes: Buffer.byteLength(t, "utf8") });
      }
    } else {
      if (was && was.blob === blobSha(bytes)) continue;
      if (bytes.length > LIMITS.figureBytes) { problems.push(path + " is over 4 MB; a picture must stay under that"); continue; }
      const entry = { path, encoding: "base64", content: bytes.toString("base64") };
      if (was) entry.baseBlob = was.blob;
      out.push({ kind: "figure", record: false, path, entry, bytes: bytes.length, b64: entry.content.length });
    }
  }
  for (const path of Object.keys(meta.files)) {
    if (local.has(path)) continue;
    const was = meta.files[path];
    if (was.kind !== "text") { problems.push(path + " was removed; pictures can't be removed this way"); continue; }
    out.push({ kind: "file", record: isRecord(path), path, entry: { path, baseVersion: was.version, text: null }, bytes: 0 });
  }
  return out;
}

/** Hand-ins within the limits, in order. */
function split(items) {
  const batches = [];
  let cur = null;
  const fresh = () => ({ files: [], appends: [], content: 0, records: 0, recordBytes: 0, figures: 0, body: 0 });
  for (const it of items) {
    const size = (it.kind === "figure" ? it.b64 : it.bytes) + it.path.length + 200;
    const fits = (b) =>
      (it.record ? b.records + 1 <= LIMITS.recordEntries && b.recordBytes + it.bytes <= LIMITS.recordBytes : b.content + 1 <= LIMITS.contentFiles && (it.kind !== "figure" || b.figures + it.bytes <= LIMITS.figuresTotal)) &&
      b.body + size <= LIMITS.bodyBytes;
    if (!cur || !fits(cur)) { cur = fresh(); batches.push(cur); }
    (it.kind === "append" ? cur.appends : cur.files).push(it.entry);
    if (it.record) { cur.records++; cur.recordBytes += it.bytes; } else { cur.content++; if (it.kind === "figure") cur.figures += it.bytes; }
    cur.body += size;
  }
  return batches;
}

// ---- The conversation's working copy: base copies, safe paths, the merge (sync), drafts and reverts ----------------

const BASE = ".alembic/base";
const SENT = ".alembic/sent.json";
const lines = (t) => { if (t === null || t === undefined || t === "") return []; const l = t.split("\n"); if (l[l.length - 1] === "") l.pop(); return l; };

/** A path of the folder, never through a link (a link or a non-folder on the way is refused); null when refused. */
function safePath(dir, path) {
  if (typeof path !== "string" || !path || path.length > 1000 || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return null;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  let cur = dir;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    let st = null;
    try { st = lstatSync(cur); } catch { st = null; }
    if (!st) continue;
    if (st.isSymbolicLink()) return null;
    if (i < parts.length - 1 && !st.isDirectory()) return null;
  }
  const full = resolve(dir, path);
  return full.startsWith(dir + sep) ? full : null;
}

function safeWrite(dir, path, data) {
  const p = safePath(dir, path);
  if (!p) return false;
  mkdirSync(dirname(p), { recursive: true });
  if (!safePath(dir, path)) return false;
  rmSync(p, { force: true });
  writeFileSync(p, data);
  return true;
}

function safeRemove(dir, path) {
  const p = safePath(dir, path);
  if (p) rmSync(p, { force: true });
}

function baseFile(dir, path) { return safePath(join(dir, BASE), path); }
function setBase(dir, meta, path, text) {
  if (!meta.base) return;
  mkdirSync(join(dir, BASE), { recursive: true });
  safeWrite(join(dir, BASE), path, text);
}
function dropBase(dir, meta, path) { if (meta.base) safeRemove(join(dir, BASE), path); }
/** The text as pulled, from the base copy, only when it is exactly the version the pull recorded. */
function readBase(dir, meta, path) {
  const was = meta.files[path];
  if (!meta.base || !was || was.kind !== "text") return null;
  const p = baseFile(dir, path);
  if (!p || !existsSync(p)) return null;
  const t = readFileSync(p, "utf8");
  return sha256(t) === was.version ? t : null;
}
/** A base copy for every text file that is still as pulled and has none. */
function ensureBase(dir, meta) {
  if (!meta.base) return;
  for (const path of Object.keys(meta.files)) {
    const was = meta.files[path];
    if (was.kind !== "text" || readBase(dir, meta, path) !== null) continue;
    const p = safePath(dir, path);
    if (!p || !existsSync(p) || !lstatSync(p).isFile()) continue;
    const t = readFileSync(p, "utf8");
    if (sha256(t) === was.version) setBase(dir, meta, path, t);
  }
}

function writeMeta(dir, meta) {
  mkdirSync(join(dir, ".alembic"), { recursive: true });
  const tmp = join(dir, META + ".tmp");
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, join(dir, META));
}

/** This folder's state of one path against its pull: same (as pulled), changed, gone (removed here), new, absent. */
function localState(dir, meta, path) {
  const was = meta.files[path];
  const p = safePath(dir, path);
  if (!p) return "changed";
  let st = null;
  try { st = lstatSync(p); } catch { st = null; }
  if (!st) return was ? "gone" : "absent";
  if (!st.isFile()) return "changed";
  if (!was) return "new";
  const bytes = readFileSync(p);
  if (was.kind === "text") return sha256(bytes.toString("utf8")) === was.version ? "same" : "changed";
  return blobSha(bytes) === was.blob ? "same" : "changed";
}

/** The merge rule (SYNC_MERGE_RULE) for one path; remote: null (not in the course) or {kind, text|bytes, blob}. */
function mergeOne(dir, meta, path, remote, notes) {
  const ls = localState(dir, meta, path);
  if (remote === null) {
    if (ls === "same") { safeRemove(dir, path); delete meta.files[path]; dropBase(dir, meta, path); notes.updated.push(path); }
    else if (ls === "gone" || ls === "absent") { delete meta.files[path]; dropBase(dir, meta, path); }
    else if (meta.files[path]) notes.kept.push(path);
    return;
  }
  let equal = false;
  if (ls === "changed" || ls === "new") {
    const p = safePath(dir, path);
    if (p && lstatSync(p).isFile()) {
      const b = readFileSync(p);
      equal = remote.kind === "text" ? b.toString("utf8") === remote.text : blobSha(b) === remote.blob;
    }
  }
  if (ls === "same" || ls === "absent" || equal) {
    if (!adopt(dir, meta, path, remote)) { notes.kept.push(path); return; }
    if (!equal) notes.updated.push(path);
    return;
  }
  notes.kept.push(path);
}

/** The course's copy of one path, written here and recorded as its base. */
function adopt(dir, meta, path, r) {
  if (!safeWrite(dir, path, r.kind === "text" ? r.text : r.bytes)) return false;
  if (r.kind === "text") { meta.files[path] = { kind: "text", version: sha256(r.text), length: r.text.length }; setBase(dir, meta, path, r.text); }
  else { meta.files[path] = { kind: "blob", blob: r.blob }; dropBase(dir, meta, path); }
  return true;
}

/** The course's whole archive, unpacked in a temporary folder: its manifest and where its files are. */
async function fetchArchive() {
  const res = await call("GET", "/api/agent/pull");
  if (!res.ok) die("sync: " + res.status + " " + (await res.text()).slice(0, 300));
  const tmp = mkdtempSync(join(process.env.TMPDIR || "/tmp", "sync-"));
  writeFileSync(join(tmp, "course.tgz"), Buffer.from(await res.arrayBuffer()));
  mkdirSync(join(tmp, "x"));
  execFileSync("tar", ["-xzf", join(tmp, "course.tgz"), "-C", join(tmp, "x"), "--strip-components=1", "--no-same-owner"]);
  const am = JSON.parse(readFileSync(join(tmp, "x", META), "utf8"));
  return { meta: am, root: join(tmp, "x"), done: () => rmSync(tmp, { recursive: true, force: true }) };
}

/** One path from the archive (a teacher's own file it only names: fetched on its own). */
async function fromArchive(a, path) {
  const e = a.meta.files[path];
  if (!e) return null;
  if (e.kind === "text") { const p = safePath(a.root, path); return p ? { kind: "text", text: readFileSync(p, "utf8") } : null; }
  if (!e.later) { const p = safePath(a.root, path); return p ? { kind: "blob", bytes: readFileSync(p), blob: e.blob } : null; }
  const r = await call("GET", "/api/agent/private-file?path=" + encodeURIComponent(path));
  if (!r.ok) return undefined;
  const bytes = Buffer.from(await r.arrayBuffer());
  return blobSha(bytes) === e.blob ? { kind: "blob", bytes, blob: e.blob } : undefined;
}

/** One changed path as the course has it now: null when it is gone; "archive" when only the archive carries it. */
async function remoteOf(meta, path) {
  const was = meta.files[path];
  const ext = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
  const media = (was && was.kind === "blob") || (meta.media.includes(ext) && !/\.(ketcher|plot)\.svg$/i.test(path));
  if (!media) {
    const r = await call("GET", "/api/agent/file?path=" + encodeURIComponent(path));
    if (r.status === 404) return null;
    if (r.ok) { const j = await r.json(); if (typeof j.text === "string") return { kind: "text", text: j.text }; }
    else if (r.status !== 415) return undefined; // can't be read now (or not by the assistant): left as it is
  }
  if (path.startsWith("private/files/")) {
    const r = await call("GET", "/api/agent/private-file?path=" + encodeURIComponent(path));
    if (r.status === 404) return null;
    if (!r.ok) return undefined;
    const bytes = Buffer.from(await r.arrayBuffer());
    return { kind: "blob", bytes, blob: blobSha(bytes) };
  }
  return "archive";
}

function report(notes, json, head) {
  if (json) {
    for (const p of notes.kept.slice(0, 200)) say(JSON.stringify({ kept: p }));
    say(JSON.stringify({ head, updated: notes.updated.length, kept: notes.kept.length }));
    return;
  }
  say("Up to date at " + String(head).slice(0, 12) + ": " + notes.updated.length + " file" + (notes.updated.length === 1 ? "" : "s") + " brought up to date.");
  if (notes.kept.length) say("Kept your unsaved changes to " + notes.kept.slice(0, 10).join(", ") + (notes.kept.length > 10 ? ", ..." : "") + " (the course's copy changed meanwhile; the teacher sees both when they keep).");
}

async function fullSync(dir, meta, notes) {
  const a = await fetchArchive();
  try {
    const paths = new Set(Object.keys(meta.files).concat(Object.keys(a.meta.files)).concat(walk(dir, [])));
    for (const path of [...paths].sort()) {
      if (path.startsWith(".alembic/")) continue;
      const remote = await fromArchive(a, path);
      if (remote === undefined) continue;
      mergeOne(dir, meta, path, remote, notes);
    }
    meta.head = a.meta.head; meta.records = a.meta.records; meta.media = a.meta.media;
  } finally { a.done(); }
}

async function sync(dir, opts) {
  dir = resolve(dir);
  const meta = readMeta(dir);
  if (!meta) die("No pull here: run alembic pull " + dir + " first.", 2);
  if (opts.base) meta.base = true;
  ensureBase(dir, meta);
  const notes = { updated: [], kept: [] };
  const res = await call("GET", "/api/agent/changes?since=" + encodeURIComponent(meta.head));
  if (res.status === 400) await fullSync(dir, meta, notes);
  else if (!res.ok) die("sync: " + res.status + " " + (await res.text()).slice(0, 300));
  else {
    const j = await res.json();
    if (!Array.isArray(j.files)) await fullSync(dir, meta, notes);
    else {
      const later = [];
      // A kept file's base is newer than the pull's commit (kept): a change since back to that commit's text (an Undo)
      // isn't among the changes since it, so each kept file is looked at too.
      const listed = new Set();
      const look = j.files.filter((f) => f && typeof f.path === "string").map((f) => { listed.add(f.path); return f; });
      for (const path of Array.isArray(meta.recheck) ? meta.recheck : []) if (typeof path === "string" && !listed.has(path)) look.push({ path, status: "modified" });
      for (const f of look) {
        if (!f || typeof f.path !== "string" || f.path.startsWith(".alembic/")) continue;
        const remote = f.status === "removed" ? null : await remoteOf(meta, f.path);
        if (remote === "archive") { later.push(f.path); continue; }
        if (remote === undefined) continue;
        mergeOne(dir, meta, f.path, remote, notes);
      }
      if (later.length) {
        const a = await fetchArchive();
        try { for (const path of later) { const r = await fromArchive(a, path); if (r !== undefined) mergeOne(dir, meta, path, r, notes); } } finally { a.done(); }
      }
      meta.head = j.head;
    }
  }
  // Every kept file was looked at against the head (or the whole archive): the head's commit covers them now.
  delete meta.recheck;
  writeMeta(dir, meta);
  report(notes, opts.json, meta.head);
}

/** A fingerprint of a path's state for the draft (what was last sent): its text or bytes, or its removal. */
function fingerprint(it) {
  if (it.kind === "figure") return "b:" + it.entry.content.length + ":" + createHash("sha256").update(it.entry.content).digest("hex");
  if (it.kind === "append") return "a:" + sha256(it.entry.append);
  return it.entry.text === null ? "deleted" : "t:" + sha256(it.entry.text);
}

/** Lines added and removed against the base copy (a count of lines, not a diff: the panel's diff is the server's). */
function counts(dir, meta, it) {
  if (it.kind === "figure") return { added: 0, removed: 0 };
  if (it.kind === "append") return { added: lines(it.entry.append).filter(Boolean).length, removed: 0 };
  const before = lines(readBase(dir, meta, it.path));
  const after = lines(it.entry.text);
  const seen = new Map();
  for (const l of before) seen.set(l, (seen.get(l) || 0) + 1);
  let added = 0;
  for (const l of after) { const n = seen.get(l) || 0; if (n > 0) seen.set(l, n - 1); else added++; }
  let removed = 0;
  for (const n of seen.values()) removed += n;
  return { added, removed };
}

function readSent(dir) { try { const s = JSON.parse(readFileSync(join(dir, SENT), "utf8")); return s && typeof s === "object" && !Array.isArray(s) ? s : {}; } catch { return {}; } }
function writeSent(dir, sent) { mkdirSync(join(dir, ".alembic"), { recursive: true }); writeFileSync(join(dir, SENT), JSON.stringify(sent)); }

async function draft(dir) {
  dir = resolve(dir);
  const meta = readMeta(dir);
  if (!meta) die("No pull here.", 2);
  const items = changes(dir, meta);
  const sent = readSent(dir);
  const now = new Set(items.map((i) => i.path));
  const send = items.filter((i) => sent[i.path] !== fingerprint(i));
  // A file sent before and back as pulled now: the draft gets the pulled text again (nothing to keep for it).
  for (const path of Object.keys(sent)) {
    if (now.has(path)) continue;
    const t = readBase(dir, meta, path);
    if (t === null || sent[path] === "t:" + sha256(t)) { delete sent[path]; continue; }
    send.push({ kind: "file", record: false, path, entry: { path, baseVersion: meta.files[path].version, text: t }, bytes: Buffer.byteLength(t, "utf8") });
  }
  for (const p of items.problems.slice(0, 20)) say(JSON.stringify({ refused: [], reason: p }));
  if (!send.length) { writeSent(dir, sent); return; }
  const batches = split(send);
  const run = randomBytes(6).toString("hex");
  for (let k = 0; k < batches.length; k++) {
    const b = batches[k];
    const body = { changesetId: "rd-" + run + "-" + k };
    if (b.files.length) body.files = b.files;
    if (b.appends.length) body.appends = b.appends;
    const paths = b.files.concat(b.appends).map((e) => e.path);
    const res = await call("POST", "/api/agent/draft", body);
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.status === "refused") { say(JSON.stringify({ refused: paths.slice(0, 50), reason: String(j.reason || j.error || res.status).slice(0, 300) })); continue; }
    for (const it of send) {
      if (!paths.includes(it.path)) continue;
      sent[it.path] = fingerprint(it);
      const c = counts(dir, meta, it);
      say(JSON.stringify({ file: it.path, added: c.added, removed: c.removed }));
    }
  }
  writeSent(dir, sent);
}

async function revert(dir, which) {
  dir = resolve(dir);
  const meta = readMeta(dir);
  if (!meta) die("No pull here.", 2);
  const sent = readSent(dir);
  let paths = which;
  if (paths === null) paths = [...new Set(changes(dir, meta).map((i) => i.path).concat(Object.keys(sent)))];
  const later = [];
  let n = 0;
  for (const path of paths.slice(0, 500)) {
    if (!safePath(dir, path) || path.startsWith(".alembic/")) continue;
    delete sent[path];
    const was = meta.files[path];
    if (!was) {
      // Created by the assistant: gone, unless the course has it now (then the course's copy).
      const r = await remoteOf(meta, path);
      if (r === "archive") { later.push(path); continue; }
      if (r === null) safeRemove(dir, path); else if (r) adopt(dir, meta, path, r);
      n++;
      continue;
    }
    const t = readBase(dir, meta, path);
    if (t !== null) { safeWrite(dir, path, t); n++; continue; }
    const r = await remoteOf(meta, path);
    if (r === "archive") { later.push(path); continue; }
    if (r === undefined) continue;
    if (r === null) { safeRemove(dir, path); delete meta.files[path]; dropBase(dir, meta, path); n++; continue; }
    adopt(dir, meta, path, r);
    n++;
  }
  if (later.length) {
    const a = await fetchArchive();
    try {
      for (const path of later) {
        const r = await fromArchive(a, path);
        if (r === undefined) continue;
        if (r === null) { safeRemove(dir, path); delete meta.files[path]; dropBase(dir, meta, path); continue; }
        adopt(dir, meta, path, r);
        n++;
      }
    } finally { a.done(); }
  }
  writeMeta(dir, meta);
  writeSent(dir, sent);
  say(JSON.stringify({ reverted: n }));
}

// ---- A Keep landed (assistant-sessions-v3 §20): the working copy takes the kept versions as its new base -----------

/**
 * kept: what the relay was told of Keeps that landed (stdin: a JSON array of the inbox's kept items: paths and hashes,
 * never text), applied once each (by its key, recorded in the pull's record), per file:
 * - landed (the kept text is the course's version now): the file's base becomes the kept version; a file still as it
 *   was kept is no longer a draft (sync then brings it up to the course, Undo or a co-author's edit included); a file
 *   changed again is a draft over the kept version (sent again: its new base goes to the draft);
 * - combined (kept together with someone's edit): a file still as it was kept takes the course's copy now; one
 *   changed again is left as it is (its base can't be a version the course never had);
 * - both-changed, unknown: left as it is (no new base);
 * - a refused Keep: nothing reached the course; its files go to the draft again (sent again), no new base.
 * Prints one JSON line per item applied ({applied: key}).
 */
async function kept(dir) {
  dir = resolve(dir);
  const meta = readMeta(dir);
  if (!meta) die("No pull here.", 2);
  let items = [];
  try { items = JSON.parse(readFileSync(0, "utf8")); } catch { die("kept: the items aren't readable", 2); }
  if (!Array.isArray(items)) die("kept: a list of items", 2);
  const sent = readSent(dir);
  meta.kept = Array.isArray(meta.kept) ? meta.kept.filter((k) => typeof k === "string") : [];
  for (const it of items.slice(0, 100)) {
    if (!it || typeof it.key !== "string" || !/^[A-Za-z0-9_-]{1,100}:[0-9]{1,4}$/.test(it.key)) continue;
    if (meta.kept.includes(it.key)) { say(JSON.stringify({ applied: it.key, again: true })); continue; }
    const files = Array.isArray(it.files) ? it.files.slice(0, 1000) : [];
    for (const f of files) {
      if (!f || typeof f.path !== "string" || f.path.startsWith(".alembic/") || !safePath(dir, f.path)) continue;
      await keptOne(dir, meta, sent, it.status === "done", f);
    }
    meta.kept.push(it.key);
    if (meta.kept.length > 500) meta.kept.splice(0, meta.kept.length - 500);
    // Recorded item by item: a relay killed part-way applies the rest, and never one twice.
    writeMeta(dir, meta);
    writeSent(dir, sent);
    say(JSON.stringify({ applied: it.key }));
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

async function keptOne(dir, meta, sent, done, f) {
  const path = f.path;
  if (!done) { delete sent[path]; return; } // a refused Keep: back to the draft, as it is here
  // Its base is now newer than the pull's commit: the next sync looks at it whatever the changes since that commit say.
  if (f.outcome === "landed" || f.outcome === "combined") {
    meta.recheck = Array.isArray(meta.recheck) ? meta.recheck : [];
    if (!meta.recheck.includes(path) && meta.recheck.length < 5000) meta.recheck.push(path);
  }
  const p = safePath(dir, path);
  let st = null;
  try { st = lstatSync(p); } catch { st = null; }
  const local = st && st.isFile() ? readFileSync(p) : null;
  if (f.outcome === "landed" && f.kind === "text" && typeof f.version === "string" && HEX64.test(f.version)) {
    if (local !== null && sha256(local.toString("utf8")) === f.version) {
      const t = local.toString("utf8");
      meta.files[path] = { kind: "text", version: f.version, length: t.length };
      setBase(dir, meta, path, t);
      return; // as kept: no longer a draft (draft() forgets it, or gives the draft its kept text, which the draft drops)
    }
    // Changed again since it was kept (or removed): a draft over the kept version, which the course has (or had).
    let baseText = null;
    const r = await remoteOf(Object.assign({}, meta, { files: Object.assign({}, meta.files, { [path]: { kind: "text" } }) }), path);
    if (r && r !== "archive" && r.kind === "text" && sha256(r.text) === f.version) baseText = r.text;
    meta.files[path] = { kind: "text", version: f.version, length: baseText === null ? 0 : baseText.length };
    if (baseText !== null) setBase(dir, meta, path, baseText); else dropBase(dir, meta, path);
    delete sent[path];
    return;
  }
  if (f.outcome === "landed" && f.kind === "deleted") {
    // The course no longer has it: here it is gone (nothing to do) or made again (a new file now).
    delete meta.files[path];
    dropBase(dir, meta, path);
    if (local !== null) delete sent[path];
    return;
  }
  if (f.outcome === "landed" && f.kind === "blob" && typeof f.blob === "string" && HEX40.test(f.blob)) {
    meta.files[path] = { kind: "blob", blob: f.blob };
    dropBase(dir, meta, path);
    if (local === null || blobSha(local) !== f.blob) delete sent[path];
    return;
  }
  if (f.outcome === "combined" && f.kind === "text" && typeof f.version === "string" && local !== null && sha256(local.toString("utf8")) === f.version) {
    const r = await remoteOf(meta, path);
    if (r === null) { safeRemove(dir, path); delete meta.files[path]; dropBase(dir, meta, path); return; }
    if (r && r !== "archive") adopt(dir, meta, path, r);
    return;
  }
  // both-changed and the rest: left as they are.
}

async function pull(dir, force, keepBase) {
  dir = resolve(dir);
  const old = readMeta(dir);
  if (old && !force) {
    const pending = changes(dir, old);
    if (pending.length || pending.problems.length) die("This folder has changes not handed in yet (" + pending.slice(0, 5).map((p) => p.path).concat(pending.problems.slice(0, 2)).join(", ") + (pending.length > 5 ? ", ..." : "") + "). Hand them in with: alembic push " + dir + "  (or pull into a new folder).", 3);
  }
  const res = await call("GET", "/api/agent/pull");
  if (!res.ok) die("pull: " + res.status + " " + (await res.text()).slice(0, 300));
  const tmp = mkdtempSync(join(process.env.TMPDIR || "/tmp", "pull-"));
  writeFileSync(join(tmp, "course.tgz"), Buffer.from(await res.arrayBuffer()));
  mkdirSync(join(tmp, "x"));
  execFileSync("tar", ["-xzf", join(tmp, "course.tgz"), "-C", join(tmp, "x"), "--strip-components=1", "--no-same-owner"]);
  const meta = JSON.parse(readFileSync(join(tmp, "x", META), "utf8"));
  mkdirSync(dir, { recursive: true });
  // Files of the old pull that are gone now go; the rest is replaced by the course's own version.
  if (old) for (const path of Object.keys(old.files)) if (!meta.files[path]) rmSync(join(dir, path), { force: true });
  for (const path of Object.keys(meta.files)) {
    const to = join(dir, path);
    if (!to.startsWith(dir + sep)) die("an unexpected path in the course: " + path);
    mkdirSync(dirname(to), { recursive: true });
    if (meta.files[path].later) continue; // fetched on its own below
    rmSync(to, { force: true });
    renameSync(join(tmp, "x", path), to);
  }
  // The teacher's own files the archive names but doesn't carry: each fetched on its own, checked against its blob id;
  // one already here at the same blob stays; one that can't be fetched now is left out of this pull (said so).
  const missed = [];
  for (const path of Object.keys(meta.files).filter((p) => meta.files[p].later)) {
    const to = join(dir, path);
    const want = meta.files[path].blob;
    if (existsSync(to) && blobSha(readFileSync(to)) === want) continue;
    const r = await call("GET", "/api/agent/private-file?path=" + encodeURIComponent(path));
    const bytes = r.ok ? Buffer.from(await r.arrayBuffer()) : null;
    if (!bytes || blobSha(bytes) !== want) { missed.push(path); delete meta.files[path]; rmSync(to, { force: true }); continue; }
    writeFileSync(to, bytes);
  }
  // A conversation's copy keeps each text file as pulled (line counts, putting a file back): --base, then kept.
  meta.base = Boolean(keepBase || (old && old.base));
  if (meta.base) {
    rmSync(join(dir, BASE), { recursive: true, force: true });
    for (const path of Object.keys(meta.files)) {
      if (meta.files[path].kind !== "text") continue;
      const p = safePath(dir, path);
      if (p) setBase(dir, meta, path, readFileSync(p, "utf8"));
    }
  }
  writeMeta(dir, meta);
  rmSync(tmp, { recursive: true, force: true });
  say("Pulled " + Object.keys(meta.files).length + " files at " + meta.head.slice(0, 12) + " into " + dir);
  if (missed.length) say("Not fetched now (try again later): " + missed.slice(0, 10).join(", ") + (missed.length > 10 ? ", ..." : ""));
}

async function push(dir, dryRun) {
  dir = resolve(dir);
  const meta = readMeta(dir);
  if (!meta) die("No pull here: run alembic pull " + dir + " first.", 2);
  const items = changes(dir, meta);
  if (items.problems.length) {
    const list = items.problems.map((p) => "- " + p).join("\n");
    if (dryRun) say("A push would be refused as the folder is now:\n" + list);
    else die("Nothing was handed in; fix these first:\n" + list, 4);
  }
  if (!items.length) { say("Nothing to hand in: the folder is as pulled."); return; }
  const batches = split(items);
  say(items.length + " change" + (items.length === 1 ? "" : "s") + " in " + batches.length + " hand-in" + (batches.length === 1 ? "" : "s") + ": " + items.slice(0, 8).map((i) => (i.entry.text === null ? "removed " : i.kind === "append" ? "appended to " : meta.files[i.path] ? "changed " : "added ") + i.path).join("; ") + (items.length > 8 ? "; ..." : ""));
  if (dryRun) return;
  const run = randomBytes(6).toString("hex");
  let prev = null;
  let drafted = 0;
  const sentNow = readSent(dir);
  for (let k = 0; k < batches.length; k++) {
    const id = "push-" + run + "-" + k;
    const body = { changesetId: id };
    if (prev) body.dependsOn = prev;
    if (batches[k].files.length) body.files = batches[k].files;
    if (batches[k].appends.length) body.appends = batches[k].appends;
    const res = await call("POST", "/api/agent/changesets", body);
    const sent = await res.json().catch(() => ({}));
    if (!res.ok) die("hand-in " + (k + 1) + " of " + batches.length + " was refused: " + (sent.reason || sent.error || res.status) + (k ? " (the first " + k + " landed)" : ""), 4);
    // Inside a conversation it is set aside in the draft (assistant-sessions-v3 §6): nothing to wait for.
    if (sent.status === "draft") {
      const paths = batches[k].files.concat(batches[k].appends).map((e) => e.path);
      for (const it of items) if (paths.includes(it.path)) sentNow[it.path] = fingerprint(it);
      drafted += paths.length;
      continue;
    }
    // Wait for it to land (a person typing on one of its pages holds it for a while).
    let status = sent.status || "queued";
    for (let t = 0; t < 400 && !["done", "refused", "proposed"].includes(status); t++) {
      await sleep(3000);
      const s = await call("GET", "/api/agent/changesets/" + id);
      const j = await s.json().catch(() => ({}));
      status = j.status || status;
      if (status === "refused") die("hand-in " + (k + 1) + " of " + batches.length + " was refused: " + (j.reason || "") + (k ? " (the first " + k + " landed)" : ""), 4);
    }
    if (status !== "done" && status !== "proposed") die("hand-in " + (k + 1) + " of " + batches.length + " is still waiting (" + status + "); check later with: alembic status " + id, 5);
    say("Handed in " + (k + 1) + " of " + batches.length + " (" + id + "): " + status);
    prev = id;
  }
  if (drafted) {
    writeSent(dir, sentNow);
    say("Set aside " + drafted + " change" + (drafted === 1 ? "" : "s") + " for the teacher to keep; nothing reaches the course until they keep it. The folder keeps them.");
    return;
  }
  await pull(dir, true);
}

const USAGE = "usage: alembic pull <folder> | alembic push <folder> [--dry-run] | alembic sync <folder>";
const [cmd, dir, ...rest] = process.argv.slice(2);
const flag = rest[0];
if (!dir) die(USAGE, 2);
if (cmd === "pull") await pull(dir, false, rest.includes("--base"));
else if (cmd === "push") await push(dir, flag === "--dry-run");
else if (cmd === "sync") await sync(dir, { base: rest.includes("--base"), json: rest.includes("--json") });
// The relay's own (a conversation): the draft, and putting files back. Paths follow "--", one argument each.
else if (cmd === "draft") await draft(dir);
else if (cmd === "revert") await revert(dir, rest[0] === "--all" ? null : rest[0] === "--" ? rest.slice(1) : []);
else if (cmd === "kept") await kept(dir);
else die(USAGE, 2);
`;


/** What pull hands the job: the archive (with `.alembic/pull.json` in it) and the text files' versions to remember. */
export interface PullArchive {
  gz: Uint8Array;
  versions: Array<{ path: string; version: string }>;
  fileCount: number;
}

/**
 * `later`: a file the pull names but doesn't carry (a teacher's private file, possibly a whole textbook: owner
 * 2026-12-05): \`alembic pull\` fetches it on its own afterwards (\`/api/agent/private-file\`), one at a time, checked
 * against its blob id, so the archive (built in the web server's memory) stays small.
 */
export type PullFile = { path: string; kind: "text"; text: string } | { path: string; kind: "blob"; bytes: Uint8Array; blob: string } | { path: string; kind: "later"; blob: string; size: number };

/**
 * The course at `head` for `alembic pull`: each text file with its version (sha256 of the text, as `alembic read`
 * gives it) and length, each other file with its blob id; the records folders and the media extensions, so push can
 * tell a record that only grew, and a picture from a text file.
 */
export function pullArchive(head: string, files: readonly PullFile[], o: { records: readonly string[]; media: readonly string[] }): PullArchive {
  const meta: { head: string; records: readonly string[]; media: readonly string[]; files: Record<string, { kind: "text"; version: string; length: number } | { kind: "blob"; blob: string; later?: true; size?: number }> } = {
    head, records: o.records, media: o.media, files: {},
  };
  const entries: Array<[string, Uint8Array]> = [];
  const versions: PullArchive["versions"] = [];
  const enc = new TextEncoder();
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (f.path.startsWith(".alembic/")) continue; // Alembic's own (never readable), and where the pull keeps its record
    if (f.kind === "text") {
      const version = createHash("sha256").update(f.text, "utf8").digest("hex");
      meta.files[f.path] = { kind: "text", version, length: f.text.length };
      versions.push({ path: f.path, version });
      entries.push([f.path, enc.encode(f.text)]);
    } else if (f.kind === "later") {
      meta.files[f.path] = { kind: "blob", blob: f.blob, later: true, size: f.size };
    } else {
      meta.files[f.path] = { kind: "blob", blob: f.blob };
      entries.push([f.path, f.bytes]);
    }
  }
  entries.push([".alembic/pull.json", enc.encode(JSON.stringify(meta))]);
  return { gz: writeTarGz(entries), versions, fileCount: Object.keys(meta.files).length };
}
