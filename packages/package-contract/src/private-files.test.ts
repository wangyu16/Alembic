/**
 * The course's private files (owner 2026-12-03): any kind of file under private/files/. Adversarial: a name can never
 * put a file outside private/files/, and a private file can never be classified as public, projected, or written to
 * the public repo by any of the contract's checks.
 */
import { describe, expect, it } from "vitest";
import {
  activeProfile, assertPathAllowedInEitherContract, assertPathAllowedInPublicRepo, assertPathAllowedInWorkingRepo, assertPublishWritable,
  can, canWritePath, clampPrivateFileMb, fileKind, inPrivateSpace, isPrivateFilesPath, isProjectable, mediaProblems, normalizePath,
  parseSiteType, privateFileName, privateFilePath, privatePageKinds, privatePagePath, privatePagesFolder, privatePageSlug, privatePageText,
  PRIVATE_FILE_DEFAULT_MB, PRIVATE_FILE_HARD_MAX_MB, repoForPath, siteType, DEFAULT_SITE_TYPE, spaceForPathV3, uniquePrivateFileName,
  privateFolderName, privateFileFolder, resolvePrivateFolder, MAX_FOLDER_BYTES, STARTER_PRIVATE_FOLDERS,
} from "./index";

const NASTY = [
  "../../etc/passwd", "..", ".", "...", "/abs/path.pdf", "C:\\Users\\me\\Report.docx", "a/b/c.pdf", "a\\..\\b.pdf",
  "%2e%2e%2fsecret.pdf", "..%2F..%2Fx", "name\u0000.pdf", "evil\u202Efdp.exe", "zero\u200Bwidth.txt", "\u0007bell.csv",
  "  spaced   name  .xlsx", ".bashrc", ".github", "...hidden", "CON", "a<b>:c\"d|e?f*.txt", "e\u0301cole.pdf",
  "x".repeat(400) + ".pdf", "é".repeat(200) + ".docx", "😀".repeat(80) + ".pptx", "", "   ", "private/files/../../public.md",
  "assets/x.png", "../study-guide/gases.md", "index.html", "x.svg", "payload.html", "script.js",
];

describe("private file names", () => {
  it("[PF.1] every name, however hostile, becomes one safe file directly in private/files/", () => {
    for (const raw of NASTY) {
      const name = privateFileName(raw);
      const path = privateFilePath(name);
      expect(() => normalizePath(path), raw).not.toThrow();
      expect(isPrivateFilesPath(path), raw).toBe(true);
      expect(path.split("/"), raw).toHaveLength(3);
      expect(name.startsWith("."), raw).toBe(false);
      expect(new TextEncoder().encode(name).length, raw).toBeLessThanOrEqual(120);
      expect(inPrivateSpace(path), raw).toBe(true);
      expect(() => assertPathAllowedInPublicRepo(path), raw).toThrow();
    }
  });

  it("keeps the name people gave, made safe", () => {
    expect(privateFileName("Syllabus Fall 2026.pdf")).toBe("Syllabus Fall 2026.pdf");
    expect(privateFileName("../../etc/passwd")).toBe("passwd");
    expect(privateFileName("C:\\Users\\me\\Report.docx")).toBe("Report.docx");
    expect(privateFileName(".bashrc")).toBe("bashrc");
    expect(privateFileName("..")).toBe("file");
    expect(privateFileName("")).toBe("file");
    expect(privateFileName("a<b>:c\"d|e?f*.txt")).toBe("a-b--c-d-e-f-.txt");
    expect(privateFileName("evil\u202Efdp.exe")).toBe("evilfdp.exe");
    expect(privateFileName("e\u0301cole.pdf")).toBe("\u00e9cole.pdf"); // NFC
    expect(privateFileName("x".repeat(400) + ".pdf").endsWith(".pdf")).toBe(true);
    expect(privateFileName("%2e%2e%2fsecret.pdf")).not.toContain("%");
  });

  it("a taken name gets (2), (3) …, whatever its letter case", () => {
    expect(uniquePrivateFileName("Report.pdf", [])).toBe("Report.pdf");
    expect(uniquePrivateFileName("Report.pdf", ["Report.pdf"])).toBe("Report (2).pdf");
    expect(uniquePrivateFileName("Report.pdf", ["report.PDF"])).toBe("Report (2).pdf");
    expect(uniquePrivateFileName("Report.pdf", ["Report.pdf", "Report (2).pdf"])).toBe("Report (3).pdf");
    expect(uniquePrivateFileName("Report (2).pdf", ["Report (2).pdf"])).toBe("Report (3).pdf");
    expect(uniquePrivateFileName("data.tar.gz", ["data.tar.gz"])).toBe("data (2).tar.gz");
    expect(uniquePrivateFileName("Makefile", ["Makefile"])).toBe("Makefile (2)");
    const long = privateFileName("y".repeat(300) + ".xlsx");
    const next = uniquePrivateFileName(long, [long]);
    expect(next).not.toBe(long);
    expect(() => normalizePath(privateFilePath(next))).not.toThrow();
    expect(new TextEncoder().encode(next).length).toBeLessThanOrEqual(120);
  });
});

