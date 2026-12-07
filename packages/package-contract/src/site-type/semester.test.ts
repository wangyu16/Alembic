/**
 * This semester as a catalogue (course-map-v3 §5, step 4; owner 2026-12-06): the pure rules. Claims TS.1–TS.9.
 * Adversarial: ids and file names that try to leave the term folder, terms and items that try to reach Private, an
 * off item or a term moved to Private never published, an older term's layout read with no file lost.
 */
import { describe, expect, it } from "vitest";
import {
  COMMON_TERM_ITEMS, forPublish, freeTermItemId, isTermFilePath, itemPublicPaths, publicTerms, termFileKind, termFileName, termItemFilesFolder,
  termItemPath, termItemsOf, termPathPublishes, termPlace, termsWithItems, websiteEarlierTerms, websiteTermItems, type TermEntry,
  privateTermFiles, privateTermFileTo, privateTermPlaces, privateTermsOf, withTermTitles,
} from "./semester";
import { fileKind } from "../files";
import { PublicManifestV3Schema, toPublicManifest, WorkingManifestV3Schema } from "../manifest-v3";

const base = { schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00Z", units: [] };
const item = (id: string, on: boolean, kind = COMMON_TERM_ITEMS.some((c) => c.kind === id) ? id : "page", title = id) => ({ id, kind: kind as never, title, on });

describe("[TS.1] places: ids and names never leave the term folder", () => {
  it("an item's page and files folder are built only from safe ids", () => {
    expect(termItemPath("fall-2026", "syllabus")).toBe("current/fall-2026/syllabus.md");
    expect(termItemFilesFolder("fall-2026", "past-exams")).toBe("current/fall-2026/files/past-exams/");
    for (const bad of ["../x", "a/b", "Files", "files", "", "x.md", "a--b", "-a", "é", "a b", "..", "%2e%2e"]) {
      expect(() => termItemPath("fall-2026", bad), bad).toThrow();
      expect(() => termItemFilesFolder("fall-2026", bad), bad).toThrow();
    }
    for (const bad of ["../private", "Fall", "a/b", ""]) expect(() => termItemPath(bad, "syllabus"), bad).toThrow();
  });
  it("termPlace reads a path's place, and nothing with traversal or a doubled slash is anyone's", () => {
    expect(termPlace("current/fall-2026/syllabus.md")).toEqual({ term: "fall-2026", id: "syllabus", how: "page" });
    expect(termPlace("current/fall-2026/files/past-exams/mt1.pdf")).toEqual({ term: "fall-2026", id: "past-exams", how: "files" });
    expect(termPlace("current/fall-2026/past-exams/mt1.md")).toEqual({ term: "fall-2026", id: "past-exams", how: "folder" });
    expect(termPlace("current/fall-2026/Notes.md")).toEqual({ term: "fall-2026", id: null, how: "loose" });
    expect(termPlace("current/fall-2026/files/x.pdf")).toEqual({ term: "fall-2026", id: null, how: "loose" });
    for (const p of ["current/fall-2026/../private/x.md", "current/fall-2026/files/../../private/k.md", "current/fall-2026//x.md", "current/fall-2026/./x.md", "current/fall-2026\\x.md", "private/files/semesters/fall-2026/x.md", "pages/x.md", "current/x.md"]) {
      expect(termPlace(p), p).toBeNull();
    }
  });
  it("an uploaded file's name loses folders, traversal and dangerous characters; only the kinds for students pass", () => {
    expect(termFileName("../../private/answer key.pdf")).toBe("answer key.pdf");
    expect(termFileName("C:\\Users\\me\\Midterm 1.PDF")).toBe("Midterm 1.pdf");
    expect(termFileName("..\u0000hidden.docx")).toBe("hidden.docx");
    for (const bad of ["page.html", "x.js", "drawing.svg", "x.md", "noext", ".pdf", "x.exe", "a.pdf.html"]) expect(termFileName(bad), bad).toBeNull();
    expect(termFileKind("data.csv")).toBe("text");
    expect(termFileKind("exam.pdf")).toBe("file");
    expect(isTermFilePath("current/fall-2026/files/past-exams/exam.pdf")).toBe(true);
    for (const bad of ["current/fall-2026/files/past-exams/sub/exam.pdf", "current/fall-2026/files/exam.pdf", "current/fall-2026/files/past-exams/x.html", "current/fall-2026/files/files/x.pdf", "private/files/x.pdf"]) {
      expect(isTermFilePath(bad), bad).toBe(false);
    }
    // fileKind follows: a term file is a file for students; anything else there has no kind (never published).
    expect(fileKind("current/fall-2026/files/past-exams/exam.pdf")).toBe("file");
    expect(fileKind("current/fall-2026/files/past-exams/x.html")).toBeNull();
    expect(fileKind("current/fall-2026/files/past-exams/x.svg")).toBeNull();
  });
  it("an own page's id is a free slug, never a common kind's or the files folder's", () => {
    expect(freeTermItemId("Lab safety", new Set())).toBe("lab-safety");
    expect(freeTermItemId("Lab safety", new Set(["lab-safety"]))).toBe("lab-safety-2");
    expect(freeTermItemId("Syllabus", new Set())).toBe("syllabus-page");
    expect(freeTermItemId("files", new Set())).toBe("files-page");
    expect(freeTermItemId("../../private", new Set())).toBe("private");
    expect(freeTermItemId("!!!", new Set())).toBe("page");
  });
});

describe("[TS.2] the manifest: terms with items (additive)", () => {
  const parse = (terms: unknown) => WorkingManifestV3Schema.safeParse({ ...base, terms });
  it("a term written before (no items) still reads; items are checked strictly", () => {
    expect(parse([{ slug: "fall-2026", title: "Fall 2026" }]).success).toBe(true);
    expect(parse([{ slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true), item("lab-safety", false)] }]).success).toBe(true);
  });
  it("refused: an item twice, a common kind under another id, the reserved id, an id that tries to leave, a term twice, unknown keys", () => {
    const t = (items: unknown) => [{ slug: "fall-2026", title: "Fall 2026", items }];
    expect(parse(t([item("syllabus", true), item("syllabus", false)])).success).toBe(false);
    expect(parse(t([{ id: "my-syllabus", kind: "syllabus", title: "S", on: true }])).success).toBe(false);
    expect(parse(t([{ id: "files", kind: "page", title: "F", on: true }])).success).toBe(false);
    expect(parse(t([{ id: "../private", kind: "page", title: "X", on: true }])).success).toBe(false);
    expect(parse(t([{ id: "x", kind: "page", title: "X", on: true, path: "private/x.md" }])).success).toBe(false);
    expect(parse(t([{ id: "x", kind: "exam-key", title: "X", on: true }])).success).toBe(false);
    expect(parse([{ slug: "fall-2026", title: "A" }, { slug: "fall-2026", title: "B" }]).success).toBe(false);
  });
});

