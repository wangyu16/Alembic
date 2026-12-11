/**
 * The file drive's pure plans (docs/specs/v3/file-drive-v3.md): names (D3), folders (D4), moves, renames and deletes as
 * lists of moves and deletes from the version seen (D1), the bounds (D7), the places' own rules (D2), and adversarial
 * cases: traversal, a folder into itself, crossing between Private and a public place.
 */
import { describe, expect, it } from "vitest";
import {
  checkDriveName, driveCrossing, driveFolders, driveTargetFolder, driveZipSelection, freeDriveName, planDriveDelete, planDriveMove, planDriveRename,
  DRIVE_MAX_ITEMS, type DriveItem, type DrivePlace, type DriveTree,
} from "./file-drive";

const S = (n: number) => String(n % 10).repeat(40);
const PRIVATE: DrivePlace = { key: "private", root: "private/files", visibility: "private", fixedFolders: null, maxDepth: 6, companions: true };
const MEDIA: DrivePlace = {
  key: "media", root: "assets", visibility: "public", fixedFolders: null, maxDepth: 6, companions: true,
  refuses: (name, size) => (/\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? (size !== null && size > 4_000_000 ? "larger than 4 MB" : null) : "not a picture"),
};
const TERM: DrivePlace = {
  key: "term:fall", root: "current/fall/files", visibility: "public", fixedFolders: ["current/fall/files/hw1", "current/fall/files/exam1"], maxDepth: 1, companions: false,
  refuses: (name) => (/\.(pdf|docx|png)$/i.test(name) ? null : "not a kind students can get here"),
};

function tree(paths: string[]): DriveTree {
  return new Map(paths.map((p, k) => [p, { sha: S(k + 1), size: 1000 }]));
}
const T = tree([
  "private/files/Syllabus.pdf",
  "private/files/Exams/Midterm.pdf",
  "private/files/Exams/2025/Final.pdf",
  "private/files/Exams/2025/Key.docx",
  "private/files/Textbooks/chem.pdf",
  "private/files/Notes",
  "private/files/Notes2/plan.md",
  "assets/ch1/fig.png",
  "assets/ch1/fig.png.about.json",
  "assets/ch2/other.png",
  "current/fall/files/hw1/hw1.pdf",
  "private/instructor/key.md",
  "pages/home.md",
]);
const file = (path: string): DriveItem => ({ kind: "file", path, sha: T.get(path)!.sha });
const folder = (path: string): DriveItem => ({ kind: "folder", path });

describe("names (D3)", () => {
  it("takes a plain name as typed (spaces tidied) and refuses what can't be a name, in words", () => {
    expect(checkDriveName("  Final  exam .pdf ")).toEqual({ ok: true, name: "Final exam .pdf" });
    expect(checkDriveName("Übung 1 – Lösung")).toEqual({ ok: true, name: "Übung 1 – Lösung" });
    for (const bad of ["", "  ", "a/b", "a\\b", "..", "../x", "a..b", ".hidden", "x\u0000", "x\ny", "a​b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", "100%", "x".repeat(121)]) {
      const r = checkDriveName(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/[A-Z].*[.:]/);
    }
    expect(checkDriveName("x".repeat(120)).ok).toBe(true);
    expect(checkDriveName("é".repeat(120)).ok).toBe(true); // characters, not bytes
  });

  it("a taken name gets (2), (3) … keeping its ending, compared without letter case", () => {
    expect(freeDriveName("a.pdf", new Set())).toBe("a.pdf");
    expect(freeDriveName("a.pdf", new Set(["a.pdf"]))).toBe("a (2).pdf");
    expect(freeDriveName("A.PDF", new Set(["a.pdf", "a (2).pdf"]))).toBe("A (3).PDF");
    expect(freeDriveName("a (2).pdf", new Set(["a (2).pdf"]))).toBe("a (3).pdf");
    expect(freeDriveName("Notes", new Set(["notes"]))).toBe("Notes (2)");
  });
});

