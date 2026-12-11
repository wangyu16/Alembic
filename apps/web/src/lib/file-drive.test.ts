/**
 * The file drive on the web (docs/specs/v3/file-drive-v3.md): the course's places and what each takes in (D2, §1), the
 * pages a change touches (D5, D6: a file a public page uses never goes silently private; a file a page uses is never
 * deleted), History's one line (D1), download addresses (never outside a place), and the client's view (rows, filter,
 * shift range, selection, targets a folder can't go to, new folders).
 */
import { describe, expect, it } from "vitest";
import { planDriveMove, type DriveTree } from "@alembic/package-contract";
import { SITE_TYPES } from "@alembic/package-contract";
import { drivePlaces, driveRequestPath, driveSummary, linkDecision, sourcesMoved, termItemFolders } from "./file-drive-plan";
import { allFolders, blockedTargets, crumbs, newFolderPath, rangeKeys, rowsOf, selectedItems } from "@/components/file-drive/drive-view";
import type { DriveEntry, DrivePlaceView } from "./file-drive-types";

const def = [...SITE_TYPES.values()][0]!.definition;
const manifest = { addons: ["course-website"], terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "hw1", kind: "assignments", on: true }] }], currentTerm: "fall-2026" };
const places = drivePlaces({ def, manifest, privateLimitBytes: 25 * 1024 * 1024, paths: ["current/fall-2026/files/exam1/a.pdf"] });
const S = (n: number) => String(n % 10).repeat(40);

describe("the course's places (file-drive-v3 §1)", () => {
  it("Private → Files (private), Pictures & media (public), the private pages' pictures (private), each term's items (public)", () => {
    expect(places.get("private")).toMatchObject({ root: "private/files", visibility: "private", fixedFolders: null, maxDepth: 6 });
    expect(places.get("media")).toMatchObject({ root: "assets", visibility: "public", fixedFolders: null });
    expect(places.get("media-private")).toMatchObject({ root: "private/instructor/figures", visibility: "private" });
    expect(places.get("term:fall-2026")).toMatchObject({ root: "current/fall-2026/files", visibility: "public", maxDepth: 1 });
    // A term's folders: its items, and folders already there named as an item could be.
    expect(places.get("term:fall-2026")!.fixedFolders).toEqual(["current/fall-2026/files/hw1", "current/fall-2026/files/exam1"]);
    expect(termItemFolders(manifest, "fall-2026", ["current/fall-2026/files/../x/a.pdf", "current/fall-2026/files/a.pdf", "current/fall-2026/files/files/a.pdf"])).toEqual(["current/fall-2026/files/hw1"]);
    // No website: no term places.
    expect([...drivePlaces({ def, manifest: { ...manifest, addons: [] }, privateLimitBytes: 1, paths: [] }).keys()].some((k) => k.startsWith("term:"))).toBe(false);
  });

  it("[D2] each place takes only what it may hold, said in words", () => {
    const media = places.get("media")!, term = places.get("term:fall-2026")!, priv = places.get("private")!;
    expect(media.refuses!("a.png", 1000)).toBeNull();
    expect(media.refuses!("a.pdf", 1000)).toMatch(/pictures only/);
    expect(media.refuses!("a.png", 5_000_000)).toMatch(/at most/);
    expect(term.refuses!("a.pdf", 1000)).toBeNull();
    expect(term.refuses!("a.html", 1000)).toMatch(/can't be given/);
    expect(term.refuses!("a.svg", 1000)).toMatch(/can't be given/);
    expect(term.refuses!("a #1.pdf", 1000)).toMatch(/#/);
    expect(term.refuses!("a.pdf", 11 * 1024 * 1024)).toMatch(/at most 10 MB/);
    expect(priv.refuses!("anything.exe", 1000)).toBeNull();
    expect(priv.refuses!("big.zip", 30 * 1024 * 1024)).toMatch(/at most 25 MB/);
  });
});

describe("[D5] [D6] the pages a change touches", () => {
  const links = new Map<string, Set<string> | null>([
    ["units/gases/text.md", new Set(["assets/gases/fig.png"])],
    ["private/instructor/notes.md", new Set(["assets/gases/fig.png", "private/files/key.pdf"])],
    ["units/other/text.md", new Set(["assets/other.png"])],
    ["units/broken.md", null],
  ]);
  const move = (from: string, to: string) => ({ from, to, sha: S(1) });

  it("[adversarial] a file a public page uses can't silently go private: the public pages are named, private ones follow", () => {
    const d = linkDecision({ moves: [move("assets/gases/fig.png", "private/files/fig.png")], deletes: [], links, intoPrivate: true, mayWrite: () => true });
    expect(d.publicLinkers).toEqual(["units/gases/text.md"]);
    expect(d.rewrite).toEqual(["private/instructor/notes.md"]);
  });

  it("within a place every linking page follows; one this person can't change is named; one being moved carries its own", () => {
    const d = linkDecision({ moves: [move("assets/gases/fig.png", "assets/g/fig.png")], deletes: [], links, intoPrivate: false, mayWrite: (p) => !p.startsWith("private/") });
    expect(d).toEqual({ rewrite: ["units/gases/text.md"], usedByDeleted: [], publicLinkers: [], notYours: ["private/instructor/notes.md"] });
    const self = linkDecision({ moves: [move("units/gases/text.md", "units/x/text.md"), move("assets/gases/fig.png", "assets/g/fig.png")], deletes: [], links, intoPrivate: false, mayWrite: () => true });
    expect(self.rewrite).toEqual(["private/instructor/notes.md"]);
  });

  it("[adversarial] a file a page uses is never deleted: the pages are named", () => {
    const d = linkDecision({ moves: [], deletes: ["private/files/key.pdf"], links, intoPrivate: false, mayWrite: () => true });
    expect(d.usedByDeleted).toEqual(["private/instructor/notes.md"]);
    expect(linkDecision({ moves: [], deletes: ["assets/unused.png"], links, intoPrivate: false, mayWrite: () => true }).usedByDeleted).toEqual([]);
  });

  it("[adversarial] a move from Private into a public place, end to end in the plan: kinds and the question come from the places", () => {
    const tree: DriveTree = new Map([["private/files/scan.png", { sha: S(2), size: 1000 }], ["private/files/notes.docx", { sha: S(3), size: 1000 }]]);
    const r = planDriveMove({ tree, from: places.get("private")!, to: places.get("media")!, items: [{ kind: "file", path: "private/files/notes.docx", sha: S(3) }], folder: "assets/gases" });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/notes\.docx.*pictures only/) });
    expect(planDriveMove({ tree, from: places.get("private")!, to: places.get("term:fall-2026")!, items: [{ kind: "file", path: "private/files/notes.docx", sha: S(3) }], folder: "current/fall-2026/files/hw1" }).ok).toBe(true);
  });
});