describe("[TS.3] an older term's folder is read as items, with no file lost (§7)", () => {
  const files = [
    "current/fall-2026/syllabus.md", "current/fall-2026/schedule.md", "current/fall-2026/lab-safety.md", "current/fall-2026/notes-draft.md",
    "current/fall-2026/past-exams/midterm-2025.md", "current/fall-2026/past-exams/final-2025.md", "current/fall-2026/figs/plot.png", "current/fall-2026/Odd Name.md",
    "current/fall-2026/files/past-exams/mt1.pdf", "study-guide/gases.md",
  ];
  const status = { "current/fall-2026/syllabus.md": "completed", "current/fall-2026/schedule.md": "withdrawn", "current/fall-2026/past-exams/midterm-2025.md": "completed" } as const;
  const term: TermEntry = { slug: "fall-2026", title: "Fall 2026" };
  it("each page and each folder of pages is an item (common kinds by name), alphabetical; on when completed or public now", () => {
    const items = termItemsOf(term, files, status, new Set(["current/fall-2026/lab-safety.md", "current/fall-2026/schedule.md"]));
    expect(items).toEqual([
      { id: "lab-safety", kind: "page", title: "Lab safety", on: true }, // a draft already public: on (no change on the website)
      { id: "notes-draft", kind: "page", title: "Notes draft", on: false }, // a draft never published: off
      { id: "past-exams", kind: "past-exams", title: "Past exams", on: true }, // the folder of pages, one completed
      { id: "schedule", kind: "schedule", title: "Schedule", on: false }, // withdrawn: off
      { id: "syllabus", kind: "syllabus", title: "Syllabus", on: true },
    ]);
  });
  it("every file of the folder is an item's or loose: none is lost, none moves", () => {
    const items = termItemsOf(term, files, status);
    const owned = items.flatMap((i) => itemPublicPaths("fall-2026", i.id, files));
    const loose = files.filter((p) => p.startsWith("current/fall-2026/") && !owned.includes(p));
    expect(loose.sort()).toEqual(["current/fall-2026/Odd Name.md", "current/fall-2026/figs/plot.png"]);
    expect([...owned, ...loose].sort()).toEqual(files.filter((p) => p.startsWith("current/fall-2026/")).sort());
  });
  it("as published: an on item's pages and files; a loose picture only when an on item's page shows it (round 2, M2); a loose page never", () => {
    const m = { terms: [term], currentTerm: "fall-2026", status };
    const pub = (p: string) => termPathPublishes(p, m, true, files);
    expect(pub("current/fall-2026/syllabus.md")).toBe(true);
    expect(pub("current/fall-2026/past-exams/final-2025.md")).toBe(true); // its item is on
    expect(pub("current/fall-2026/files/past-exams/mt1.pdf")).toBe(true);
    expect(pub("current/fall-2026/schedule.md")).toBe(false);
    expect(pub("current/fall-2026/notes-draft.md")).toBe(false);
    expect(pub("current/fall-2026/figs/plot.png")).toBe(false); // no page shows it (closed-loop round 2, M2)
    expect(termPathPublishes("current/fall-2026/figs/plot.png", m, true, files, undefined, new Set(["current/fall-2026/figs/plot.png"]))).toBe(true);
    expect(pub("current/fall-2026/Odd Name.md")).toBe(false);
    // forPublish writes the items out and gives on items' pages "completed" (stored term statuses don't apply).
    const f = forPublish({ ...m, units: [] } as { terms: TermEntry[]; currentTerm: string; status?: Record<string, "completed" | "withdrawn">; units: never[] }, files);
    expect(f.terms?.[0]?.items?.map((i) => i.id)).toEqual(["lab-safety", "notes-draft", "past-exams", "schedule", "syllabus"]);
    // A draft never published inside an on item stays out (closed-loop round 1, O-H1): only completed pages go out.
    expect(f.status?.["current/fall-2026/past-exams/midterm-2025.md"]).toBe("completed");
    expect(f.status?.["current/fall-2026/past-exams/final-2025.md"]).toBeUndefined();
    expect(f.status?.["current/fall-2026/schedule.md"]).toBeUndefined();
  });
  it("an earlier term's item starts on only when public now (only the current term was published before: no change on the website)", () => {
    const earlier = termItemsOf(term, files, status, new Set(["current/fall-2026/lab-safety.md"]), false);
    expect(earlier.filter((i) => i.on).map((i) => i.id)).toEqual(["lab-safety"]);
    const m = { terms: [term, { slug: "spring-2027", title: "Spring 2027", items: [] }], currentTerm: "spring-2027", status };
    expect(termPathPublishes("current/fall-2026/syllabus.md", m, true, files)).toBe(false);
  });
  it("a stored list keeps its order; a page put there on GitHub joins at the end, off", () => {
    const items = termItemsOf({ ...term, items: [item("syllabus", true), item("lab-safety", false)] }, [...files, "current/fall-2026/new-one.md"], status);
    expect(items.map((i) => [i.id, i.on])).toEqual([["syllabus", true], ["lab-safety", false], ["new-one", false], ["notes-draft", false], ["past-exams", false], ["schedule", false]]);
  });
});