describe("folders (D4)", () => {
  it("lists every folder that holds a file, nested", () => {
    expect([...driveFolders(PRIVATE, T)].sort()).toEqual(["private/files/Exams", "private/files/Exams/2025", "private/files/Notes2", "private/files/Textbooks"]);
    expect([...driveFolders(TERM, T)].sort()).toEqual(["current/fall/files/exam1", "current/fall/files/hw1"]);
  });

  it("a target folder: existing ones in their own letter case, new parts must be names, never deeper than 6, never a file's name", () => {
    expect(driveTargetFolder(PRIVATE, T, "private/files/exams/2025")).toEqual({ ok: true, folder: "private/files/Exams/2025" });
    expect(driveTargetFolder(PRIVATE, T, "private/files/Exams/2026")).toEqual({ ok: true, folder: "private/files/Exams/2026" });
    expect(driveTargetFolder(PRIVATE, T, "private/files")).toEqual({ ok: true, folder: "private/files" });
    expect(driveTargetFolder(PRIVATE, T, "private/files/a/b/c/d/e/f").ok).toBe(true);
    expect(driveTargetFolder(PRIVATE, T, "private/files/a/b/c/d/e/f/g").ok).toBe(false);
    expect(driveTargetFolder(PRIVATE, T, "private/files/notes").ok).toBe(false); // a file is named so
    for (const bad of ["private/files/../instructor", "private/files/./x", "private/files//x", "private/instructor", "private/filesX/a", "assets/ch1", "/private/files/x", "private/files/a%2f..", "private/files/.git", "private/files/a:b"]) {
      expect(driveTargetFolder(PRIVATE, T, bad).ok, bad).toBe(false);
    }
    // Fixed folders: only those.
    expect(driveTargetFolder(TERM, T, "current/fall/files/hw1").ok).toBe(true);
    expect(driveTargetFolder(TERM, T, "current/fall/files").ok).toBe(false);
    expect(driveTargetFolder(TERM, T, "current/fall/files/new").ok).toBe(false);
  });
});

