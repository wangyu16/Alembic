/**
 * The file drive's polish pass after the second browser check (2026-12-10, of c2e4d9eb on testing; file-drive-v3 §5
 * "Polish"), one block per finding: (1) a folder moved is named as the folder; (2) success said only once the list shows
 * it; (3) stale messages; (4) wording; (5) Move to… never offers what refuses; (6) focus back to the opening button;
 * (7) the Versions link's size; (8) rename's obvious refusals at once; (9) Bring them back never guesses "moved or
 * renamed". Pure where it can be; source scans where the defect was in how the page is put together. The server's
 * words are checked end to end in file-drive-server.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteTitle, moveChoices, renameProblem } from "@/components/file-drive/drive-view";
import { returnFocus } from "@/components/file-drive/focus-return";
import { drivePlaces, driveSummary, folderWords, placeFolderWords, type LabeledPlace } from "./file-drive-plan";
import type { DriveEntry, DriveItem, DrivePlaceView } from "./file-drive-types";

const SRC = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");
const S = (n: number) => String(n % 10).repeat(40);
const entry = (path: string, extra: Partial<DriveEntry> = {}): DriveEntry => ({ path, sha: S(path.length), size: 10, at: null, href: `/x/${path}`, ...extra });
const file = (path: string): DriveItem => ({ kind: "file", path, sha: S(path.length) });
const folder = (path: string): DriveItem => ({ kind: "folder", path });

const PRIVATE: LabeledPlace = { key: "private", label: "Private → Files", root: "private/files", visibility: "private", fixedFolders: null, maxDepth: 6, companions: true };
const MEDIA: LabeledPlace = { key: "media", label: "Pictures & media", root: "assets", visibility: "public", fixedFolders: null, maxDepth: 6, companions: true };
const DRIVE = read("components/file-drive/file-drive.tsx");

describe("[1] a folder moved is named as the folder, never a file inside it", () => {
  it("History's line: the folder, where it went, the name it got there, how many files", () => {
    expect(driveSummary({ op: "move", from: PRIVATE, to: PRIVATE, folder: "private/files", items: 1, files: 3, only: null, links: 0, item: "private/files/Week 2/Week 1", as: "private/files/Week 1 (2)" }))
      .toBe("Moved the folder “Week 1” to Private → Files as “Week 1 (2)” (3 files)");
    expect(driveSummary({ op: "move", from: PRIVATE, to: PRIVATE, folder: "private/files/Week 2", items: 1, files: 1, only: null, links: 1, item: "private/files/Week 1" }))
      .toBe("Moved the folder “Week 1” to Week 2 (1 file); links updated in 1 page");
  });
  it("[adversarial] the server names the folder even when it holds one file (it named “delta.txt”, the file inside)", () => {
    const src = read("lib/file-drive-server.ts");
    expect(src).toMatch(/only: plan\.files === 1 && visible\[0\] && !folderItem \? visible\[0\]\.from : null/);
    expect(src).toMatch(/item: folderItem, as: folderAs \? folderAs\.to : null/);
  });
});

describe("[2] success is said only once the list shows it", () => {
  it("a change that landed waits for the page's next reading of the files; the busy words stay until then", () => {
    const run = DRIVE.slice(DRIVE.indexOf("const run = async"), DRIVE.indexOf("const moveTo ="));
    // Never "Moved…" said straight from the answer: it waits (settle) for the files to change.
    expect(run).not.toMatch(/setOutcome\(\{ ok: r\.ok/);
    expect(run).toMatch(/setSettle\(\{ sig: sigNow\.current, outcome: \{ ok: true, message: r\.done \?\? r\.message \} \}\)/);
    expect(run).toMatch(/setSettle\(\{ sig: sigNow\.current, outcome: \{ ok: true, message: r\.message \} \}\);\n\s*router\.refresh\(\)/);
    // The busy words are only let go when nothing is waiting.
    expect(run).toMatch(/finally \{\n\s*if \(!waiting\) setBusy\(null\);/);
    // Said when the files read differ from the ones the change was made on (or after a while, the page read once more).
    expect(DRIVE).toMatch(/useEffect\(\(\) => \{ if \(settle && filesSig !== settle\.sig\) said\(settle\.outcome\); \}, \[filesSig, settle, said\]\)/);
    expect(DRIVE).toMatch(/said\(settle\.outcome\); router\.refresh\(\);/);
    // While waiting, the bar says the server's words ("Moving … The list follows in a few seconds."), not "Moved".
    expect(DRIVE).toMatch(/\{busyNote \?\? busy\}/);
  });
});

describe("[3] stale messages", () => {
  it("the new folder's hint goes once a file is in it; an upload's line shows in its own folder only", () => {
    expect(DRIVE).toMatch(/if \(outcome\?\.folder && files\.some\(\(f\) => f\.path\.startsWith\(`\$\{outcome\.folder\}\/`\)\)\) setOutcome\(null\)/);
    expect(DRIVE).toMatch(/setOutcome\(\{ ok: true, folder: path, message: `“\$\{driveBaseName\(path\)\}” is open/);
    expect(DRIVE).toMatch(/const shownUploads = uploads\.filter\(\(u\) => u\.folder === cwd \|\| u\.state === "waiting" \|\| u\.state === "sending"\)/);
    expect(DRIVE).toMatch(/\{shownUploads\.map\(/);
    expect(DRIVE).not.toMatch(/\{uploads\.map\(/);
  });
  it("the next action clears the outcome line: an upload, a selection change (a box, Select all, Clear), another folder", () => {
    const add = DRIVE.slice(DRIVE.indexOf("const add = async"), DRIVE.indexOf("// While files are being sent"));
    expect(add).toMatch(/if \(!settle\) setOutcome\(null\)/);
    const toggle = DRIVE.slice(DRIVE.indexOf("const toggle = "), DRIVE.indexOf("const selectable ="));
    expect(toggle).toMatch(/if \(!settle\) setOutcome\(null\)/);
    expect(DRIVE).toMatch(/onChange=\{\(\) => \{ if \(!settle\) setOutcome\(null\); setSelected\(allOn/);
    expect(DRIVE).toMatch(/onClick=\{\(\) => \{ setOutcome\(null\); setSelected\(new Set\(\)\); \}\}>Clear</);
  });
});

describe("[4] wording", () => {
  it("folders by their real path, “Week 2 / Week 1”; the place's name only for its root or between places", () => {
    expect(folderWords(PRIVATE, "private/files/Week 2/Week 1")).toBe("Week 2 / Week 1");
    expect(folderWords(PRIVATE, "private/files")).toBe("Private → Files");
    expect(placeFolderWords(MEDIA, "assets/gases")).toBe("Pictures & media · gases");
    expect(driveSummary({ op: "delete", place: PRIVATE, files: 2, only: null, folder: null, fromFolder: "private/files/Week 2" })).toBe("Deleted 2 files from Week 2");
    expect(driveSummary({ op: "delete", place: PRIVATE, files: 1, only: "private/files/a.pdf", folder: null, fromFolder: "private/files" })).toBe("Deleted “a.pdf” from Private → Files");
    expect(driveSummary({ op: "move", from: PRIVATE, to: MEDIA, folder: "assets/gases", items: 1, files: 1, only: "private/files/Week 2/scan.png", links: 0, fromFolder: "private/files/Week 2" }))
      .toBe("Moved “scan.png” from Private → Files · Week 2 to Pictures & media · gases");
  });
  it("This semester's item folders by the item's title, capitalised as the item shows it (never its id)", () => {
    const manifest = { addons: ["course-website"], terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "assignments", kind: "assignments", on: true }, { id: "hw1", kind: "page", on: true, title: "Homework 1" }] }] };
    const term = drivePlaces({ def: undefined, manifest, privateLimitBytes: 1, paths: [] }).get("term:fall-2026")!;
    expect(folderWords(term, "current/fall-2026/files/assignments")).toBe("This semester (Fall 2026) · Assignments");
    expect(placeFolderWords(term, "current/fall-2026/files/hw1")).toBe("This semester (Fall 2026) · Homework 1");
  });
  it("the delete question names the folder and its files; the ask-first way out is it/them right; Before the rename", () => {
    expect(deleteTitle([folder("private/files/Empty")], 1)).toBe("Delete the folder “Empty” and its 1 file?");
    expect(deleteTitle([folder("private/files/Exams")], 12)).toBe("Delete the folder “Exams” and its 12 files?");
    expect(deleteTitle([file("private/files/a.pdf")], 1)).toBe("Delete “a.pdf”?");
    expect(deleteTitle([file("private/files/a.pdf"), folder("private/files/B")], 4)).toBe("Delete 4 files?");
    expect(DRIVE).toMatch(/\{dialog\.ask\.keep \?\? "Keep them where they are"\}/);
    expect(DRIVE).toMatch(/r\.entry\.beforeWhat === "rename" \? "Before the rename" : "Before the move"/);
    expect(read("app/workspace/[packageId]/(studio)/s/private/[part]/page.tsx")).toMatch(/beforeWhat: driveParent\(before\.path\) === driveParent\(f\.path\) \? "rename" as const : "move" as const/);
  });
});

describe("[5] Move to… never offers a destination that then refuses", () => {
  const here: DrivePlaceView = { key: "private", label: "Private → Files", visibility: "private", root: "private/files", fixed: false, folders: [], maxDepth: 6 };
  const media: DrivePlaceView = { key: "media", label: "Pictures & media", visibility: "public", root: "assets", fixed: false, folders: [{ path: "assets/gases", label: "gases" }], maxDepth: 6,
    refusals: { "private/files/notes.txt": "Pictures & media holds pictures only (PNG, JPEG, GIF, WebP, SVG).", "private/files/W/b.txt": "Pictures & media holds pictures only (PNG, JPEG, GIF, WebP, SVG)." } };
  const term: DrivePlaceView = { key: "term:fall-2026", label: "This semester · Fall 2026", visibility: "public", root: "current/fall-2026/files", fixed: true, folders: [{ path: "current/fall-2026/files/hw1", label: "Homework 1" }], maxDepth: 1, refusals: {} };
  const files = [entry("private/files/notes.txt"), entry("private/files/scan.png"), entry("private/files/W/b.txt"), entry("private/files/W/X/c.png")];
  const folders = ["private/files/W", "private/files/W/X", "private/files/Y"];
  const at = (cs: ReturnType<typeof moveChoices>, place: string, f: string) => cs.find((c) => c.place.key === place && c.folder === f)!;

  it("a place that doesn't take a file: off, the reason once on its head (its folders quiet); the term's root: choose an item", () => {
    const cs = moveChoices({ place: here, others: [media, term], folders, items: [file("private/files/notes.txt")], files });
    expect(at(cs, "media", "assets").off).toBe("“notes.txt”: Pictures & media holds pictures only (PNG, JPEG, GIF, WebP, SVG)");
    expect(at(cs, "media", "assets/gases")).toMatchObject({ off: expect.any(String), quiet: true });
    expect(at(cs, "term:fall-2026", "current/fall-2026/files").off).toBe("Choose one of its items");
    expect(at(cs, "term:fall-2026", "current/fall-2026/files/hw1").off).toBeNull();
    expect(at(cs, "private", "private/files").off).toBe("It is here now");
    // A picture is taken: nothing off in Pictures & media.
    const pic = moveChoices({ place: here, others: [media], folders, items: [file("private/files/scan.png")], files });
    expect(at(pic, "media", "assets").off).toBeNull();
    expect(at(pic, "media", "assets/gases").off).toBeNull();
  });
  it("[adversarial] a folder: every file in it counts; never into itself; never folders into item folders; never too deep", () => {
    const cs = moveChoices({ place: here, others: [media, term], folders, items: [folder("private/files/W")], files });
    expect(at(cs, "media", "assets").off).toMatch(/^“b\.txt”: Pictures & media holds pictures only/);
    expect(at(cs, "term:fall-2026", "current/fall-2026/files/hw1").off).toBe("Folders can't go here; choose the files in them");
    expect(at(cs, "private", "private/files/W").off).toBe("The folder being moved");
    expect(at(cs, "private", "private/files/W/X").off).toBe("Inside the folder being moved");
    expect(at(cs, "private", "private/files").off).toBe("It is here now");
    expect(at(cs, "private", "private/files/Y").off).toBeNull();
    // W brings 2 levels (W, W/X): a folder 5 deep can't take it in a place 6 deep.
    const deep = "private/files/1/2/3/4/5";
    const d = moveChoices({ place: here, others: [], folders: [...folders, "private/files/1/2/3/4", deep], items: [folder("private/files/W")], files });
    expect(at(d, "private", deep).off).toBe("Too deep: folders go at most 6 levels here");
    expect(at(d, "private", "private/files/1/2/3/4").off).toBeNull();
  });
  it("the server hands each target its refusals by the place's own rule; the dialog shows the reason and can't pick it", () => {
    const views = read("lib/file-drive-views.ts");
    expect(views).toMatch(/const why = target\.refuses\?\.\(/);
    const dialog = DRIVE.slice(DRIVE.indexOf("function MoveDialog"));
    expect(dialog).toMatch(/moveChoices\(\{ place, others, folders, items, files \}\)/);
    expect(dialog).toMatch(/disabled=\{!!o\.off\}/);
    expect(dialog).toMatch(/data-testid="drive-move-why">\{why\}/);
    expect(dialog).toMatch(/disabled=\{!chosen \|\| !!chosen\.off \|\| busy !== null\}/);
  });
});

describe("[6] focus back to the button that opened the dialog", () => {
  type El = { focused: boolean; disabled?: boolean; isConnected: boolean; focus(): void };
  const el = (over: Partial<El> = {}): El => { const e: El = { focused: false, isConnected: true, focus() { e.focused = true; doc.activeElement = e; }, ...over }; return e; };
  const doc: { activeElement: unknown; body: object; buttons: Map<string, El>; querySelector(sel: string): El | null } = {
    activeElement: null, body: {}, buttons: new Map(),
    querySelector(sel) { const k = /data-return-focus="([^"]+)"/.exec(sel)?.[1]; return k ? doc.buttons.get(k) ?? null : null; },
  };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const setup = () => { doc.buttons = new Map(); doc.activeElement = doc.body; vi.useFakeTimers(); vi.stubGlobal("document", doc); };

  it("the opening button by its key (a Delete asked of the server first was disabled as the dialog opened)", () => {
    setup();
    const del = el();
    doc.buttons.set("d:delete", del);
    returnFocus("d:delete", null, []);
    vi.advanceTimersByTime(1);
    expect(del.focused).toBe(true);
  });
  it("still busy after a confirm: waited for; gone (the files it acted on are done): the selection bar, where the outcome is", () => {
    setup();
    const del = el({ disabled: true });
    const bar = el();
    doc.buttons.set("d:delete", del);
    returnFocus("d:delete", null, [{ current: bar as unknown as HTMLElement }]);
    vi.advanceTimersByTime(500);
    expect(del.focused).toBe(false);
    expect(bar.focused).toBe(false);
    doc.buttons.delete("d:delete");
    vi.advanceTimersByTime(200);
    expect(bar.focused).toBe(true);
  });
  it("[adversarial] never takes the focus back from where the person has put it meanwhile", () => {
    setup();
    const move = el({ disabled: true });
    doc.buttons.set("d:move", move);
    returnFocus("d:move", null, []);
    vi.advanceTimersByTime(300);
    doc.activeElement = el(); // the person clicked somewhere
    move.disabled = false;
    vi.advanceTimersByTime(300);
    expect(move.focused).toBe(false);
  });
  it("each dialog names its opener: Delete and its confirm, the make-public question (Move to…), Rename; Esc in Rename only closes it", () => {
    expect(DRIVE).toMatch(/testId="drive-delete-dialog" returnTo=\{`\$\{testId\}:delete`\}/);
    expect(DRIVE).toMatch(/testId="drive-ask-dialog" returnTo=\{`\$\{testId\}:move`\}/);
    expect(DRIVE).toMatch(/testId="drive-rename-dialog" returnTo=\{`\$\{testId\}:rename`\}/);
    expect(DRIVE).toMatch(/data-testid="drive-delete" data-return-focus=\{`\$\{testId\}:delete`\}/);
    expect(DRIVE).toMatch(/data-testid="drive-move" data-return-focus=\{`\$\{testId\}:move`\}/);
    // Closing a dialog (Esc, Cancel, Keep) never touches the selection.
    expect(DRIVE).toMatch(/const setDialog = \(d: Dialog \| null\) => \{ setDialogError\(null\); if \(d\) setOutcome\(null\); setDialogState\(d\); \}/);
    const modal = DRIVE.slice(DRIVE.indexOf("function Modal("), DRIVE.indexOf("function NewFolderDialog"));
    expect(modal).not.toMatch(/setSelected/);
    expect(modal).toMatch(/onCancel=\{\(e\) => \{ e\.preventDefault\(\); onClose\(\); \}\}/);
  });
});

describe("[7] the Versions link is a target big enough, on its own line", () => {
  it("≥ 24 px tall (44 with a finger), its own row, apart from “Before the move”", () => {
    expect(DRIVE).toMatch(/const SMALL_LINK = "inline-flex min-h-6 items-center underline pointer-coarse:min-h-11";/);
    expect(DRIVE).toMatch(/<span className="flex flex-wrap items-center gap-x-4 text-xs text-muted" data-testid="drive-file-links">/);
    expect(DRIVE).toMatch(/<a className=\{SMALL_LINK\} href=\{r\.entry\.history\}>Versions<\/a>/);
    expect(DRIVE).not.toMatch(/ · <a className="underline"/);
  });
});

describe("[8] rename's obvious refusals at once, in the server's words", () => {
  const files = [entry("private/files/W/a.pdf"), entry("private/files/W/b.pdf"), entry("private/files/W/notes")];
  const folders = ["private/files/W", "private/files/W/Old"];
  const a = file("private/files/W/a.pdf");
  it("empty, a forbidden character, a leading dot, two dots, its name already, another ending", () => {
    expect(renameProblem(a, "  ", files, folders)).toBe("Type a name for the file.");
    expect(renameProblem(a, "x/y.pdf", files, folders)).toMatch(/can't hold \//);
    expect(renameProblem(a, "a:b", files, folders)).toMatch(/can't hold/);
    expect(renameProblem(a, ".hidden.pdf", files, folders)).toBe("A file's name can't start with a dot.");
    expect(renameProblem(a, "a..b.pdf", files, folders)).toBe("A file's name can't hold two dots in a row.");
    expect(renameProblem(a, "a", files, folders)).toBe("That is its name already.");
    expect(renameProblem(a, "a.docx", files, folders)).toBe("Keep its ending “.pdf” (it says what kind of file it is): for example “a.pdf”.");
    expect(renameProblem(file("private/files/W/notes"), "notes.txt", files, folders)).toBe("This file has no ending; its new name can't add one.");
  });
  it("[adversarial] a name taken in its folder, letter case aside (a file or a folder); its own name in another case is free; another folder's names don't count", () => {
    expect(renameProblem(a, "B", files, folders)).toBe("“B.pdf” is already taken in this folder. Choose another name.");
    expect(renameProblem(folder("private/files/W/Old"), "a.PDF", files, folders)).toBe("“a.PDF” is already taken in this folder. Choose another name.");
    expect(renameProblem(a, "A", files, folders)).toBeNull();
    expect(renameProblem(a, "midterm", files, folders)).toBeNull();
    expect(renameProblem(file("private/files/x.pdf"), "a", [entry("private/files/x.pdf"), ...files], folders)).toBeNull();
  });
  it("said as it is typed and on Rename, without a round trip (the server still checks)", () => {
    const dialog = DRIVE.slice(DRIVE.indexOf('{dialog?.kind === "rename"'), DRIVE.indexOf('{dialog?.kind === "delete"'));
    expect(dialog).toMatch(/const why = renameProblem\(dialog\.item, dialog\.name, files, folders\);\n\s*if \(why\) \{ setDialogError\(why\); return; \}\n\s*void run\(/);
    expect(dialog).toMatch(/onChange=\{\(e\) => \{ const name = e\.currentTarget\.value; setDialogState\(\{ \.\.\.dialog, name \}\); const why = renameProblem\(/);
  });
});
