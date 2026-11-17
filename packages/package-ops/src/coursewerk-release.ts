/**
 * Running the course type's own record tools from its pinned job release (hand-out-v3 §9). Alembic keeps no copy of
 * Coursewerk's chain logic: the hand-back's chain check is Coursewerk's `scripts/records_check.mjs`, and a queued log
 * entry's record is built by Coursewerk's `nextRecord` (`scripts/lib/records/log.mjs`), both from the same release the
 * job sandbox gets (by checksum), unpacked once into a local cache and run with node in a child process.
 *
 * Node only (file system, child processes): imported as `@alembic/package-ops/coursewerk-release`, never through the
 * package's index (a client bundle can't hold child processes). The caller supplies the release's bytes (the bucket).
 */
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import { isRecordsPath } from "@alembic/package-contract";
import { ReleaseUnavailable, type ChainCheck, type LogEntry } from "./handout";

export { ReleaseUnavailable, type ChainCheck, type LogEntry };

/** The most a release may unpack to (the archive is at most 200 MB). */
const MAX_UNPACKED = 600 * 1024 * 1024;

function field(b: Uint8Array, at: number, len: number): string {
  const s = b.subarray(at, at + len);
  const end = s.indexOf(0);
  return new TextDecoder().decode(end >= 0 ? s.subarray(0, end) : s);
}
const octal = (b: Uint8Array, at: number, len: number) => parseInt(field(b, at, len).trim() || "0", 8);

/** Regular files of a .tar.gz (pax and GNU long names; links and folders skipped), paths cleaned of "./". */
export function untarGz(gz: Uint8Array): Map<string, Uint8Array> {
  const tar = gunzipSync(gz, { maxOutputLength: MAX_UNPACKED });
  const out = new Map<string, Uint8Array>();
  let off = 0;
  let next: string | null = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(data));
      next = m ? m[1]! : null;
      continue;
    }
    if (type === "g") continue;
    if (type === "L") { next = field(data, 0, data.length); continue; }
    const prefix = field(h, 345, 155);
    const name = next ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
    next = null;
    if (type !== "0" && type !== "\0") continue;
    const clean = posix.normalize(name).replace(/^(\.\/)+/, "");
    if (!clean || clean.startsWith("/") || clean.split("/").includes("..")) continue;
    out.set(clean, data);
  }
  return out;
}

/** The default cache: a folder of this process's own user under the temp folder (audit item 11). */
export function defaultCacheRoot(): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : "u";
  return join(tmpdir(), `alembic-coursewerk-${uid}`);
}

/** A folder only this process's user owns and may write (no link, no group or world write). */
function trusted(path: string): boolean {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
    return (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/**
 * The release unpacked in `<cacheRoot>/<sha256>/` (marked complete only once whole), fetching it when it isn't there.
 * The bytes must match the pinned checksum and size: anything else is `ReleaseUnavailable`, never a half-trusted tree.
 * A cached release is used only from folders this process's user owns and nobody else may write; otherwise the
 * release is fetched, checked and unpacked again into a private folder of its own.
 */
/** Private copies made because the cache couldn't be trusted: one per release per process, reused (audit round 2). */
const privateCopies = new Map<string, string>();

export async function ensureRelease(
  release: { sha256: string; bytes: number },
  fetchBytes: () => Promise<Uint8Array>,
  cacheRoot = defaultCacheRoot(),
): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(release.sha256)) throw new ReleaseUnavailable("not a release checksum");
  if (!existsSync(cacheRoot)) { mkdirSync(cacheRoot, { recursive: true, mode: 0o700 }); try { chmodSync(cacheRoot, 0o700); } catch { /* checked below */ } }
  const rootOk = trusted(cacheRoot);
  const dir = join(cacheRoot, release.sha256);
  if (rootOk && trusted(dir) && existsSync(join(dir, ".complete"))) return dir;
  const mine = privateCopies.get(release.sha256);
  if (mine && trusted(mine) && existsSync(join(mine, ".complete"))) return mine;
  let bytes: Uint8Array;
  try { bytes = await fetchBytes(); } catch (e) { throw new ReleaseUnavailable(`the release can't be fetched: ${(e as Error).message}`); }
  if (bytes.length !== release.bytes || createHash("sha256").update(bytes).digest("hex") !== release.sha256) {
    throw new ReleaseUnavailable("the release doesn't match its checksum");
  }
  let files: Map<string, Uint8Array>;
  try { files = untarGz(bytes); } catch (e) { throw new ReleaseUnavailable(`the release can't be unpacked: ${(e as Error).message}`); }
  // Unpacked privately (mkdtemp makes it 0700), then placed in the cache only when the cache can be trusted.
  const tmp = mkdtempSync(join(rootOk ? cacheRoot : tmpdir(), ".unpack-"));
  for (const [p, b] of files) {
    const full = join(tmp, p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, b);
  }
  writeFileSync(join(tmp, ".complete"), release.sha256);
  if (rootOk && !existsSync(dir)) {
    try { renameSync(tmp, dir); } catch { /* another process placed it first */ }
    if (trusted(dir) && existsSync(join(dir, ".complete"))) { rmSync(tmp, { recursive: true, force: true }); return dir; }
  }
  // The cache's place is taken by a folder that can't be trusted: use this private copy (kept for this process).
  if (existsSync(join(tmp, ".complete"))) { privateCopies.set(release.sha256, tmp); return tmp; }
  if (trusted(dir) && existsSync(join(dir, ".complete"))) return dir;
  throw new ReleaseUnavailable("the release couldn't be placed");
}