describe("move (D1, D3, D4)", () => {
  it("files into a folder, by blob from the version seen; a taken name gets (2) and is said", () => {
    const r = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [file("private/files/Syllabus.pdf"), file("private/files/Textbooks/chem.pdf")], folder: "private/files/Exams/2025" });
    expect(r).toMatchObject({ ok: true, files: 2, deletes: [], renamed: [] });
    if (r.ok) expect(r.moves).toEqual([
      { from: "private/files/Syllabus.pdf", to: "private/files/Exams/2025/Syllabus.pdf", sha: T.get("private/files/Syllabus.pdf")!.sha },
      { from: "private/files/Textbooks/chem.pdf", to: "private/files/Exams/2025/chem.pdf", sha: T.get("private/files/Textbooks/chem.pdf")!.sha },
    ]);
    const t2 = new Map(T);
    t2.set("private/files/Exams/2025/syllabus.PDF", { sha: S(9) });
    const r2 = planDriveMove({ tree: t2, from: PRIVATE, to: PRIVATE, items: [file("private/files/Syllabus.pdf")], folder: "private/files/Exams/2025" });
    expect(r2).toMatchObject({ ok: true, renamed: [{ from: "private/files/Syllabus.pdf", to: "private/files/Exams/2025/Syllabus (2).pdf" }] });
  });

  it("a folder with everything in it (nested), into another; into a new folder; up to the root", () => {
    const r = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams")], folder: "private/files/Textbooks" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.moves.map((m) => m.to).sort()).toEqual(["private/files/Textbooks/Exams/2025/Final.pdf", "private/files/Textbooks/Exams/2025/Key.docx", "private/files/Textbooks/Exams/Midterm.pdf"]);
    const up = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams/2025")], folder: "private/files" });
    expect(up.ok && up.moves.map((m) => m.to).sort()).toEqual(["private/files/2025/Final.pdf", "private/files/2025/Key.docx"]);
    const fresh = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [file("private/files/Syllabus.pdf")], folder: "private/files/Archive/Old" });
    expect(fresh.ok && fresh.moves[0]!.to).toBe("private/files/Archive/Old/Syllabus.pdf");
  });

  it("[adversarial] a folder never into itself or one of its own folders", () => {
    for (const into of ["private/files/Exams", "private/files/Exams/2025", "private/files/exams/2025/deeper"]) {
      const r = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams")], folder: into });
      expect(r.ok, into).toBe(false);
    }
  });

  it("refuses: deeper than 6, a file changed or gone meanwhile, nothing to do", () => {
    const t2 = new Map(T);
    t2.set("private/files/Textbooks/Exams/x.pdf", { sha: S(8) });
    // A folder (or a file) of its name there: the folder goes as "Exams (2)", never merged (as a file gets "name (2)").
    const merged = planDriveMove({ tree: t2, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams")], folder: "private/files/Textbooks" });
    expect(merged).toMatchObject({ ok: true, renamed: [{ from: "private/files/Exams", to: "private/files/Textbooks/Exams (2)", folder: true }] });
    expect(merged.ok && merged.moves.map((m) => m.to).sort()).toEqual(["private/files/Textbooks/Exams (2)/2025/Final.pdf", "private/files/Textbooks/Exams (2)/2025/Key.docx", "private/files/Textbooks/Exams (2)/Midterm.pdf"]);
    expect(merged.ok && merged.moves.some((m) => m.to.startsWith("private/files/Textbooks/Exams/"))).toBe(false);
    const t3 = new Map(T);
    t3.set("private/files/Textbooks/exams", { sha: S(8) });
    expect(planDriveMove({ tree: t3, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams")], folder: "private/files/Textbooks" })).toMatchObject({ ok: true, renamed: [{ to: "private/files/Textbooks/Exams (2)" }] });
    // A folder whose name looks like it has an ending keeps it whole: "v1.5" → "v1.5 (2)".
    const t4 = new Map(T);
    t4.set("private/files/v1.5/a.pdf", { sha: S(8) });
    t4.set("private/files/Textbooks/v1.5/b.pdf", { sha: S(9) });
    expect(planDriveMove({ tree: t4, from: PRIVATE, to: PRIVATE, items: [folder("private/files/v1.5")], folder: "private/files/Textbooks" })).toMatchObject({ ok: true, moves: [{ to: "private/files/Textbooks/v1.5 (2)/a.pdf" }] });
    // Exams holds 2025/: moved to depth 5 it would reach 7.
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams")], folder: "private/files/a/b/c/d/e" })).toMatchObject({ ok: false, message: expect.stringMatching(/6 levels/) });
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [{ kind: "file", path: "private/files/Syllabus.pdf", sha: S(7) }], folder: "private/files/Exams" })).toMatchObject({ ok: false, message: expect.stringMatching(/changed meanwhile/) });
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [{ kind: "file", path: "private/files/Gone.pdf", sha: S(1) }], folder: "private/files/Exams" })).toMatchObject({ ok: false, message: expect.stringMatching(/no longer there/) });
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [file("private/files/Exams/Midterm.pdf")], folder: "private/files/Exams" })).toMatchObject({ ok: false, message: expect.stringMatching(/already there/) });
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [], folder: "private/files/Exams" }).ok).toBe(false);
  });

  it("[adversarial] never reaches outside the place: traversal, other places, items from elsewhere", () => {
    for (const path of ["private/instructor/key.md", "pages/home.md", "private/files/../instructor/key.md", "private/files", "assets/ch1/fig.png"]) {
      const r = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [{ kind: "file", path, sha: T.get(path)?.sha ?? S(1) }], folder: "private/files/Exams" });
      expect(r.ok, path).toBe(false);
    }
    for (const into of ["private/instructor", "private/files/../../pages", "pages", "", ".github/workflows"]) {
      expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [file("private/files/Syllabus.pdf")], folder: into }).ok, into).toBe(false);
    }
    expect(planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/../instructor")], folder: "private/files/Exams" }).ok).toBe(false);
  });

  it("a file inside a selected folder goes with the folder (no double move)", () => {
    const r = planDriveMove({ tree: T, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Exams"), file("private/files/Exams/Midterm.pdf")], folder: "private/files/Textbooks" });
    expect(r.ok && r.moves.length).toBe(3);
  });

  it("a picture's description travels with it, unseen; it isn't counted", () => {
    const r = planDriveMove({ tree: T, from: MEDIA, to: MEDIA, items: [file("assets/ch1/fig.png")], folder: "assets/ch2" });
    expect(r).toMatchObject({ ok: true, files: 1 });
    if (r.ok) expect(r.moves.map((m) => m.to)).toEqual(["assets/ch2/fig.png", "assets/ch2/fig.png.about.json"]);
  });

  it("[D7] at most 500 files in one change", () => {
    const big = new Map(T);
    for (let k = 0; k < DRIVE_MAX_ITEMS + 1; k++) big.set(`private/files/Big/f${k}.pdf`, { sha: S(k) });
    expect(planDriveMove({ tree: big, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Big")], folder: "private/files/Exams" })).toMatchObject({ ok: false, message: expect.stringMatching(/at most 500/) });
    big.delete("private/files/Big/f0.pdf");
    expect(planDriveMove({ tree: big, from: PRIVATE, to: PRIVATE, items: [folder("private/files/Big")], folder: "private/files/Exams" }).ok).toBe(true);
  });
});

describe("between places (D2, D6)", () => {
  it("says what the move makes of the files", () => {
    expect(driveCrossing(PRIVATE, MEDIA)).toBe("to-public");
    expect(driveCrossing(MEDIA, PRIVATE)).toBe("to-private");
    expect(driveCrossing(MEDIA, TERM)).toBeNull();
  });

  it("a place takes only what it may hold, said by name; nothing moves when one is refused", () => {
    const t2 = new Map(T);
    t2.set("private/files/pic.png", { sha: S(3), size: 1000 });
    t2.set("private/files/huge.png", { sha: S(4), size: 9_000_000 });
    expect(planDriveMove({ tree: t2, from: PRIVATE, to: MEDIA, items: [{ kind: "file", path: "private/files/pic.png", sha: S(3) }], folder: "assets/ch1" }).ok).toBe(true);
    const r = planDriveMove({ tree: t2, from: PRIVATE, to: MEDIA, items: [{ kind: "file", path: "private/files/pic.png", sha: S(3) }, { kind: "file", path: "private/files/huge.png", sha: S(4) }, file("private/files/Syllabus.pdf")], folder: "assets/ch1" });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Nothing was moved.*huge\.png.*4 MB.*Syllabus\.pdf.*not a picture/) });
  });

  it("into an item's folder of This semester (one level, the items only); a description is deleted there, not carried", () => {
    expect(planDriveMove({ tree: T, from: PRIVATE, to: TERM, items: [file("private/files/Syllabus.pdf")], folder: "current/fall/files/exam1" })).toMatchObject({ ok: true, moves: [{ to: "current/fall/files/exam1/Syllabus.pdf" }] });
    expect(planDriveMove({ tree: T, from: PRIVATE, to: TERM, items: [folder("private/files/Textbooks")], folder: "current/fall/files/exam1" }).ok).toBe(false); // no folders inside an item
    expect(planDriveMove({ tree: T, from: PRIVATE, to: TERM, items: [file("private/files/Syllabus.pdf")], folder: "current/fall/files" }).ok).toBe(false);
    const t2 = new Map(T);
    t2.set("assets/ch1/pic.png", { sha: S(5) });
    t2.set("assets/ch1/pic.png.about.json", { sha: S(6) });
    const r = planDriveMove({ tree: t2, from: MEDIA, to: TERM, items: [{ kind: "file", path: "assets/ch1/pic.png", sha: S(5) }], folder: "current/fall/files/hw1" });
    expect(r).toMatchObject({ ok: true, moves: [{ to: "current/fall/files/hw1/pic.png" }], deletes: [{ path: "assets/ch1/pic.png.about.json" }] });
  });

  it("item folders are never moved, renamed or deleted from the drive", () => {
    expect(planDriveMove({ tree: T, from: TERM, to: TERM, items: [folder("current/fall/files/hw1")], folder: "current/fall/files/exam1" }).ok).toBe(false);
    expect(planDriveRename({ tree: T, place: TERM, item: folder("current/fall/files/hw1"), name: "x" }).ok).toBe(false);
    expect(planDriveDelete({ tree: T, place: TERM, items: [folder("current/fall/files/hw1")] }).ok).toBe(false);
  });
});

