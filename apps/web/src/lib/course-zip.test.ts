/**
 * Unpacking a zipped course folder (design §7.5a) against hostile zips: every way out of the folder, links, too many
 * files, too many bytes, a zip bomb, a lying size, a password — each refuses the whole zip, naming every problem.
 */
import { describe, expect, it } from "vitest";
import { zipSync, type Zippable } from "fflate";
import { BRING_IN_MAX_FILES, readCourseZip } from "./course-zip";

const enc = (t: string) => new TextEncoder().encode(t);

/** Change central-directory fields of entries (by name), as a hostile tool would write them. */
function patch(zip: Uint8Array, edit: (name: string, v: DataView, at: number) => void): Uint8Array {
  const out = zip.slice();
  const v = new DataView(out.buffer);
  let eocd = out.length - 22;
  while (v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  let p = v.getUint32(eocd + 16, true);
  for (let k = 0; k < v.getUint16(eocd + 10, true); k++) {
    const n = v.getUint16(p + 28, true);
    edit(new TextDecoder().decode(out.subarray(p + 46, p + 46 + n)), v, p);
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

const problemsOf = (zip: Uint8Array) => { const r = readCourseZip(zip); expect(r.ok).toBe(false); return r.ok ? [] : r.problems; };

describe("readCourseZip (bring in from my computer)", () => {
  it("unpacks a zipped folder: its own folder is stripped, and the files a computer adds are skipped", () => {
    const zip = zipSync({ "my-course": { "alembic.json": enc("{}"), "study-guide": { "gases.md": enc("# Gases") }, ".DS_Store": enc("x") }, "__MACOSX": { "my-course": { "._gases.md": enc("x") } } } as Zippable);
    const r = readCourseZip(zip);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...r.files.keys()].sort()).toEqual(["alembic.json", "study-guide/gases.md"]);
    expect(new TextDecoder().decode(r.files.get("study-guide/gases.md"))).toBe("# Gases");
  });

  it("refuses every way out of the folder, and names each one (not just the first)", () => {
    const zip = zipSync({ "ok.md": enc("x"), "../escape.md": enc("x"), "/etc/passwd": enc("x"), "a/../../b.md": enc("x"), "C:/windows/x.md": enc("x"), "..\\win.md": enc("x") } as Zippable);
    const problems = problemsOf(zip);
    for (const name of ["../escape.md", "/etc/passwd", "a/../../b.md", "C:/windows/x.md", "..\\win.md"]) {
      expect(problems.some((p) => p.includes(name) && p.includes("outside the course folder")), name).toBe(true);
    }
    expect(problems).toHaveLength(5);
  });

  it("refuses a link (made on Unix or on a Mac), however harmless its name", () => {
    const link = { attrs: (0o120777 << 16) >>> 0 };
    const zip = zipSync({ "study-guide/a.md": [enc("/etc/passwd"), { ...link, os: 3 }], "study-guide/b.md": [enc("../../x"), { ...link, os: 19 }], "c.md": enc("fine") } as unknown as Zippable);
    const problems = problemsOf(zip);
    expect(problems.filter((p) => /is a link to another file/.test(p))).toHaveLength(2);
  });

  it("refuses too many files", () => {
    const files: Zippable = {};
    for (let i = 0; i <= BRING_IN_MAX_FILES; i++) files[`f/${i}.md`] = enc("x");
    expect(problemsOf(zipSync(files, { level: 0 }))[0]).toMatch(/holds 5001 files; at most 5000/);
  });

  it("refuses a course too large once unpacked, before unpacking any of it", () => {
    const files: Zippable = {};
    for (let i = 0; i < 14; i++) files[`f/${i}.bin`] = enc(`file ${i}`);
    // Each says it is 15 MB, packed into 1 MB: no one file is suspicious, but together they are 210 MB.
    const zip = patch(zipSync(files, { level: 0 }), (_n, v, at) => { v.setUint32(at + 24, 15 * 1024 * 1024, true); v.setUint32(at + 20, 1024 * 1024, true); });
    expect(problemsOf(zip).join(" ")).toMatch(/The course is 210 MB unpacked; at most 200 MB/);
  });

  it("refuses a zip bomb by its ratio, and one file larger than any course file can be", () => {
    const bomb = zipSync({ "practice/zeros.md": new Uint8Array(8 * 1024 * 1024) }); // 8 MB of zeros packs to ~8 KB
    expect(problemsOf(bomb)[0]).toMatch(/grows more than 200 times when unpacked/);
    const big = patch(zipSync({ "x.md": enc("x") }, { level: 0 }), (_n, v, at) => v.setUint32(at + 24, 17 * 1024 * 1024, true));
    expect(problemsOf(big)[0]).toMatch(/17 MB unpacked; one file can be at most 16 MB/);
  });

  it("a file that says it is smaller than it is never unpacks past what it said", () => {
    const zip = patch(zipSync({ "a.md": enc("a".repeat(100_000)) }), (_n, v, at) => v.setUint32(at + 24, 1000, true));
    expect(problemsOf(zip)[0]).toMatch(/can't be unpacked \(it is damaged, or larger than the zip says\)/);
  });

  it("refuses damaged files (checksum), password-protected ones, unknown packing, duplicates, and things that aren't zips", () => {
    expect(problemsOf(patch(zipSync({ "a.md": enc("hello") }), (_n, v, at) => v.setUint32(at + 16, 1, true)))[0]).toMatch(/doesn't unpack to what the zip says/);
    expect(problemsOf(patch(zipSync({ "a.md": enc("hello") }), (_n, v, at) => v.setUint16(at + 8, 1, true)))[0]).toMatch(/password-protected/);
    expect(problemsOf(patch(zipSync({ "a.md": enc("hello") }), (_n, v, at) => v.setUint16(at + 10, 12, true)))[0]).toMatch(/packed in a way Alembic can't open/);
    expect(problemsOf(zipSync({ "a.md": enc("1"), "./a.md": enc("2") } as Zippable))[0]).toMatch(/in the zip twice/);
    expect(problemsOf(enc("PK not really a zip"))[0]).toMatch(/isn't a zip archive/);
    expect(problemsOf(zipSync({ "empty/": new Uint8Array(0) } as Zippable))[0]).toMatch(/no files in it/);
  });

  it("lists a damaged file together with the other problems (found by the blind round: one per try before)", () => {
    const z = patch(zipSync({ "a.md": enc("hello"), "b.md": enc("world") }), (n, v, at) => {
      if (n === "a.md") v.setUint16(at + 8, 1, true); // password-protected
      if (n === "b.md") v.setUint32(at + 16, 1, true); // damaged (checksum)
    });
    const problems = problemsOf(z);
    expect(problems.some((p) => /a\.md.*password-protected/.test(p))).toBe(true);
    expect(problems.some((p) => /b\.md.*doesn't unpack to what the zip says/.test(p))).toBe(true);
  });
});

describe("readCourseZip for a course brought back from a computer (hand-out-v3 §10)", () => {
  it("takes a larger file count when asked, and still refuses past it", () => {
    const files: Zippable = {};
    for (let i = 0; i <= BRING_IN_MAX_FILES; i++) files[`f/${i}.md`] = new TextEncoder().encode("x");
    const z = zipSync(files);
    expect(readCourseZip(z).ok).toBe(false);
    expect(readCourseZip(z, { maxFiles: BRING_IN_MAX_FILES + 1 }).ok).toBe(true);
    expect(readCourseZip(z, { maxFiles: BRING_IN_MAX_FILES })).toMatchObject({ ok: false, problems: [`The zip holds ${BRING_IN_MAX_FILES + 1} files; at most ${BRING_IN_MAX_FILES} can be brought in.`] });
  });
});