/** Fetch a pinned release from the private bucket through Supabase's storage API (worker and web alike). */
export function bucketRelease(url: string, serviceKey: string, sha256: string, fetchImpl: typeof fetch = fetch): () => Promise<Uint8Array> {
  return async () => {
    const r = await fetchImpl(`${url.replace(/\/+$/, "")}/storage/v1/object/assistant-releases/${sha256}.tar.gz`, {
      headers: { authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) throw new Error(`the bucket answered ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
}

function run(args: string[], input: string | null, timeoutMs: number, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // Only what node needs: none of the server's settings or secrets reach Coursewerk's scripts (audit item 5).
    const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", LANG: "C.UTF-8", TZ: "UTC", HOME: tmpdir() } as unknown as NodeJS.ProcessEnv;
    const child = execFile(process.execPath, args, { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, encoding: "utf8", env, cwd }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== null) child.stdin?.end(input);
  });
}

/** Per unpacked release (its folder is named by its checksum, so the answer never changes): whether its check knows `--records`. */
const recordsFlag = new Map<string, Promise<boolean>>();

/**
 * Does this release's chain check also check the review records the log binds (`records_check.mjs --records`, FC-16
 * O5; Coursewerk after 1.0.6)? Asked of the release itself, once: its usage line (`--help`) names the flag. An older
 * release (1.0.6 and before) doesn't know it and is run without it. A probe that doesn't answer with a usage line at
 * all isn't remembered (asked again next time); for this run the script's own text decides (it reads the flag).
 */
export function chainCheckChecksRecords(releaseDir: string, timeoutMs = 30_000): Promise<boolean> {
  const known = recordsFlag.get(releaseDir);
  if (known) return known;
  const script = join(releaseDir, "scripts", "records_check.mjs");
  const p = (async () => {
    if (!existsSync(script)) return false;
    const work = mkdtempSync(join(tmpdir(), "alembic-chain-probe-"));
    try {
      const r = await run([script, "--help"], null, timeoutMs, work);
      const usage = `${r.stderr}\n${r.stdout}`;
      if (!/usage:/i.test(usage)) { recordsFlag.delete(releaseDir); return readFileSync(script, "utf8").includes(`"--records"`); }
      return /(^|[\s[])--records\b/.test(usage);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  })();
  recordsFlag.set(releaseDir, p);
  return p;
}

/**
 * Coursewerk's chain check (`records_check.mjs --root <folder> --extends <earlier log> [--records]`): the returned private records
 * (`path → text`) are written into a temporary folder in Alembic's layout, the log as it was handed out into a file
 * beside it. `earlier` null: the log is checked on its own, with no `--extends` (a course brought in from a computer,
 * FC-16 O6). With a release whose check knows `--records` (`chainCheckChecksRecords`), the review records the log
 * binds are checked too: one edited, missing or out of place is refused. Fails closed: a check that can't run, or
 * answers with something that isn't its JSON, is a problem, never a pass.
 */
export async function runChainCheck(releaseDir: string, returnedRecords: ReadonlyMap<string, string>, earlier: string | null, timeoutMs = 120_000): Promise<ChainCheck> {
  const script = join(releaseDir, "scripts", "records_check.mjs");
  if (!existsSync(script)) throw new ReleaseUnavailable("this release has no chain check");
  const work = mkdtempSync(join(tmpdir(), `alembic-chain-${randomBytes(4).toString("hex")}-`));
  try {
    const root = join(work, "course");
    mkdirSync(join(root, "private", "coursewerk"), { recursive: true });
    for (const [p, t] of returnedRecords) {
      // Every record, private and public (the log and every record it binds), so a check that verifies them too can
      // be used without changing Alembic (hand-out-v3 §9, the request to Coursewerk). Only clean paths inside it.
      const clean = posix.normalize(p);
      if (clean !== p || clean.split("/").includes("..") || !isRecordsPath(clean)) continue;
      mkdirSync(dirname(join(root, clean)), { recursive: true });
      writeFileSync(join(root, clean), t, "utf8");
    }
    const args = [script, "--root", root];
    if (await chainCheckChecksRecords(releaseDir)) args.push("--records");
    if (earlier !== null) {
      const earlierFile = join(work, "earlier.jsonl");
      writeFileSync(earlierFile, earlier, "utf8");
      args.push("--extends", earlierFile);
    }
    const r = await run(args, null, timeoutMs, work);
    let out: { ok?: unknown; problems?: unknown; log?: { records?: unknown; head?: unknown } };
    try { out = JSON.parse(r.stdout) as typeof out; } catch { return { ok: false, problems: [`the records check didn't answer (${(r.stderr || r.stdout).trim().slice(0, 300) || `exit ${r.code}`})`], records: null, head: null }; }
    const problems = Array.isArray(out.problems) ? out.problems.map(String) : [];
    const ok = out.ok === true && r.code === 0 && problems.length === 0;
    return { ok, problems: ok ? [] : problems.length ? problems : ["the records check refused the log"], records: typeof out.log?.records === "number" ? out.log.records : null, head: typeof out.log?.head === "string" ? out.log.head : null };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const DRIVER = `
import { pathToFileURL } from "node:url";
const lib = process.argv[1];
const { nextRecord } = await import(pathToFileURL(lib).href);
let raw = ""; for await (const c of process.stdin) raw += c;
const { log, entries } = JSON.parse(raw);
let text = log; const lines = [];
for (const e of entries) {
  const r = nextRecord(text, e);
  const line = JSON.stringify(r) + "\\n";
  text += line; lines.push(line);
}
process.stdout.write(JSON.stringify({ lines }));
`;

/**
 * The records for `entries`, appended in order after `log` (the whole log, its parts joined), built by Coursewerk's
 * own `nextRecord` (it verifies the log first and refuses an entry it wouldn't write). Returns the new lines.
 */
export async function buildLogLines(releaseDir: string, log: string, entries: readonly LogEntry[], timeoutMs = 120_000): Promise<string[]> {
  const lib = join(releaseDir, "scripts", "lib", "records", "log.mjs");
  if (!existsSync(lib)) throw new ReleaseUnavailable("this release has no log writer");
  const work = mkdtempSync(join(tmpdir(), "alembic-log-"));
  let r: Awaited<ReturnType<typeof run>>;
  try { r = await run(["--input-type=module", "-e", DRIVER, lib], JSON.stringify({ log, entries }), timeoutMs, work); } finally { rmSync(work, { recursive: true, force: true }); }
  if (r.code !== 0) throw new Error(`the log entries can't be written: ${(r.stderr || r.stdout).trim().split("\n").slice(-1)[0]?.slice(0, 300) ?? `exit ${r.code}`}`);
  const out = JSON.parse(r.stdout) as { lines?: unknown };
  if (!Array.isArray(out.lines) || out.lines.length !== entries.length || !out.lines.every((l) => typeof l === "string" && l.endsWith("\n"))) throw new Error("the log writer answered with something else");
  return out.lines as string[];
}