describe("[TS.4] what publishes", () => {
  const terms = [
    { slug: "spring-2026", title: "Spring 2026", items: [item("syllabus", true), item("past-exams", true), item("old", false)] },
    { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true), item("schedule", false), item("lab-safety", true)] },
  ];
  const m = { terms, currentTerm: "fall-2026" };
  const pub = (p: string, on = true, mm: Parameters<typeof termPathPublishes>[1] = m) => termPathPublishes(p, mm, on);
  it("items on, of the current term and earlier terms (the public archive); their files with them", () => {
    expect(pub("current/fall-2026/syllabus.md")).toBe(true);
    expect(pub("current/spring-2026/syllabus.md")).toBe(true);
    expect(pub("current/spring-2026/files/past-exams/mt.pdf")).toBe(true);
    expect(pub("current/fall-2026/lab-safety.md")).toBe(true);
  });
  it("never: an off item (its page or its files), an undeclared term, the website off", () => {
    expect(pub("current/fall-2026/schedule.md")).toBe(false);
    expect(pub("current/fall-2026/files/schedule/plan.pdf")).toBe(false);
    expect(pub("current/spring-2026/old.md")).toBe(false);
    expect(pub("current/winter-2027/syllabus.md")).toBe(false);
    expect(pub("current/fall-2026/syllabus.md", false)).toBe(false);
    expect(pub("current/fall-2026/files/unknown/x.pdf")).toBe(false); // uploaded files of an id that is no item: never (round 2, M2)
  });
  it("a term moved to Private is no longer a term: its old folder, if anything were left, publishes nothing", () => {
    const moved = { terms: [terms[1]!], currentTerm: "fall-2026" };
    expect(pub("current/spring-2026/syllabus.md", true, moved)).toBe(false);
    expect(pub("private/files/semesters/spring-2026/syllabus.md", true, moved)).toBe(true); // not a term path: the private space rule decides (never projectable)
  });
  it("the public manifest names only items on and in the public copy, and no term moved to Private", () => {
    const publicPaths = new Set(["current/fall-2026/syllabus.md", "current/spring-2026/files/past-exams/mt.pdf"]);
    expect(publicTerms(m, publicPaths)).toEqual([
      { slug: "spring-2026", title: "Spring 2026", items: [{ id: "past-exams", kind: "past-exams", title: "past-exams", on: true }] },
      { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", title: "syllabus", on: true }] },
    ]);
    const w = WorkingManifestV3Schema.parse({ ...base, terms, currentTerm: "fall-2026", addons: ["course-website"] });
    const p = toPublicManifest(w, new Set(), new Map(), undefined, publicPaths);
    expect(PublicManifestV3Schema.safeParse(p).success).toBe(true);
    expect(JSON.stringify(p)).not.toMatch(/"old"|"schedule"|lab-safety/);
    const gone = toPublicManifest(WorkingManifestV3Schema.parse({ ...base, terms: [terms[1]], currentTerm: "fall-2026" }), new Set(), new Map(), undefined, publicPaths);
    expect(JSON.stringify(gone)).not.toContain("Spring 2026");
  });
  it("the website: this term's items in their order, and the earlier terms' archive (newest first)", () => {
    const pm = { terms: publicTerms({ terms: [{ slug: "spring-2025", title: "Spring 2025", items: [item("syllabus", true)] }, ...terms], currentTerm: "fall-2026" }, new Set(["current/fall-2026/lab-safety.md", "current/fall-2026/syllabus.md", "current/spring-2026/syllabus.md", "current/spring-2025/syllabus.md"])), currentTerm: "fall-2026" };
    const paths = ["current/fall-2026/lab-safety.md", "current/fall-2026/syllabus.md", "current/spring-2026/syllabus.md", "current/spring-2025/syllabus.md"];
    expect(websiteTermItems(pm, paths).map((i) => i.path)).toEqual(["current/fall-2026/syllabus.md", "current/fall-2026/lab-safety.md"]);
    // The term started last is listed first (terms are added at the end when started).
    expect(websiteEarlierTerms(pm, paths).map((t) => t.title)).toEqual(["Spring 2026", "Spring 2025"]);
  });
  it("termsWithItems: every term listed with its items", () => {
    expect(termsWithItems(m, []).map((t) => t.items.length)).toEqual([3, 3]);
  });
});