describe("rename", () => {
  it("a file keeps its ending; a taken name is refused, not given (2); a letter-case change is a rename", () => {
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Course outline.pdf" })).toMatchObject({ ok: true, moves: [{ from: "private/files/Syllabus.pdf", to: "private/files/Course outline.pdf" }] });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Course outline.PDF" }).ok).toBe(true);
    // The ending left out is kept for the person ("beta" → "beta.txt"); only ANOTHER ending is refused.
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Course outline" })).toMatchObject({ ok: true, name: "Course outline.pdf", moves: [{ to: "private/files/Course outline.pdf" }] });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Course outline.docx" })).toMatchObject({ ok: false, message: expect.stringMatching(/Keep its ending “\.pdf”/) });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "x.svg" }).ok).toBe(false);
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Syllabus" })).toMatchObject({ ok: false, message: "That is its name already." });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "x".repeat(118) }).ok).toBe(false); // with its ending, too long
    // A file can't take a folder's name (a file without an ending: nothing is added).
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Notes"), name: "exams" })).toMatchObject({ ok: false });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "notes.pdf" }).ok).toBe(true);
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "syllabus.pdf" })).toMatchObject({ ok: true, moves: [{ to: "private/files/syllabus.pdf" }] });
    expect(planDriveRename({ tree: T, place: PRIVATE, item: file("private/files/Syllabus.pdf"), name: "Syllabus.pdf" })).toMatchObject({ ok: false, message: "That is its name already." });
  });

  it("a folder's rename moves every file in it; never onto a taken name; never a path (traversal)", () => {
    const r = planDriveRename({ tree: T, place: PRIVATE, item: folder("private/files/Exams"), name: "Tests" });
    expect(r.ok && r.moves.map((m) => m.to).sort()).toEqual(["private/files/Tests/2025/Final.pdf", "private/files/Tests/2025/Key.docx", "private/files/Tests/Midterm.pdf"]);
    expect(planDriveRename({ tree: T, place: PRIVATE, item: folder("private/files/Exams"), name: "textbooks" }).ok).toBe(false);
    for (const bad of ["../instructor", "a/b", "..", ".git", "x\u0000"]) expect(planDriveRename({ tree: T, place: PRIVATE, item: folder("private/files/Exams"), name: bad }).ok, bad).toBe(false);
  });

  it("a picture renamed carries its description; a term file's name must be one the place takes", () => {
    expect(planDriveRename({ tree: T, place: MEDIA, item: file("assets/ch1/fig.png"), name: "gas law.png" })).toMatchObject({ ok: true, moves: [{ to: "assets/ch1/gas law.png" }, { to: "assets/ch1/gas law.png.about.json" }] });
  });
});