describe("private files are any kind, and only there", () => {
  it("any kind of file is allowed in private/files/; text kinds stay text", () => {
    for (const n of ["a.pdf", "b.docx", "c.xlsx", "d.pptx", "e.zip", "f.exe", "g.html", "h.svg", "i.js", "j.png", "Makefile", "k.tar.gz"]) {
      expect(fileKind(`private/files/${n}`), n).toBe("file");
    }
    for (const n of ["a.md", "b.csv", "c.json", "d.txt", "e.slides.md"]) expect(fileKind(`private/files/${n}`), n).toBe("text");
    expect(mediaProblems("file", new Uint8Array([0, 1, 2]))).toEqual([]);
  });

  it("nowhere else: the same kinds stay refused in every other place", () => {
    for (const p of ["private/instructor/a.pdf", "assets/x/b.docx", "study-guide/c.html", "private/filesx/d.pdf", "files/e.pdf", "private/f.pdf", "private/exams/g.exe"]) {
      expect(fileKind(p), p).toBeNull();
    }
    expect(fileKind("assets/x/pic.png")).toBe("png"); // pictures elsewhere are unchanged
  });

  it("isPrivateFilesPath is the exact prefix, nothing looser", () => {
    expect(isPrivateFilesPath("private/files/a.pdf")).toBe(true);
    for (const p of ["private/files", "private/files/", "private/filesx/a", "Private/files/a", "./private/files/a", "/private/files/a", "assets/private/files/a", "private//files/a"]) {
      expect(isPrivateFilesPath(p), p).toBe(false);
    }
  });
});

