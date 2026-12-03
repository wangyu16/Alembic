/**
 * A minimal reader for GitHub's tarball archives (gzip + ustar with pax
 * headers): regular files only, by path relative to the archive's single top
 * folder. Used to read a whole tree in ONE API request instead of one per
 * file (RC.11: a real course's Publish spent ~1,000 of the installation's
 * 5,000 requests an hour).
 */
import { createGunzip, gunzipSync } from "node:zlib";

const field = (b: Uint8Array, off: number, len: number) => {
  let end = off;
  while (end < off + len && b[end] !== 0) end++;
  return new TextDecoder().decode(b.subarray(off, end));
};
const octal = (b: Uint8Array, off: number, len: number) => parseInt(field(b, off, len).trim() || "0", 8);

/** pax records: "<len> key=value\n" ... */
function paxPath(data: Uint8Array): string | null {
  const text = new TextDecoder().decode(data);
  for (const line of text.split("\n")) {
    const m = /^\d+ path=(.*)$/.exec(line);
    if (m) return m[1]!;
  }
  return null;
}

/** Every regular file of a .tar.gz, path → bytes, with the archive's top folder stripped. Throws past `maxBytes` unpacked. */
export function readTarGz(gz: Uint8Array, maxBytes: number): Map<string, Uint8Array> {
  const tar = gunzipSync(gz, { maxOutputLength: maxBytes });
  const out = new Map<string, Uint8Array>();
  let off = 0;
  let nextPath: string | null = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break; // end of archive
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") { nextPath = paxPath(data); continue; } // pax header for the next entry
    if (type === "g") continue; // global pax header (GitHub's commit comment)
    if (type === "L") { nextPath = field(data, 0, data.length); continue; } // GNU long name
    const prefix = field(h, 345, 155);
    const name = nextPath ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
    nextPath = null;
    if (type !== "0") continue; // regular files only (no links, folders)
    const slash = name.indexOf("/");
    if (slash < 0) continue;
    out.set(name.slice(slash + 1), data); // a view into the unpacked archive (no copy per file)
  }
  return out;
}

/**
 * As `readTarGz`, from a stream of the .tar.gz, keeping only the files `keep` accepts (owner 2026-12-03: a course's
 * private files, any kind up to 95 MB each, are never needed by the readers of a whole tree). Unpacked as it arrives:
 * a file not kept is passed over without being held, and only the kept files count toward `maxBytes`, so files nobody
 * reads never make a tree too large to read in one archive. Throws past `maxBytes` of kept files.
 */
export async function readTarGzKeeping(gz: AsyncIterable<Uint8Array>, maxBytes: number, keep: (path: string) => boolean): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const gunzip = createGunzip();
  const feed = (async () => {
    try {
      for await (const chunk of gz) if (!gunzip.write(chunk)) await new Promise((r) => gunzip.once("drain", r));
      gunzip.end();
    } catch (e) {
      gunzip.destroy(e as Error);
    }
  })();
  let pending: Uint8Array[] = [];
  let pendingLen = 0;
  const take = (n: number): Uint8Array => {
    const buf = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const head = pending[0]!;
      const k = Math.min(head.length, n - at);
      buf.set(head.subarray(0, k), at);
      at += k;
      if (k === head.length) pending.shift(); else pending[0] = head.subarray(k);
    }
    pendingLen -= n;
    return buf;
  };
  const drop = (n: number) => {
    while (n > 0 && pending.length) {
      const head = pending[0]!;
      const k = Math.min(head.length, n);
      if (k === head.length) pending.shift(); else pending[0] = head.subarray(k);
      n -= k;
      pendingLen -= k;
    }
    return n; // what is still to drop from later chunks
  };
  // The parser's state: a header to read, or an entry's data (collected or passed over) and its padding.
  let state: { kind: "header" } | { kind: "data"; size: number; pad: number; collect: "file" | "meta" | null; name: string; type: string } = { kind: "header" };
  let skipLeft = 0;
  let nextPath: string | null = null;
  let kept = 0;
  let ended = false;
  for await (const chunk of gunzip as AsyncIterable<Buffer>) {
    if (ended) continue;
    let c: Uint8Array = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (skipLeft > 0) {
      const k = Math.min(skipLeft, c.length);
      skipLeft -= k;
      c = c.subarray(k);
    }
    if (c.length) { pending.push(c); pendingLen += c.length; }
    for (;;) {
      if (skipLeft > 0) { skipLeft = drop(skipLeft); if (skipLeft > 0) break; }
      if (state.kind === "header") {
        if (pendingLen < 512) break;
        const h = take(512);
        if (h.every((x) => x === 0)) { ended = true; break; }
        const size = octal(h, 124, 12);
        const type = String.fromCharCode(h[156] || 48);
        const prefix = field(h, 345, 155);
        const name: string = nextPath ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
        const pad = Math.ceil(size / 512) * 512 - size;
        if (type === "x" || type === "L") { state = { kind: "data", size, pad, collect: "meta", name, type }; continue; }
        if (type !== "g") nextPath = null;
        const slash = name.indexOf("/");
        const rel = slash < 0 ? null : name.slice(slash + 1);
        const wanted = type === "0" && rel !== null && keep(rel);
        if (wanted) {
          kept += size;
          if (kept > maxBytes) { gunzip.destroy(); await feed.catch(() => {}); throw new RangeError("Cannot create a Buffer larger than maxOutputLength"); }
          state = { kind: "data", size, pad, collect: "file", name: rel!, type };
        } else {
          skipLeft = size + pad;
          state = { kind: "header" };
        }
        continue;
      }
      // An entry's data: collected whole (a kept file, a pax or long-name header), then its padding passed over.
      if (pendingLen < state.size) break;
      const data = take(state.size);
      if (state.collect === "meta") nextPath = state.type === "x" ? paxPath(data) : field(data, 0, data.length);
      else if (state.collect === "file") out.set(state.name, data);
      skipLeft = state.pad;
      state = { kind: "header" };
    }
  }
  await feed;
  return out;
}