describe("delete", () => {
  it("files (with their descriptions) and folders (everything in them), each from the version seen", () => {
    expect(planDriveDelete({ tree: T, place: MEDIA, items: [file("assets/ch1/fig.png")] })).toMatchObject({ ok: true, files: 1, deletes: [{ path: "assets/ch1/fig.png" }, { path: "assets/ch1/fig.png.about.json" }] });
    const r = planDriveDelete({ tree: T, place: PRIVATE, items: [folder("private/files/Exams"), file("private/files/Syllabus.pdf")] });
    expect(r.ok && r.deletes.map((d) => d.path).sort()).toEqual(["private/files/Exams/2025/Final.pdf", "private/files/Exams/2025/Key.docx", "private/files/Exams/Midterm.pdf", "private/files/Syllabus.pdf"]);
    expect(planDriveDelete({ tree: T, place: PRIVATE, items: [{ kind: "file", path: "private/instructor/key.md", sha: T.get("private/instructor/key.md")!.sha }] }).ok).toBe(false);
  });
});

describe("zip", () => {
  it("expands folders, leaves descriptions out, names relative to what they share; bounded", () => {
    const z = driveZipSelection(PRIVATE, T, ["private/files/Exams/"]);
    expect(z.ok && z.files.map((f) => f.name)).toEqual(["2025/Final.pdf", "2025/Key.docx", "Midterm.pdf"]);
    const one = driveZipSelection(MEDIA, T, ["assets/ch1/"]);
    expect(one.ok && one.files.map((f) => f.name)).toEqual(["fig.png"]);
    expect(driveZipSelection(PRIVATE, T, ["private/instructor/key.md"]).ok).toBe(false);
    expect(driveZipSelection(PRIVATE, T, ["private/files/../instructor/"]).ok).toBe(false);
    const big = new Map<string, { sha: string; size: number }>();
    for (let k = 0; k < 3; k++) big.set(`private/files/x${k}.bin`, { sha: S(k), size: 100 * 1024 * 1024 });
    expect(driveZipSelection(PRIVATE, big, ["private/files/x0.bin", "private/files/x1.bin", "private/files/x2.bin"]).ok).toBe(false);
  });
});