describe("[TS.21] titles from pages; a term in Private (owner 2026-12-07)", () => {
  it("items are stored without a title; an old stored title still parses; the public manifest takes the page's title (withTermTitles)", () => {
    const w = WorkingManifestV3Schema.parse({ ...base, terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }, { id: "notes", kind: "page", title: "Old notes", on: true }] }], currentTerm: "fall-2026" });
    const titled = withTermTitles(w, (p) => (p === "current/fall-2026/syllabus.md" ? "Syllabus — Fall" : p === "current/fall-2026/notes.md" ? "" : null));
    const p = toPublicManifest(titled, new Set(), new Map(), undefined, new Set(["current/fall-2026/syllabus.md", "current/fall-2026/notes.md"]));
    expect(p.terms![0]!.items).toEqual([{ id: "syllabus", kind: "syllabus", title: "Syllabus — Fall", on: true }, { id: "notes", kind: "page", title: "Old notes", on: true }]);
    // Without a title anywhere: the kind's name, else the id's.
    expect(termsWithItems(w, [])[0]!.items.map((i) => i.title)).toEqual(["Syllabus", "Old notes"]);
  });
  it("a term's places in Private: pages to the private pages' place, other files to Private → Files; a taken place (files or a record) gets -2", () => {
    expect(privateTermPlaces("private/instructor", "fall-2026", [])).toEqual({ place: "fall-2026", pages: "private/instructor/semesters/fall-2026/", files: "private/files/semesters/fall-2026/" });
    expect(privateTermPlaces("private/instructor/", "fall-2026", ["private/files/semesters/fall-2026/x.pdf"]).place).toBe("fall-2026-2");
    expect(privateTermPlaces("private/instructor", "fall-2026", [], [{ place: "fall-2026" }, { place: "fall-2026-2" }]).place).toBe("fall-2026-3");
    const at = privateTermPlaces("private/instructor", "fall-2026", []);
    expect(privateTermFileTo(at, "past-exams/q1.md")).toBe("private/instructor/semesters/fall-2026/past-exams/q1.md");
    expect(privateTermFileTo(at, "files/past-exams/mt1.pdf")).toBe("private/files/semesters/fall-2026/files/past-exams/mt1.pdf");
    expect(privateTermFileTo(at, "fig.png")).toBe("private/files/semesters/fall-2026/fig.png");
    // A type with no private pages' place: both in Private → Files (still pages people open there).
    expect(privateTermPlaces("private/files", "fall-2026", [])).toMatchObject({ pages: "private/files/semesters/fall-2026/", files: "private/files/semesters/fall-2026/" });
  });
  it("records: only safe private folders and slugs are read (anything else left out); a record's files map back into current/<slug>/ only", () => {
    const ok = { place: "fall-2026", slug: "fall-2026", title: "Fall", at: 1, pages: "private/instructor/semesters/fall-2026/", files: "private/files/semesters/fall-2026/", items: [{ id: "syllabus", kind: "syllabus", on: true }, { id: "../x", kind: "page", on: true }] };
    const bad = [
      { ...ok, place: "x1", pages: "current/fall-2026/" }, { ...ok, place: "x2", files: "private/../current/" }, { ...ok, place: "x3", pages: "private/instructor" },
      { ...ok, place: "../x" }, { ...ok, place: "x5", slug: "../private" }, { ...ok, place: "x6", files: "private/./files/" }, null, "x",
    ];
    const recs = privateTermsOf([ok, ...bad, ok]);
    expect(recs.map((r) => r.place)).toEqual(["fall-2026"]);
    expect(recs[0]!.items).toEqual([{ id: "syllabus", kind: "syllabus", on: true }]);
    expect(privateTermFiles(recs[0]!, ["private/instructor/semesters/fall-2026/syllabus.md", "private/files/semesters/fall-2026/files/past-exams/a.pdf", "private/instructor/other.md", "private/files/semesters/fall-2026-2/b.pdf"]))
      .toEqual([{ from: "private/files/semesters/fall-2026/files/past-exams/a.pdf", to: "current/fall-2026/files/past-exams/a.pdf" }, { from: "private/instructor/semesters/fall-2026/syllabus.md", to: "current/fall-2026/syllabus.md" }]);
    // The schema refuses the same, and the public manifest never carries the record (strict: it can't).
    expect(WorkingManifestV3Schema.safeParse({ ...base, privateTerms: [ok] }).success).toBe(false); // an item id that leaves
    const good = { ...ok, items: [{ id: "syllabus", kind: "syllabus", on: true }] };
    expect(WorkingManifestV3Schema.safeParse({ ...base, privateTerms: [good] }).success).toBe(true);
    for (const b of bad.slice(0, 6)) expect(WorkingManifestV3Schema.safeParse({ ...base, privateTerms: [{ ...(b as object), items: [] }] }).success, JSON.stringify(b)).toBe(false);
    const w = WorkingManifestV3Schema.parse({ ...base, privateTerms: [good] });
    expect(JSON.stringify(toPublicManifest(w, new Set()))).not.toMatch(/privateTerms|fall-2026/);
    expect(PublicManifestV3Schema.safeParse({ ...base, privateTerms: [good] }).success).toBe(false);
  });
});
