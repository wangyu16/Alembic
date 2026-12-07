/**
 * Closed-loop round 2 on course map v3 (2026-12-07): the pure rules' fixes. Adversarial at the public/private boundary:
 * files dropped in a term's folder that belong to no item (uploaded under an id that is no item, loose files that are
 * not pictures, pictures no page shows), and pages of items switched on before term pages kept a status.
 */
import { describe, expect, it } from "vitest";
import { forPublish, legacyOnPages, termFigureCandidates, termPathPublishes, termStatusRead, type TermEntry } from "./semester";
import { WorkingManifestV3Schema } from "../manifest-v3";

const item = (id: string, on: boolean, kind = "page") => ({ id, kind: kind as never, on });

describe("[R2.M2] a term's files that belong to no item never publish; a loose picture only when an on item's page shows it", () => {
  const terms: TermEntry[] = [{ slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus"), item("notes", false)] }];
  const m = { terms, currentTerm: "fall-2026" };
  const files = ["current/fall-2026/syllabus.md", "current/fall-2026/notes.md", "current/fall-2026/files/ghost/answer-key.pdf", "current/fall-2026/files/ghost/key.png",
    "current/fall-2026/fig.png", "current/fall-2026/img/plot.png", "current/fall-2026/secret.pdf", "current/fall-2026/data.csv"];
  const all = new Set(files);
  it("files/<id>/ of an id that is no item: never, even when a page shows it", () => {
    expect(termPathPublishes("current/fall-2026/files/ghost/answer-key.pdf", m, true, files, undefined, all)).toBe(false);
    expect(termPathPublishes("current/fall-2026/files/ghost/key.png", m, true, files, undefined, all)).toBe(false);
  });
  it("a loose file that isn't a picture: never; a loose picture: only when shown (in the term folder or a folder without pages)", () => {
    expect(termPathPublishes("current/fall-2026/secret.pdf", m, true, files, undefined, all)).toBe(false);
    expect(termPathPublishes("current/fall-2026/data.csv", m, true, files, undefined, all)).toBe(false);
    expect(termPathPublishes("current/fall-2026/fig.png", m, true, files)).toBe(false);
    expect(termPathPublishes("current/fall-2026/img/plot.png", m, true, files)).toBe(false);
    expect(termPathPublishes("current/fall-2026/fig.png", m, true, files, undefined, new Set(["current/fall-2026/fig.png"]))).toBe(true);
    expect(termPathPublishes("current/fall-2026/img/plot.png", m, true, files, undefined, new Set(["current/fall-2026/img/plot.png"]))).toBe(true);
  });
  it("the candidates: the loose pictures of a publishing term and the pages of its on items that go out (completed or kept)", () => {
    const st = { "current/fall-2026/syllabus.md": "completed" as const };
    const c = termFigureCandidates({ ...m, status: st }, files, new Set());
    expect(c.pictures.sort()).toEqual(["current/fall-2026/fig.png", "current/fall-2026/img/plot.png"]);
    expect(c.pages).toEqual([{ path: "current/fall-2026/syllabus.md", kept: false }]); // notes is off
    // A draft already public: kept (its published version decides); never published: not a page that shows anything.
    expect(termFigureCandidates({ ...m, options: { termPagesStatus: true } }, files, new Set(["current/fall-2026/syllabus.md"])).pages).toEqual([{ path: "current/fall-2026/syllabus.md", kept: true }]);
    expect(termFigureCandidates(m, files, new Set()).pages).toEqual([]);
    // No item on, or an upcoming term: nothing (no page is read).
    expect(termFigureCandidates({ terms: [{ ...terms[0]!, items: [item("syllabus", false, "syllabus")] }], currentTerm: "fall-2026" }, files).pictures).toEqual([]);
    expect(termFigureCandidates({ terms: [{ slug: "spring", title: "S", items: [] }, ...terms], currentTerm: "spring" }, files).pictures).toEqual([]);
  });
});

describe("[R2.L5] pages of items switched on before term pages kept a status: completed once, written by the first term operation", () => {
  const terms: TermEntry[] = [
    { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus"), item("notes", true), item("off", false)] },
    { slug: "spring-2026", title: "Spring 2026" }, // an older term (no items stored): its statuses decide
  ];
  const files = ["current/fall-2026/syllabus.md", "current/fall-2026/notes.md", "current/fall-2026/off.md", "current/fall-2026/notes/extra.md", "current/spring-2026/syllabus.md"];
  const pub = new Set(["current/fall-2026/syllabus.md", "current/fall-2026/off.md", "current/fall-2026/notes/extra.md", "current/spring-2026/syllabus.md"]);
  it("an on item's own page, public, with no status: completed (read); not public, off, a folder page, an older term's, a withdrawn one: as stored", () => {
    const m = { terms, currentTerm: "fall-2026", status: { "current/fall-2026/notes.md": "withdrawn" } as Record<string, "completed" | "withdrawn"> };
    expect(legacyOnPages(m, files, pub)).toEqual(["current/fall-2026/syllabus.md"]);
    expect(termStatusRead(m, files, pub)).toEqual({ "current/fall-2026/notes.md": "withdrawn", "current/fall-2026/syllabus.md": "completed" });
    const f = forPublish({ ...m, units: [] as never[] }, files, pub);
    expect(f.status?.["current/fall-2026/syllabus.md"]).toBe("completed");
    expect(f.status?.["current/fall-2026/notes/extra.md"]).toBeUndefined();
    expect(f.status?.["current/spring-2026/syllabus.md"]).toBeUndefined();
  });
  it("once written (options.termPagesStatus), never again: a page set back to draft stays a draft", () => {
    const m = { terms, currentTerm: "fall-2026", options: { termPagesStatus: true }, status: {} as Record<string, "completed" | "withdrawn"> };
    expect(legacyOnPages(m, files, pub)).toEqual([]);
    expect(forPublish({ ...m, units: [] as never[] }, files, pub).status?.["current/fall-2026/syllabus.md"]).toBeUndefined();
  });
  it("the option is part of the working manifest and never public", () => {
    const base = { schemaVersion: 3, packageId: "pkg-x-abc123", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [] };
    expect(WorkingManifestV3Schema.safeParse({ ...base, options: { termPagesStatus: true } }).success).toBe(true);
    expect(WorkingManifestV3Schema.safeParse({ ...base, options: { termPagesStatus: "yes" } }).success).toBe(false);
  });
});
