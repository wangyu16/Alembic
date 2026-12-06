/**
 * Path hygiene (contract v3 §2.1), on its own so that any module can use it without loading the active profile
 * (contract-v3.ts re-exports it). Pure.
 */
import { PathLayerError } from "./layers";

export const MAX_PATH_BYTES = 1024;
export const MAX_SEGMENT_BYTES = 255;

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

// Control characters (C0 + DEL) and Unicode format characters (category Cf:
// bidi overrides, zero-width joiners, BOM, …). `\p{Cf}` needs the u flag.
const FORBIDDEN_CHAR = /[\u0000-\u001f\u007f]|\p{Cf}/u;

/**
 * Validate a repository-relative path and return it unchanged. Rejects
 * (never silently rewrites) anything that could be read two ways: non-NFC
 * text, a leading slash, backslashes, empty / `.` / `..` segments, any `%`
 * (percent-encoding is never a valid file name here), control and format
 * characters, and over-long names.
 */
export function normalizePath(path: string): string {
  const fail = (why: string): never => {
    throw new PathLayerError(`Invalid path (${why}): ${JSON.stringify(path)}`, path);
  };
  if (typeof path !== "string" || path.length === 0) fail("empty");
  if (path.normalize("NFC") !== path) fail("not in Unicode NFC form");
  if (path.startsWith("/")) fail("leading slash");
  if (path.includes("\\")) fail("backslash");
  if (path.includes("%")) fail("percent sign");
  if (FORBIDDEN_CHAR.test(path)) fail("control or format character");
  if (utf8Bytes(path) > MAX_PATH_BYTES) fail("too long");
  for (const seg of path.split("/")) {
    if (seg === "") fail("empty segment");
    if (seg === "." || seg === "..") fail("dot segment");
    if (utf8Bytes(seg) > MAX_SEGMENT_BYTES) fail("segment too long");
  }
  return path;
}