describe("[D1] History's one line", () => {
  const priv = places.get("private")!, media = places.get("media")!;
  it("says what moved where, in plain words", () => {
    expect(driveSummary({ op: "move", from: priv, to: priv, folder: "private/files/Exams/2025", items: 5, files: 5, only: null, links: 0 })).toBe("Moved 5 files to Exams / 2025");
    expect(driveSummary({ op: "move", from: priv, to: priv, folder: "private/files", items: 1, files: 1, only: "private/files/A/x.pdf", links: 0 })).toBe("Moved “x.pdf” to Private → Files");
    expect(driveSummary({ op: "move", from: priv, to: media, folder: "assets/gases", items: 2, files: 2, only: null, links: 1 })).toBe("Moved 2 files from Private → Files to Pictures & media · gases; links updated in 1 page");
    expect(driveSummary({ op: "rename", place: priv, was: "private/files/Exams", now: "Tests", folder: true, files: 12, links: 0 })).toBe("Renamed the folder “Exams” to “Tests” (12 files)");
    expect(driveSummary({ op: "delete", place: priv, files: 3, only: null, folder: null })).toBe("Deleted 3 files from Private → Files");
    expect(driveSummary({ op: "delete", place: media, files: 4, only: null, folder: "assets/old" })).toBe("Deleted the folder “old” (4 files) from Pictures & media");
    for (const line of [driveSummary({ op: "move", from: priv, to: priv, folder: "private/files/a", items: 1, files: 1, only: "private/files/b/c.pdf", links: 0 })]) {
      expect(line).not.toMatch(/commit|branch|repo|blob|path/i);
    }
  });
});

