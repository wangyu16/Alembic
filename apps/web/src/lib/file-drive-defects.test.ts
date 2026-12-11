/**
 * The file drive's browser check of 2026-12-10 (commit 25153169 on testing), one test per defect class: the drop target
 * (1), "Deleted files" (2), the upload's name check (4), new files appearing (5), rename's refusal and speed (6, with the
 * server's call counts in file-drive-server.test.ts), stale messages (7), the folder in the address (8), Move to… with no
 * destination chosen (9), History's real file names (10), and the wording (12). Pure where it can be; source scans where
 * the defect was in how the page is put together.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deleteRefusal, dropTargetOf, filesHere, folderParam, readSort, relOf, rowsOf } from "@/components/file-drive/drive-view";
import { deletedList, deletesOfRow, plainRefusal } from "./file-drive-plan";
import { applyQueuedPaths } from "./queued-paths-plan";
import { filesPlaceHref } from "./course-sections";
import { courseHistory } from "./course-history";
import type { DriveEntry, DrivePlaceView } from "./file-drive-types";

const SRC = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");
const S = (n: number) => String(n % 10).repeat(40);
const place: DrivePlaceView = { key: "private", label: "Private → Files", visibility: "private", root: "private/files", fixed: false, folders: [], maxDepth: 6 };
const entry = (path: string, extra: Partial<DriveEntry> = {}): DriveEntry => ({ path, sha: S(path.length), size: 10, at: null, href: `/x/${path}`, ...extra });

/** A tiny stand-in for the element under the pointer: its `data-drop` ancestors, nearest first. */
const el = (...chain: Array<string | null>): EventTarget => ({
  closest: (sel: string) => {
    expect(sel).toBe("[data-drop]");
    const hit = chain.find((x) => x !== null);
    return hit === undefined ? null : { getAttribute: () => hit };
  },
}) as unknown as EventTarget;