describe("the two-repo boundary holds for private files", () => {
  const paths = ["private/files/answer-key.pdf", "private/files/grades.xlsx", "private/files/index.html", "private/files/notes.md", "private/files/data.csv", "private/files/Report (2).pdf"];
  it("[PF.2] never public, never projectable, never writable by Publish; always the private repo", () => {
    for (const p of paths) {
      expect(spaceForPathV3(p), p).toBe("private");
      expect(inPrivateSpace(p), p).toBe(true);
      expect(isProjectable(p), p).toBe(false);
      expect(() => assertPathAllowedInPublicRepo(p), p).toThrow();
      expect(() => assertPublishWritable(p, "unit"), p).toThrow();
      expect(() => assertPublishWritable(p, "generated"), p).toThrow();
      expect(() => assertPathAllowedInEitherContract(p, "public"), p).toThrow();
      expect(() => assertPathAllowedInEitherContract(p, "private")).not.toThrow();
      expect(() => assertPathAllowedInWorkingRepo(p)).not.toThrow();
      expect(repoForPath(p), p).toBe("private");
    }
  });

  it("people who edit private pages add them; only the owner and deputy delete them", () => {
    const p = "private/files/x.pdf";
    for (const r of ["owner", "deputy", "co-author"] as const) expect(canWritePath(r, p), r).toBe(true);
    expect(canWritePath("none", p)).toBe(false);
    expect(can("owner", "delete.private")).toBe(true);
    expect(can("deputy", "delete.private")).toBe(true);
    expect(can("co-author", "delete.private")).toBe(false);
  });

  it("[PF.2] is Alembic's own place: in every course's private subfolders, and no type definition may place anything there", () => {
    expect(activeProfile.privateSubfolders).toContain("files");
    expect(activeProfile.pathClass("private/files/x.pdf", "private")).toBe("private-editable");
    expect(activeProfile.pathClass("private/legacy/x.md", "private")).toBe("private-protected");
    const def = structuredClone(siteType(DEFAULT_SITE_TYPE).definition) as { private?: Array<{ path: string; who: string }> };
    def.private = [...(def.private ?? []), { path: "private/files/answers", who: "editor" }];
    const r = parseSiteType(def);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join("\n")).toMatch(/Alembic's own paths/);
  });
});

describe("the largest private file setting", () => {
  it("is a whole number of MB within 1…95, 25 when unset or unreadable", () => {
    expect(PRIVATE_FILE_DEFAULT_MB).toBe(25);
    expect(PRIVATE_FILE_HARD_MAX_MB).toBe(95);
    expect(clampPrivateFileMb(null)).toBe(25);
    expect(clampPrivateFileMb("abc")).toBe(25);
    expect(clampPrivateFileMb("40")).toBe(40);
    expect(clampPrivateFileMb(500)).toBe(95);
    expect(clampPrivateFileMb(0)).toBe(1);
    expect(clampPrivateFileMb(12.9)).toBe(12);
  });
});

describe("new private pages", () => {
  const def = siteType(DEFAULT_SITE_TYPE).definition;
  it("offers the page formats of the site type schema, and goes to the type's private place people edit", () => {
    expect(privatePageKinds(def).map((k) => [k.format, k.label, k.ext])).toEqual([["md", "Page", ".md"], ["slides", "Slides", ".slides.md"], ["paged", "Printable page", ".paged.md"]]);
    expect(privatePagesFolder(def)).toBe("private/instructor");
    expect(privatePagesFolder({ ...def, private: [] })).toBe("private/files");
  });

  it("names the file from the title, never twice, never outside the folder", () => {
    expect(privatePageSlug("Grading notes — Fall 2026!")).toBe("grading-notes-fall-2026");
    expect(privatePageSlug("../../etc")).toBe("etc");
    expect(privatePageSlug("Écoles")).toBe("ecoles");
    expect(privatePageSlug("!!!")).toBe("page");
    expect(privatePagePath(def, "slides", "Review", new Set())).toBe("private/instructor/review.slides.md");
    expect(privatePagePath(def, "md", "Review", new Set(["private/instructor/review.md"]))).toBe("private/instructor/review-2.md");
    for (const t of ["../x", "a/b", "%2e", ".hidden"]) {
      const p = privatePagePath(def, "paged", t, new Set());
      expect(p.split("/")).toHaveLength(3);
      expect(() => assertPathAllowedInPublicRepo(p)).toThrow();
      expect(canWritePath("co-author", p)).toBe(true);
    }
  });

  it("starts with its header (the carrier named) and its title", () => {
    expect(privatePageText("md", "Notes", "u1")).toBe("{{nyml\nkind: document\nformat: 1\ntitle: Notes\nuid: u1\n}}\n\n# Notes\n\n");
    expect(privatePageText("slides", "Deck", "u2")).toContain("carrier: slides\n");
    expect(privatePageText("paged", "Exam }} x\ny", "u3")).toContain("title: Exam } } x y\n");
  });
});

