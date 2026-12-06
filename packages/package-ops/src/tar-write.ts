/**
 * A minimal .tar.gz writer (ustar, with a pax header for a path over 100 bytes): regular files under one top
 * folder, owner 0, mode 0644, time 0, so the same files always give the same archive. The counterpart of
 * github-bridge's readTarGz. Pure.
 */
import { gzipSync } from "node:zlib";

const enc = new TextEncoder();

function header(name: string, size: number, type: "0" | "x"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number, len: number) => h.set(enc.encode(s).subarray(0, len), off);
  const oct = (n: number, off: number, len: number) => put(`${n.toString(8).padStart(len - 1, "0")}\0`, off, len);
  put(name, 0, 100);
  oct(0o644, 100, 8); oct(0, 108, 8); oct(0, 116, 8); oct(size, 124, 12); oct(0, 136, 12);
  h.fill(32, 148, 156); // the checksum field counts as spaces while summing
  put(type, 156, 1);
  put("ustar\0", 257, 6); put("00", 263, 2);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return h;
}

const padTo512 = (n: number) => (512 - (n % 512)) % 512;

/** pax record "<len> path=<value>\n", where <len> counts the whole record including itself. */
function paxRecord(key: string, value: string): Uint8Array {
  const body = ` ${key}=${value}\n`;
  let len = enc.encode(body).length + 1;
  while (String(len).length + enc.encode(body).length !== len) len++;
  return enc.encode(`${len}${body}`);
}

/** The files (path → bytes) as a .tar.gz under `top/`. */
export function writeTarGz(files: Iterable<[string, Uint8Array]>, top = "course"): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [path, bytes] of files) {
    const name = `${top}/${path}`;
    if (enc.encode(name).length > 100) {
      const pax = paxRecord("path", name);
      parts.push(header(`${top}/PaxHeader`, pax.length, "x"), pax, new Uint8Array(padTo512(pax.length)));
    }
    parts.push(header(name, bytes.length, "0"), bytes, new Uint8Array(padTo512(bytes.length)));
  }
  parts.push(new Uint8Array(1024));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const tar = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { tar.set(p, off); off += p.length; }
  return new Uint8Array(gzipSync(tar, { level: 6 }));
}
