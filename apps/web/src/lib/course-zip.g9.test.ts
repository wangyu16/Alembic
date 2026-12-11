/**
 * Blind round G9, E3: an entry marked password-protected is refused wherever the zip marks it (the archive's list or
 * the entry's own header, which an unpacker may read instead), and every problem is listed together, not just some.
 */
import { describe, expect, it } from "vitest";
import { zipSync, type Zippable } from "fflate";
import { readCourseZip } from "./course-zip";

const enc = (t: string) => new TextEncoder().encode(t);

/** Set the "encrypted" flag on the named entries: in the archive's list, in the entry's own header, or both. */
function flag(zip: Uint8Array, names: string[], where: "list" | "header" | "both"): Uint8Array {
  const out = zip.slice();
  const v = new DataView(out.buffer);
  let eocd = out.length - 22;
  while (v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  let p = v.getUint32(eocd + 16, true);
  for (let k = 0; k < v.getUint16(eocd + 10, true); k++) {
    const n = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(out.subarray(p + 46, p + 46 + n));
    if (names.includes(name)) {
      if (where !== "header") v.setUint16(p + 8, v.getUint16(p + 8, true) | 1, true);
      const local = v.getUint32(p + 42, true);
      if (where !== "list") v.setUint16(local + 6, v.getUint16(local + 6, true) | 1, true);
    }
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

const problemsOf = (zip: Uint8Array) => { const r = readCourseZip(zip); expect(r.ok).toBe(false); return r.ok ? [] : r.problems; };

describe("G9 E3: password-protected entries are refused, with every other problem", () => {
  const files = (): Zippable => ({
    "bad-course": { "alembic.json": enc('{"title":"Bad"}'), "secret.md": enc("# Secret\n"), "notes.md": enc("# Notes\n") },
    "bad-course/../escape.md": enc("x"),
    "bad-course/link.md": [enc("/etc/passwd"), { os: 3, attrs: (0o120777 << 16) >>> 0 }],
  } as unknown as Zippable);

  for (const where of ["list", "header", "both"] as const) {
    it(`an entry flagged in the ${where === "list" ? "archive's list" : where === "header" ? "entry's own header" : "list and its header"} is named, beside the way out and the link`, () => {
      const problems = problemsOf(flag(zipSync(files(), { level: 0 }), ["bad-course/secret.md", "bad-course/notes.md"], where));
      expect(problems.filter((p) => /password-protected/.test(p))).toHaveLength(2);
      expect(problems.some((p) => p.includes("secret.md") && /password-protected/.test(p))).toBe(true);
      expect(problems.some((p) => /outside the course folder/.test(p))).toBe(true);
      expect(problems.some((p) => /is a link to another file/.test(p))).toBe(true);
      expect(problems).toHaveLength(4);
    });
  }
});
