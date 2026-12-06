/**
 * Unpacking a zipped course folder brought in from a computer (design §7.5a), safely: the archive's own list of
 * files is read first, and the whole archive is refused, with every problem named, when any entry points outside
 * the folder, is a link, is password-protected or packed in a way that can't be opened, or when there are too many
 * files, too many bytes, or bytes that grow suspiciously when unpacked (a "zip bomb"). Each entry is then unpacked
 * with a hard cap on its output, so a lying size can't make it grow past what the archive declared.
 *
 * No content is looked at here: which files a course may hold is planCourseImport's (and the site type's) to say.
 */
import { inflateRawSync } from "node:zlib";

/** The largest zip a person can bring in (the testing server's front door refuses request bodies near 100 MB). */
export const BRING_IN_MAX_BYTES = 100 * 1024 * 1024;
export const BRING_IN_MAX_LABEL = "100 MB";
/** At most this many entries (General Chemistry, a whole year's course, has about 330 files). */
export const BRING_IN_MAX_FILES = 5000;
/** At most this many bytes once unpacked, all files together. */
export const BRING_IN_MAX_UNPACKED = 200 * 1024 * 1024;
/** No single file may unpack to more than this (the largest file a course can keep is 16 MB). */
export const BRING_IN_MAX_FILE = 16 * 1024 * 1024;
/** A file larger than 1 MB that unpacks to more than this many times its packed size is refused as a zip bomb. */
export const BRING_IN_MAX_RATIO = 200;

export type CourseZip = { ok: true; files: Map<string, Uint8Array> } | { ok: false; problems: string[] };

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** Files a computer adds to a zipped folder on its own: skipped quietly, never part of the course. */
const JUNK = (p: string) => p.startsWith("__MACOSX/") || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(p);

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

/** A name inside the archive as a path in the course folder, or why it can't be one. */
function safeName(raw: string): { path: string } | { why: string } {
  if (/[\u0000-\u001f]/.test(raw)) return { why: "has characters a file name can't have" };
  const name = raw.replace(/\\/g, "/");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return { why: "points outside the course folder" };
  const segs = name.split("/");
  if (segs.some((s) => s === "..")) return { why: "points outside the course folder" };
  return { path: segs.filter((s) => s !== "" && s !== ".").join("/") };
}