describe("private file folders (owner 2026-12-05): a folder is a tag, one level, never a way out", () => {
  it("[PF.9] every folder name, however hostile, is null (Unsorted) or exactly one safe segment inside private/files/", () => {
    const hostile = [...NASTY, "a/b", "a/../b", "../", "../..", "./", "....", "Unsorted", "UNSORTED", " unsorted ", "x".repeat(300),
      "😀".repeat(40), "\u0000", "\u202E", "tab\there", "line\nbreak", "private", "files", "instructor", "../instructor", "..\\sources"];
    for (const raw of hostile) {
      const folder = privateFolderName(raw);
      if (folder === null) continue;
      const path = privateFilePath(folder, privateFileName("x.pdf"));
      expect(() => normalizePath(path), raw).not.toThrow();
      expect(path.split("/"), raw).toHaveLength(4);
      expect(path.startsWith("private/files/"), raw).toBe(true);
      expect(isPrivateFilesPath(path), raw).toBe(true);
      expect(privateFileFolder(path), raw).toBe(folder);
      expect(folder, raw).not.toMatch(/[\\/%<>:"|?*\u0000-\u001f\u007f]/);
      expect(folder.startsWith(".") || folder.endsWith(".") || folder !== folder.trim() || folder.includes(".."), raw).toBe(false);
      expect(new TextEncoder().encode(folder).length, raw).toBeLessThanOrEqual(MAX_FOLDER_BYTES);
      expect(inPrivateSpace(path), raw).toBe(true);
      expect(() => assertPathAllowedInPublicRepo(path), raw).toThrow();
      expect(repoForPath(path), raw).not.toBe("public");
    }
  });

  it("[PF.9] the names people type", () => {
    expect(privateFolderName("Textbooks")).toBe("Textbooks");
    expect(privateFolderName("  My   documents ")).toBe("My documents");
    expect(privateFolderName("a/b")).toBe("a-b");
    expect(privateFolderName("..\\x")).toBe("-x");
    expect(privateFolderName("e\u0301tudes")).toBe("\u00e9tudes");
    expect(privateFolderName("evil\u202Ename")).toBe("evilname");
    for (const raw of ["", "   ", ".", "..", "...", "\u0000", "\u200B", "Unsorted", "unsorted", null, undefined]) expect(privateFolderName(raw), String(raw)).toBeNull();
    expect(new TextEncoder().encode(privateFolderName("é".repeat(100))!).length).toBeLessThanOrEqual(60);
    for (const s of STARTER_PRIVATE_FOLDERS) expect(privateFolderName(s)).toBe(s);
  });

  it("[PF.9] a file's folder: null directly in private/files/, the first part otherwise; never for other paths", () => {
    expect(privateFileFolder("private/files/a.pdf")).toBeNull();
    expect(privateFileFolder("private/files/Exams/a.pdf")).toBe("Exams");
    expect(privateFileFolder("private/files/A/B/c.pdf")).toBe("A"); // deeper (made outside Alembic): under its first part
    for (const p of ["private/instructor/x/a.pdf", "private/filesx/A/a.pdf", "assets/A/a.png", "private/files", "private/files/", ""]) expect(privateFileFolder(p), p).toBeNull();
  });

  it("[PF.9] privateFilePath keeps one level; the one-argument form is unchanged", () => {
    expect(privateFilePath("a.pdf")).toBe("private/files/a.pdf");
    expect(privateFilePath(null, "a.pdf")).toBe("private/files/a.pdf");
    expect(privateFilePath("Exams", "a.pdf")).toBe("private/files/Exams/a.pdf");
  });

  it("[PF.9] an existing folder is reused whatever its letter case", () => {
    expect(resolvePrivateFolder("exams", ["Exams", "Articles"])).toBe("Exams");
    expect(resolvePrivateFolder("New one", ["Exams"])).toBe("New one");
    expect(resolvePrivateFolder("", ["Exams"])).toBeNull();
    expect(resolvePrivateFolder("../Exams", ["Exams"])).toBe("-Exams");
  });
});