describe("[1] the drop target is what is under the pointer at the drop", () => {
  it("an empty folder (kept on this device) is a target; a crumb is; the list is the folder open", () => {
    expect(dropTargetOf(el("private/files/Week 1"), "rows", "private/files")).toBe("private/files/Week 1");
    expect(dropTargetOf(el("private/files"), "rows", "private/files/Week 1")).toBe("private/files");
    expect(dropTargetOf(el("private/files/A"), "files", "private/files/A")).toBe("private/files/A");
  });
  it("[adversarial] a file row is no target for rows (nothing moves); for files from the computer it is the folder open; nothing under the pointer: nothing", () => {
    expect(dropTargetOf(el(""), "rows", "private/files")).toBeNull();
    expect(dropTargetOf(el(""), "files", "private/files/A")).toBe("private/files/A");
    expect(dropTargetOf(el(), "rows", "private/files")).toBeNull();
    expect(dropTargetOf(null, "files", "private/files")).toBeNull();
  });
  it("dragging never changes the selection (the bar would push the list under the pointer), and the drop never reads a hover left from before", () => {
    const src = read("components/file-drive/file-drive.tsx");
    const start = src.slice(src.indexOf("onDragStart:"), src.indexOf("onDragEnd:"));
    expect(start).not.toMatch(/setSelected/);
    const drop = src.slice(src.indexOf("onDrop: (e: DragEvent)"), src.indexOf("const dragRow"));
    expect(drop).toMatch(/dropTargetOf\(e\.target/);
    expect(drop).not.toMatch(/folder: over/);
  });
});

describe("[2] Deleted files: what was really deleted", () => {
  const tree = new Map([["private/files/Course readings/delta-notes.txt", S(4)], ["private/files/alpha-two.txt", S(1)], ["assets/piston.png", S(7)]]);
  const rows = [
    // Newest first. A folder deleted with its two files.
    { at: "2026-12-10T17:53:00Z", payload: { files: [{ path: "private/files/Week 1/a.pdf", baseVersion: null, text: null, baseBlob: S(5) }, { path: "private/files/Week 1/b.pdf", baseVersion: null, text: null, baseBlob: S(6) }] }, result: {} },
    // A move out of Private (piston.png to Pictures & media): never a delete.
    { at: "2026-12-10T17:52:00Z", payload: { files: [{ path: "assets/piston.png", baseVersion: null, text: null, movedFrom: "private/files/piston.png", baseBlob: S(7) }] }, result: { files: [{ path: "assets/piston.png", outcome: "landed", movedFrom: "private/files/piston.png" }] } },
    // A rename (delta.txt → delta-notes.txt), compacted to paths only: its result says it was a move.
    { at: "2026-12-10T17:50:00Z", payload: { files: [{ path: "private/files/delta-notes.txt" }], compacted: { v: 1 } }, result: { files: [{ path: "private/files/delta-notes.txt", outcome: "landed", movedFrom: "private/files/delta.txt" }] } },
    // A delete of a file whose bytes came back under another name since.
    { at: "2026-12-10T17:40:00Z", payload: { files: [{ path: "private/files/alpha (2).txt", baseVersion: null, text: null, baseBlob: S(1) }] }, result: {} },
    // An upload, a page's save: not deletes.
    { at: "2026-12-10T17:30:00Z", payload: { files: [{ path: "private/files/new.pdf", baseVersion: null, text: null, blob: { sha: S(8), size: 1 } }, { path: "private/notes.md", baseVersion: null, text: "x" }] }, result: {} },
  ];
  it("a folder's delete lists each file; a move or rename is never a deletion; a file back under another name isn't listed", () => {
    expect(deletedList({ rows, root: "private/files", tree, isPage: (p) => p.endsWith(".md") }).map((d) => d.path)).toEqual(["private/files/Week 1/a.pdf", "private/files/Week 1/b.pdf"]);
  });
  it("[adversarial] a delete's own row: deletes only (never a move's old place, an upload, a text, a compacted text's version)", () => {
    expect(deletesOfRow({ files: [{ path: "a", text: null, movedFrom: "b" }, { path: "c", text: null, blob: { sha: S(1) } }, { path: "d", version: "v" }, { path: "e", text: "t" }, { path: "f", text: null }] }, null)).toEqual([{ path: "f", sha: null }]);
    expect(deletesOfRow(null, null)).toEqual([]);
    expect(deletesOfRow({ files: "nope" }, null)).toEqual([]);
  });
  it("the page reads deletes from the course's own changes, never the upload ledger's old paths", () => {
    const page = read("app/workspace/[packageId]/(studio)/s/private/[part]/page.tsx");
    const deleted = page.slice(page.indexOf("// Deleted:"), page.indexOf("// Sources the teacher registers"));
    expect(deleted).toMatch(/deletedList\(/);
    expect(deleted).not.toMatch(/ledger\.|course_blobs/);
  });
});

describe("[4] an upload's name check reads the folder as it is now", () => {
  it("a file moved away (landed, or still on its way) frees its name; one being added takes it; one deleted frees it", () => {
    const now = ["private/files/Readings/Week 1/Day 1/alpha.txt", "private/files/beta.txt"];
    expect(applyQueuedPaths(now, [])).not.toContain("private/files/alpha.txt");
    expect(applyQueuedPaths(now, [{ path: "private/files/X/beta.txt", gone: false, movedFrom: "private/files/beta.txt" }])).not.toContain("private/files/beta.txt");
    expect(applyQueuedPaths(now, [{ path: "private/files/gamma.txt", gone: false }])).toContain("private/files/gamma.txt");
    expect(applyQueuedPaths(now, [{ path: "private/files/beta.txt", gone: true }])).not.toContain("private/files/beta.txt");
  });
  it("[adversarial] the stores never take a name as taken from the upload ledger's paths of the last hour", () => {
    for (const f of ["lib/private-file-store.ts", "lib/term-file-store-server.ts"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/course_blobs where package_id = \$1 and kind = 'file' and created_at > now\(\) - interval '1 hour'/);
      expect(src, f).toMatch(/namesTakenNow\(/);
    }
    expect(read("lib/store-figure.ts")).toMatch(/stillTaken\(sql, packageId, check\.path, sha\)/);
  });
});

describe("[5] new files appear as soon as they land", () => {
  it("a file sent is listed at once in its folder as “Adding…” until the course has it (never twice, never in another folder, never as a match of a filter)", () => {
    const files = [entry("private/files/a.pdf")];
    const rows = rowsOf({ place, files, folders: [], cwd: "private/files", filter: "", sort: "name", desc: false, arriving: [{ path: "private/files/b.pdf", size: 3 }, { path: "private/files/a.pdf", size: 3 }, { path: "private/files/X/c.pdf", size: 3 }] });
    expect(rows.map((r) => [r.name, !!r.arriving])).toEqual([["a.pdf", false], ["b.pdf", true]]);
    expect(rowsOf({ place, files, folders: [], cwd: "private/files", filter: "b", sort: "name", desc: false, arriving: [{ path: "private/files/b.pdf", size: 3 }] })).toEqual([]);
  });
  it("the drive watches its own uploads and changes land, and reads the page again then (never a reload every few seconds, never before it landed)", () => {
    const src = read("components/file-drive/file-drive.tsx");
    expect(src).toMatch(/watch\(`sync:\$\{body\.syncId\}`/);
    expect(src).toMatch(/watch\(r\.syncId/);
    const add = src.slice(src.indexOf("const add = async"), src.indexOf("// While files are being sent"));
    expect(add).not.toMatch(/router\.refresh\(\)/);
    const hook = read("components/file-drive/use-landing.ts");
    expect(hook).toMatch(/from\("write_queue"\)\.select\("idem_key, status"\)/); // only columns members may read (0060)
    expect(hook).toMatch(/if \(landed\) router\.refresh\(\)/);
  });
});

describe("[6] rename: why it was refused, and how long it takes", () => {
  it("the committer's reason, in words", () => {
    expect(plainRefusal("private/files/a b.pdf: it changed meanwhile; try again")).toBe("“a b.pdf” changed meanwhile; look again, then try");
    expect(plainRefusal("private/files/x.pdf: a file is already there")).toBe("a file named “x.pdf” is there now; look again, then try");
    expect(plainRefusal("not allowed to change private/files/x.pdf")).toBe("you may not change “x.pdf”");
    expect(plainRefusal("the same file appears twice in one change")).toBe("the same file appears twice in one change");
    expect(plainRefusal(null)).toMatch(/gave no reason/);
  });
  it("the action answers without re-rendering the whole section page first (no revalidatePath inside it)", () => {
    expect(read("app/workspace/[packageId]/(studio)/drive-actions.ts")).not.toMatch(/revalidatePath\(/);
  });
});

describe("[7] [8] [9] [12] the drive's own behaviour", () => {
  const src = read("components/file-drive/file-drive.tsx");
  it("[7] a rename's refusal is said in its own dialog only, cleared on every dialog's opening and closing; the outcome clears on a folder change", () => {
    expect(src).toMatch(/const setDialog = \(d: Dialog \| null\) => \{ setDialogError\(null\); if \(d\) setOutcome\(null\); setDialogState\(d\); \}/);
    expect(src).not.toMatch(/outcome && !outcome\.ok \? <p/); // the old shared refusal inside the rename dialog
    // (Unless the drive moved up by itself because the folder open went away: what was just said stays.)
    expect(src).toMatch(/shownAt\.current = cwd;\n\s*if \(quietMove\.current === cwd\) \{ quietMove\.current = null; return; \}\n\s*setOutcome\(null\)/);
  });
  it("[8] the open folder is in the address; never outside the place; each place its own key", () => {
    expect(relOf(place, null)).toBe("private/files");
    expect(relOf(place, "Exams/2025")).toBe("private/files/Exams/2025");
    for (const bad of ["../instructor", "a//b", "a/./b", "/x", "a/../../b", "1/2/3/4/5/6/7", "x\u0000y"]) expect(relOf(place, bad), bad).toBe("private/files");
    expect(folderParam(place)).toBe("folder");
    expect(folderParam({ key: "media-private" })).toBe("private-folder");
    expect(src).toMatch(/window\.history\.pushState\(\{ driveSteps: true \}/);
    expect(filesPlaceHref("p", "private/files/Exams/2025/a.pdf")).toBe("/workspace/p/s/private/files?folder=Exams%2F2025");
    expect(filesPlaceHref("p", "assets/gases/fig.png")).toBe("/workspace/p/assets?folder=gases");
    expect(filesPlaceHref("p", "current/fall-2026/files/hw1/a.pdf")).toBe("/workspace/p/s/semester?folder=hw1");
  });
  it("[9] Move to… opens with nothing chosen; Move here waits for a choice", () => {
    const dialog = src.slice(src.indexOf("function MoveDialog"));
    expect(dialog).toMatch(/const \[pick, setPick\] = useState\(""\)/);
    expect(dialog).toMatch(/disabled=\{!chosen \|\| !!chosen\.off \|\| busy !== null\}/);
  });
  it("[12] words: one file; the sort kept per place; a delete a page stops refused before the dialog; focus back to the opener", () => {
    expect(filesHere(1)).toBe("1 file here");
    expect(filesHere(3)).toBe("3 files here");
    expect(readSort("date:desc")).toEqual({ sort: "date", desc: true });
    expect(readSort("evil")).toEqual({ sort: "name", desc: false });
    expect(src).toMatch(/alembic\.drive-sort\.\$\{packageId\}\.\$\{place\.key\}/);
    const used = [entry("assets/a.png", { usedBy: ["Gases · Study guide"] }), entry("assets/b.png", { usedBy: [] })];
    expect(deleteRefusal([{ kind: "file", path: "assets/a.png", sha: S(1) }], used)).toEqual({ state: "refused", message: "“a.png” is on a page: “Gases · Study guide”. Take it out of that page first; nothing was deleted." });
    expect(deleteRefusal([{ kind: "file", path: "assets/b.png", sha: S(1) }], used)).toEqual({ state: "ok" });
    expect(deleteRefusal([{ kind: "file", path: "private/files/x.pdf", sha: S(1) }], [entry("private/files/x.pdf")])).toEqual({ state: "unknown" });
    expect(src).toMatch(/onClick=\{\(\) => void askDelete\(\)\}/);
    expect(read("components/file-drive/focus-return.ts")).toMatch(/button\.focus\(\)/);
    expect(src).toMatch(/block min-h-6 truncate font-medium leading-6/); // ≥ 24 px tall file links
    expect(src).toMatch(/made\.includes\(r\.path\) \? "empty: kept on this device until you add a file" : "no files yet"/);
  });
});

describe("[10] History shows real file names", () => {
  it("a file is its own name (never re-cased, never a space for a hyphen); a page is its title", () => {
    const list = courseHistory([{ sha: "a".repeat(40), message: "Deleted 2 files from Private → Files", date: "2026-12-10T00:00:00Z", login: null, files: [
      { path: "private/files/delta-notes.txt", status: "removed" }, { path: "private/files/Week 1/alpha_two.PDF", status: "removed" }, { path: "pages/gases.md", status: "modified" },
    ], truncated: false }], { ours: new Set(), nameOf: () => null, mayPrivate: true });
    expect(list[0]!.pages.map((p) => p.label)).toEqual(["delta-notes.txt", "alpha_two.PDF", "Gases"]);
  });
  it("a file's History page names it as it is and goes back to its files, never “the document”", () => {
    const page = read("app/workspace/[packageId]/(studio)/history/[...path]/page.tsx");
    expect(page).toMatch(/if \(!kindOfPath\(path\)\) return path\.split\("\/"\)\.pop\(\) \?\? path;/);
    expect(page).toMatch(/isPage \? "← Back to the document" : "← Back to the files"/);
    expect(page).toMatch(/isPage \? "The current text" : "The current version"/);
  });
});
