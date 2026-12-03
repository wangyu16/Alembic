/**
 * The course's private files (owner 2026-12-03): the upload's checks (a name can't put a file outside private/files/,
 * the size limit, who may add), the download's headers (always an attachment, never a page the browser renders), the
 * places that serve course files to the browser (never a private file), and offline (never a private file).
 */
import { describe, expect, it } from "vitest";
import { attachmentDisposition, checkPrivateUpload, downloadHeaders, downloadType, sizeLabel } from "./private-file-upload";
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

  it("[PF.1] a replacement must name a file directly in private/files/; anything else is refused", () => {
    expect(ok({ replace: "private/files/Syllabus.pdf" })).toEqual({ ok: true, path: "private/files/Syllabus.pdf" });
    for (const replace of ["study-guide/gases.md", "private/instructor/key.md", "private/files/../../README.md", "private/files/a/b.pdf", "assets/x.png", "private/files", "private/files/", "/private/files/x.pdf", "private/files/%2e%2e"]) {
      expect(ok({ replace }).ok, replace).toBe(false);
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