describe("downloads and sources", () => {
  it("[adversarial] a download names one course path by its parts; never traversal, never a part holding a slash", () => {
    expect(driveRequestPath(["private", "files", "Exams", "Final%20exam.pdf"])).toBe("private/files/Exams/Final exam.pdf");
    expect(driveRequestPath(["assets", "gases", "fig.png"])).toBe("assets/gases/fig.png");
    for (const raw of [[], ["x"], ["private", "files", ".."], ["private", "..", "instructor", "key.md"], ["private", "files%2F..%2Finstructor"], ["private", "a%5Cb"], ["private", "%E0%A4%A"], ["private", ""], "x", null, Array(17).fill("a")]) {
      expect(driveRequestPath(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("[D8] a source left behind by a move: a file named that moved, a folder named whose every file moved", () => {
    const moves = [{ from: "private/files/T/a.pdf", to: "private/files/U/a.pdf", sha: S(1) }, { from: "private/files/T/b.pdf", to: "private/files/U/b.pdf", sha: S(1) }];
    const paths = ["private/files/T/a.pdf", "private/files/T/b.pdf", "private/files/K/c.pdf"];
    expect(sourcesMoved(["private/files/T/", "private/files/K/", "private/files/T/a.pdf", "private/files/K/c.pdf"], moves, paths)).toEqual(["private/files/T/", "private/files/T/a.pdf"]);
    expect(sourcesMoved(["private/files/T/"], moves.slice(0, 1), paths)).toEqual([]); // the folder is still there
  });
});

describe("the drive's view (client)", () => {
  const place: DrivePlaceView = { key: "private", label: "Files", visibility: "private", root: "private/files", fixed: false, folders: [], maxDepth: 6 };
  const f = (path: string, at: string | null = null, size = 10): DriveEntry => ({ path, sha: S(path.length), size, at, href: `/x/${path}` });
  const files = [f("private/files/b.pdf", "2026-01-02", 30), f("private/files/A.pdf", "2026-01-03", 10), f("private/files/Exams/2025/Final.pdf"), f("private/files/Exams/Mid.pdf", null, 5)];
  const folders = allFolders(place, files, ["private/files/New"]);

  it("lists the open folder's folders first, then its files; sorts by name, date or size; the filter looks across the place", () => {
    expect(folders).toEqual(["private/files/Exams", "private/files/Exams/2025", "private/files/New"]);
    const rows = rowsOf({ place, files, folders, cwd: "private/files", filter: "", sort: "name", desc: false });
    expect(rows.map((r) => r.name)).toEqual(["Exams", "New", "A.pdf", "b.pdf"]);
    expect(rows.find((r) => r.name === "New")).toMatchObject({ kind: "folder", empty: true });
    expect(rowsOf({ place, files, folders, cwd: "private/files", filter: "", sort: "date", desc: true }).filter((r) => r.kind === "file").map((r) => r.name)).toEqual(["A.pdf", "b.pdf"]);
    expect(rowsOf({ place, files, folders, cwd: "private/files", filter: "", sort: "size", desc: true }).filter((r) => r.kind === "file").map((r) => r.name)).toEqual(["b.pdf", "A.pdf"]);
    const found = rowsOf({ place, files, folders, cwd: "private/files", filter: "final", sort: "name", desc: false });
    expect(found).toMatchObject([{ kind: "file", name: "Final.pdf", where: "Exams/2025" }]);
    expect(crumbs(place, "private/files/Exams/2025").map((c) => c.label)).toEqual(["Files", "Exams", "2025"]);
  });

  it("shift-click selects the range; a selection becomes items (new empty folders are none)", () => {
    const rows = rowsOf({ place, files, folders, cwd: "private/files", filter: "", sort: "name", desc: false });
    expect(rangeKeys(rows, "d:private/files/Exams", "f:private/files/b.pdf")).toEqual(["d:private/files/Exams", "d:private/files/New", "f:private/files/A.pdf", "f:private/files/b.pdf"]);
    expect(rangeKeys(rows, null, "f:private/files/b.pdf")).toEqual(["f:private/files/b.pdf"]);
    const items = selectedItems(new Set(["d:private/files/Exams", "d:private/files/New", "f:private/files/A.pdf", "f:private/files/gone.pdf"]), files, folders, ["private/files/New"]);
    expect(items).toEqual([{ kind: "folder", path: "private/files/Exams" }, { kind: "file", path: "private/files/A.pdf", sha: files[1]!.sha }]);
  });

  it("[adversarial] Move to… never offers a folder into itself, nor where everything already is", () => {
    const blocked = blockedTargets([{ kind: "folder", path: "private/files/Exams" }], folders);
    expect([...blocked].sort()).toEqual(["private/files", "private/files/Exams", "private/files/Exams/2025"]);
  });

  it("a new folder: a name (D3), free in the folder, not deeper than the place allows; never in a place of item folders", () => {
    expect(newFolderPath(place, "private/files", "Textbooks", folders, files)).toEqual({ ok: true, path: "private/files/Textbooks" });
    expect(newFolderPath(place, "private/files", "exams", folders, files).ok).toBe(false);
    expect(newFolderPath(place, "private/files", "a.PDF", folders, files).ok).toBe(false);
    for (const bad of ["..", "a/b", ".git", "", "x".repeat(121)]) expect(newFolderPath(place, "private/files", bad, folders, files).ok, bad).toBe(false);
    expect(newFolderPath(place, "private/files/1/2/3/4/5/6", "7", folders, files).ok).toBe(false);
    expect(newFolderPath({ ...place, fixed: true }, "private/files", "x", folders, files).ok).toBe(false);
  });
});