/** `maxFiles`: a course brought back from a computer may hold more files than one brought in (hand-out-v3 §10). */
export function readCourseZip(zip: Uint8Array, opts: { maxFiles?: number } = {}): CourseZip {
  const maxFiles = opts.maxFiles ?? BRING_IN_MAX_FILES;
  const fail = (...problems: string[]): CourseZip => ({ ok: false, problems });
  if (zip.length > BRING_IN_MAX_BYTES) return fail(`The zip is larger than ${BRING_IN_MAX_LABEL}, the most that can be brought in at once.`);
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end of the archive's list (searched backwards past a comment of at most 64 KB).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) return fail("That file isn't a zip archive. Zip the course folder and choose the .zip file.");
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdStart = v.getUint32(eocd + 16, true);
  if (count === 0xffff || cdStart === 0xffffffff) return fail(`The zip holds more than ${maxFiles} files, the most a course can bring in.`);
  if (count > maxFiles) return fail(`The zip holds ${count} files; at most ${maxFiles} can be brought in.`);
  if (cdStart + cdSize > eocd) return fail("The zip is damaged (its list of files is cut short). Zip the course folder again.");

  type Entry = { name: string; method: number; packed: number; size: number; crc: number; local: number };
  const entries: Entry[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = cdStart;
  for (let k = 0; k < count; k++) {
    if (p + 46 > eocd || v.getUint32(p, true) !== SIG_CEN) return fail("The zip is damaged (its list of files can't be read). Zip the course folder again.");
    const madeBy = v.getUint16(p + 4, true);
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    let packed = v.getUint32(p + 20, true);
    let size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const external = v.getUint32(p + 38, true);
    let local = v.getUint32(p + 42, true);
    const rawName = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    // Zip64 sizes and offset, when the 32-bit fields say "see the extra field".
    let x = p + 46 + nameLen;
    const xEnd = x + extraLen;
    while (x + 4 <= xEnd) {
      const id = v.getUint16(x, true), len = v.getUint16(x + 2, true);
      if (id === 0x0001) {
        let q = x + 4;
        const big = () => { const n = Number(v.getBigUint64(q, true)); q += 8; return n; };
        if (size === 0xffffffff && q + 8 <= x + 4 + len) size = big();
        if (packed === 0xffffffff && q + 8 <= x + 4 + len) packed = big();
        if (local === 0xffffffff && q + 8 <= x + 4 + len) local = big();
      }
      x += 4 + len;
    }
    p = xEnd + commentLen;

    const named = safeName(rawName);
    const shown = "path" in named ? named.path || rawName : rawName;
    if (!("path" in named)) { problems.push(`“${rawName}” ${named.why}.`); continue; }
    const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
    // Made on Unix or macOS, with a link's file type in the upper half of the external attributes.
    if ((madeBy >> 8 === 3 || madeBy >> 8 === 19) && ((external >>> 16) & S_IFMT) === S_IFLNK) { problems.push(`“${shown}” is a link to another file, not a file. Zip the course folder without links.`); continue; }
    if (isDir || !named.path || JUNK(named.path)) continue;
    if (flags & 1) { problems.push(`“${shown}” is password-protected. Zip the course folder without a password.`); continue; }
    if (method !== 0 && method !== 8) { problems.push(`“${shown}” is packed in a way Alembic can't open. Zip the course folder with your computer's own “Compress”.`); continue; }
    if (seen.has(named.path)) { problems.push(`“${shown}” is in the zip twice.`); continue; }
    seen.add(named.path);
    if (size > BRING_IN_MAX_FILE) { problems.push(`“${shown}” is ${mb(size)} unpacked; one file can be at most ${mb(BRING_IN_MAX_FILE)}.`); continue; }
    if (size > 1024 * 1024 && size > packed * BRING_IN_MAX_RATIO) { problems.push(`“${shown}” grows more than ${BRING_IN_MAX_RATIO} times when unpacked, which a real course file doesn't. Zip the course folder again.`); continue; }
    total += size;
    entries.push({ name: named.path, method, packed, size, crc, local });
  }
  if (total > BRING_IN_MAX_UNPACKED) {
    problems.push(`The course is ${mb(total)} unpacked; at most ${mb(BRING_IN_MAX_UNPACKED)} can be brought in.`);
    return { ok: false, problems };
  }
  // The other files are still unpacked (each within its own limits), so a damaged one is listed with the rest: every
  // problem at once, never one per try.

  const raw = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.local + 30 > zip.length || v.getUint32(e.local, true) !== SIG_LOC) { problems.push(`“${e.name}” can't be read from the zip (it is damaged). Zip the course folder again.`); continue; }
    // The entry's own header may mark it protected where the archive's list doesn't (an unpacker may read either):
    // refused the same way (blind round G9, E3).
    if (v.getUint16(e.local + 6, true) & 1) { problems.push(`“${e.name}” is password-protected. Zip the course folder without a password.`); continue; }
    const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
    if (start + e.packed > zip.length) { problems.push(`“${e.name}” is cut short in the zip (it is damaged). Zip the course folder again.`); continue; }
    const data = zip.subarray(start, start + e.packed);
    let out: Uint8Array;
    if (e.method === 0) out = data;
    else {
      try {
        // Never more than the archive declared: a lying entry fails here instead of filling the memory.
        out = new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(e.size, 1) }));
      } catch {
        problems.push(`“${e.name}” can't be unpacked (it is damaged, or larger than the zip says). Zip the course folder again.`);
        continue;
      }
    }
    if (out.length !== e.size || crc32(out) !== e.crc) { problems.push(`“${e.name}” doesn't unpack to what the zip says (it is damaged). Zip the course folder again.`); continue; }
    raw.set(e.name, out);
  }
  if (problems.length) return { ok: false, problems };
  if (!raw.size) return fail("The zip has no files in it.");

  // A zipped folder holds the folder itself: its contents are the course (unless the course's own files are at the top).
  const tops = new Set([...raw.keys()].map((k) => (k.includes("/") ? k.split("/")[0]! : "")));
  const top = tops.size === 1 && !tops.has("") ? `${[...tops][0]}/` : "";
  const files = new Map<string, Uint8Array>();
  for (const [k, b] of raw) files.set(k.slice(top.length), b);
  return { ok: true, files };
}