describe("Bring them back (a delete's History line)", () => {
  it("each file back in its folder; a name taken now gets (2); the very same bytes in the course now (moved or renamed since) are never made twice; a description comes back beside its picture", async () => {
    const { planDriveBringBack } = await import("./file-drive");
    const now = tree(["private/files/Exams/Midterm.pdf", "assets/ch1/fig.png"]); // shas S(1), S(2)
    const r = planDriveBringBack({
      tree: now,
      deleted: [
        { path: "private/files/Exams/Midterm.pdf", sha: S(7), size: 5 }, // another file has its name now
        { path: "private/files/Exams/Key.docx", sha: S(8), size: 5 },
        { path: "private/files/Old/notes.txt", sha: S(1), size: 5 }, // its bytes are the course's Midterm.pdf now: there already
        { path: "assets/ch1/fig.png", sha: S(9), size: 5 },
        { path: "assets/ch1/fig.png.about.json", sha: S(6), size: 5 },
      ],
    });
    expect(r).toMatchObject({ ok: true, already: ["private/files/Exams/Midterm.pdf"] });
    if (!r.ok) return;
    expect(r.files.map((f) => [f.path, f.from])).toEqual([
      ["assets/ch1/fig (2).png", "assets/ch1/fig.png"],
      ["assets/ch1/fig (2).png.about.json", "assets/ch1/fig.png.about.json"],
      ["private/files/Exams/Key.docx", "private/files/Exams/Key.docx"],
      ["private/files/Exams/Midterm (2).pdf", "private/files/Exams/Midterm.pdf"],
    ]);
    expect(r.renamed).toEqual([{ from: "assets/ch1/fig.png", to: "assets/ch1/fig (2).png" }, { from: "private/files/Exams/Midterm.pdf", to: "private/files/Exams/Midterm (2).pdf" }]);
  });

  it("[adversarial] all back already: refused in words; a page or a path that isn't one is never brought back here", async () => {
    const { planDriveBringBack } = await import("./file-drive");
    const now = tree(["private/files/a.pdf"]);
    expect(planDriveBringBack({ tree: now, deleted: [{ path: "private/files/b.pdf", sha: S(1), size: 1 }] })).toMatchObject({ ok: false, message: expect.stringMatching(/in the course already/) });
    expect(planDriveBringBack({ tree: now, deleted: [{ path: "private/files/../instructor/x.pdf", sha: S(5), size: 1 }, { path: "private/files/p.md", sha: S(6), size: 1 }], isPage: (p) => p.endsWith(".md") }).ok).toBe(false);
  });
});
