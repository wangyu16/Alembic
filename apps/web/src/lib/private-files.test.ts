/**
 * The course's private files (owner 2026-12-03): the upload's checks (a name can't put a file outside private/files/,
 * the size limit, who may add), the download's headers (always an attachment, never a page the browser renders), the
 * places that serve course files to the browser (never a private file), and offline (never a private file).
 */
import { describe, expect, it } from "vitest";
import { attachmentDisposition, checkPrivateUpload, downloadHeaders, downloadType, planPrivateMove, privateFileRequestPath, sizeLabel } from "./private-file-upload";
import { assetUrlMap } from "./course-assets";
import { keepsPicture, keepsText } from "./offline/policy";
import { checkUpload } from "./upload";

const MB = 1024 * 1024;
const zero = { byPersonLastHour: 0, byCourseLastHour: 0, courseBytes: 0 };
const ok = (over: Partial<Parameters<typeof checkPrivateUpload>[0]> = {}) =>
  checkPrivateUpload({ name: "Syllabus.pdf", replace: null, taken: [], size: 1000, limitBytes: 25 * MB, role: "co-author", counts: zero, ...over });

describe("checkPrivateUpload", () => {
  it("[PF.1] a new file goes directly in private/files/ under a safe, free name", () => {
    expect(ok()).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    expect(ok({ taken: ["syllabus.pdf"] })).toEqual({ ok: true, path: "private/files/Syllabus (2).pdf" });
    for (const name of ["../../study-guide/gases.md", "../public.md", "/etc/passwd", "a/b/c.html", "..", "%2e%2e/x", "C:\\x\\..\\y.docx"]) {
      const r = ok({ name });
      expect(r.ok, name).toBe(true);
      if (r.ok) {
        expect(r.path.startsWith("private/files/"), name).toBe(true);
        expect(r.path.split("/"), name).toHaveLength(3);
      }
    }
  });

  it("[PF.1] a replacement must name a file in private/files/ or one folder in it; anything else is refused", () => {
    expect(ok({ replace: "private/files/Syllabus.pdf" })).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    expect(ok({ replace: "private/files/Exams/Midterm.pdf" })).toEqual({ ok: true, path: "private/files/Exams/Midterm.pdf" });
    for (const replace of ["study-guide/gases.md", "private/instructor/key.md", "private/files/../../README.md", "private/files/a/b/c.pdf", "assets/x.png", "private/files", "private/files/", "/private/files/x.pdf", "private/files/%2e%2e",
      "private/files/../instructor/key.md", "private/files/Exams/../../instructor/x.pdf", "private/files/.hidden/x.pdf", "private/files/Unsorted/x.pdf", "private/files/a:b/x.pdf", "private/files//x.pdf"]) {
      expect(ok({ replace }).ok, replace).toBe(false);
    }
  });

  it("[PF.9] a new file goes in the folder chosen (one level, safe name, free name in that folder); never anywhere else", () => {
    expect(ok({ folder: "Exams" })).toEqual({ ok: true, path: "private/files/Exams/Syllabus.pdf" });
    expect(ok({ folder: "" })).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    expect(ok({ folder: "Unsorted" })).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    // Same name: taken only within the folder it goes to.
    expect(ok({ folder: "Exams", taken: ["Syllabus.pdf"] })).toEqual({ ok: true, path: "private/files/Exams/Syllabus.pdf" });
    expect(ok({ folder: "Exams", taken: ["Exams/syllabus.pdf"] })).toEqual({ ok: true, path: "private/files/Exams/Syllabus (2).pdf" });
    expect(ok({ taken: ["Exams/Syllabus.pdf"] })).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    // An existing folder is reused whatever its letter case.
    expect(ok({ folder: "exams", taken: ["Exams/a.pdf"] })).toEqual({ ok: true, path: "private/files/Exams/Syllabus.pdf" });
    // A folder can't take a file's name.
    expect(ok({ folder: "Notes", taken: ["notes"] })).toMatchObject({ ok: false, status: 409 });
    for (const folder of ["..", "../instructor", "../../study-guide", "a/b", "a/../../x", "/abs", "\\x", "%2e%2e", "\u0000", "x".repeat(500), "private/instructor", "../../../.github/workflows"]) {
      for (const name of ["x.pdf", "../../y.pdf", "a/b.pdf"]) {
        const r = ok({ folder, name });
        expect(r.ok, `${folder} ${name}`).toBe(true);
        if (r.ok) {
          expect(r.path.startsWith("private/files/"), folder).toBe(true);
          expect(r.path.split("/").length, folder).toBeLessThanOrEqual(4);
          expect(r.path.split("/").slice(2).some((s) => s === ".." || s === "." || s === ""), folder).toBe(false);
        }
      }
    }
  });

  it("[PF.9] a move goes to one folder or Unsorted, from the version seen, under a free name; never anywhere else", () => {
    const S = (n: number) => String(n).repeat(40);
    const tree = [
      { path: "private/files/Syllabus.pdf", sha: S(1) }, { path: "private/files/Exams/Syllabus.pdf", sha: S(2) },
      { path: "private/files/Exams/Final.pdf", sha: S(3) }, { path: "private/files/A/B/deep.pdf", sha: S(4) }, { path: "private/files/Notes", sha: S(5) },
      { path: "private/instructor/key.md", sha: S(6) }, { path: "study-guide/gases.md", sha: S(7) },
    ];
    const mv = (from: string, sha: string, folder: unknown) => planPrivateMove({ from, sha, folder, tree });
    expect(mv("private/files/Syllabus.pdf", S(1), "Exams")).toEqual({ ok: true, to: "private/files/Exams/Syllabus (2).pdf" });
    expect(mv("private/files/Syllabus.pdf", S(1), "exams")).toEqual({ ok: true, to: "private/files/Exams/Syllabus (2).pdf" });
    expect(mv("private/files/Syllabus.pdf", S(1), "Textbooks")).toEqual({ ok: true, to: "private/files/Textbooks/Syllabus.pdf" });
    expect(mv("private/files/Exams/Final.pdf", S(3), "")).toEqual({ ok: true, to: "private/files/Final.pdf" });
    expect(mv("private/files/A/B/deep.pdf", S(4), "A")).toEqual({ ok: true, to: "private/files/A/deep.pdf" }); // a deeper file moves up into one level
    expect(mv("private/files/Syllabus.pdf", S(1), "")).toMatchObject({ ok: false, message: "It is already in Unsorted." });
    expect(mv("private/files/Exams/Final.pdf", S(3), "Exams")).toMatchObject({ ok: false });
    expect(mv("private/files/Syllabus.pdf", S(9), "Exams")).toMatchObject({ ok: false }); // changed meanwhile
    expect(mv("private/files/Gone.pdf", S(1), "Exams")).toMatchObject({ ok: false });
    expect(mv("private/files/Syllabus.pdf", S(1), "notes")).toMatchObject({ ok: false }); // a file's name
    for (const from of ["private/instructor/key.md", "study-guide/gases.md", "private/files/../instructor/key.md"]) expect(mv(from, S(6), "Exams").ok, from).toBe(false);
    for (const folder of ["..", "../instructor", "../../study-guide", "a/b", "/x", "\\..\\", "x".repeat(300), "\u0000", "private/instructor"]) {
      const r = mv("private/files/Syllabus.pdf", S(1), folder);
      if (r.ok) {
        expect(r.to.startsWith("private/files/"), folder).toBe(true);
        expect(r.to.split("/").length, folder).toBeLessThanOrEqual(4);
        expect(r.to.split("/").slice(2).some((x) => x === ".." || x === "." || x === ""), folder).toBe(false);
      }
    }
  });

  it("[PF.9] a download names one private file by the address's parts (old addresses still work); never anything else", () => {
    expect(privateFileRequestPath(["Syllabus.pdf"])).toBe("private/files/Syllabus.pdf");
    expect(privateFileRequestPath(["Syllabus%20Fall.pdf"])).toBe("private/files/Syllabus Fall.pdf");
    expect(privateFileRequestPath(["Exams", "Final.pdf"])).toBe("private/files/Exams/Final.pdf");
    expect(privateFileRequestPath(["A", "B", "deep.pdf"])).toBe("private/files/A/B/deep.pdf");
    for (const raw of [[], [".."], ["..", "instructor", "key.md"], ["Exams", ".."], ["%2e%2e", "x"], ["a%2Fb"], ["a%5Cb"], ["a/b"], ["%E0%A4%A"], [""], ["x\u0000"], "x", null, Array(9).fill("a")]) {
      expect(privateFileRequestPath(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("[PF.7] refuses over the limit (saying both sizes), empty files, and people who can't edit private pages", () => {
    const big = ok({ size: 30 * MB });
    expect(big).toMatchObject({ ok: false, status: 413 });
    if (!big.ok) expect(big.message).toMatch(/30 MB.*at most 25 MB/);
    expect(ok({ size: 25 * MB }).ok).toBe(true);
    expect(ok({ size: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(ok({ role: "none" })).toMatchObject({ ok: false, status: 403 });
    expect(ok({ counts: { ...zero, courseBytes: 999_999_999 } })).toMatchObject({ ok: false, status: 507 });
    expect(ok({ counts: { ...zero, byPersonLastHour: Infinity } })).toMatchObject({ ok: false, status: 429 });
  });

  it("[PF.3] the figures' upload never takes a private file (any kind there is the Private tab's own upload)", () => {
    for (const path of ["private/files/x.png", "private/files/x.pdf", "private/files/x.svg"]) {
      expect(checkUpload({ path, size: 10, role: "owner", counts: zero }), path).toMatchObject({ ok: false, status: 415 });
    }
    expect(checkUpload({ path: "private/instructor/figures/k/x.png", size: 10, role: "owner", counts: zero }).ok).toBe(true);
  });

  it("says sizes as people read them", () => {
    expect(sizeLabel(512)).toBe("512 bytes");
    expect(sizeLabel(2048)).toBe("2 KB");
    expect(sizeLabel(1.5 * MB)).toBe("1.5 MB");
    expect(sizeLabel(25 * MB)).toBe("25 MB");
  });
});

describe("downloads", () => {
  it("[PF.6] always an attachment, nosniff, sandboxed, not cached by others; pages and pictures that could run code are octet-stream", () => {
    const h = downloadHeaders("Report.pdf", 10);
    expect(h["content-type"]).toBe("application/pdf");
    expect(h["content-disposition"]).toMatch(/^attachment; /);
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["content-security-policy"]).toContain("sandbox");
    expect(h["cache-control"]).toBe("private, no-store");
    for (const n of ["a.html", "b.htm", "c.svg", "d.xhtml", "e.xml", "f.js", "g.mjs", "noext", "h.HTML", "i.svgz"]) expect(downloadType(n), n).toBe("application/octet-stream");
    expect(downloadType("x.docx")).toMatch(/wordprocessingml/);
    expect(downloadType("x.XLSX")).toMatch(/spreadsheetml/);
  });

  it("the file name can't break the header", () => {
    const d = attachmentDisposition('a"b;c\r\nSet-Cookie: x=1 é.pdf');
    expect(d).not.toMatch(/[\r\n]/);
    expect(d).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''/);
    expect(d).toContain("%C3%A9");
  });
});

describe("never shown in the browser or kept offline", () => {
  it("[PF.6] the editor's preview addresses never include a private file, even for people who may read private pages", () => {
    const m = assetUrlMap("pkg-1", [{ path: "private/files/pic.png", sha: "a".repeat(40) }, { path: "private/files/doc.pdf", sha: "b".repeat(40) }, { path: "private/instructor/figures/k/x.png", sha: "c".repeat(40) }], true, "secret");
    expect([...m.keys()]).toEqual(["private/instructor/figures/k/x.png"]);
  });

  it("[PF.8] offline: private files' pictures never; text pages among them only with instructor pages on", () => {
    const on = { instructor: true, mayPrivate: true };
    expect(keepsPicture("private/files/photo.png", on)).toBe(false);
    expect(keepsPicture("private/files/scan.jpg", on)).toBe(false);
    expect(keepsText("private/files/data.csv", on)).toBe(false); // not a page
    expect(keepsText("private/files/notes.md", on)).toBe(true);
    expect(keepsText("private/files/notes.md", { instructor: false, mayPrivate: true })).toBe(false);
  });
});
