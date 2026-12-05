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
 *   all have landed, the folder is pulled again.
 *
 * Kept as a string without backticks or "${" so it can be written into the sandbox as it is.
 */
import { createHash } from "node:crypto";
import { writeTarGz } from "./tar-write";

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

async function pull(dir, force) {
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
  mkdirSync(join(dir, ".alembic"), { recursive: true });
  writeFileSync(join(dir, META), JSON.stringify(meta));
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
  for (let k = 0; k < batches.length; k++) {
    const id = "push-" + run + "-" + k;
    const body = { changesetId: id };
    if (prev) body.dependsOn = prev;
    if (batches[k].files.length) body.files = batches[k].files;
    if (batches[k].appends.length) body.appends = batches[k].appends;
    const res = await call("POST", "/api/agent/changesets", body);
    const sent = await res.json().catch(() => ({}));
    if (!res.ok) die("hand-in " + (k + 1) + " of " + batches.length + " was refused: " + (sent.reason || sent.error || res.status) + (k ? " (the first " + k + " landed)" : ""), 4);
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
  await pull(dir, true);
}

const [cmd, dir, flag] = process.argv.slice(2);
if (!dir) die("usage: alembic pull <folder> | alembic push <folder> [--dry-run]", 2);
if (cmd === "pull") await pull(dir, false);
else if (cmd === "push") await push(dir, flag === "--dry-run");
else die("usage: alembic pull <folder> | alembic push <folder> [--dry-run]", 2);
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
