/**
 * This semester on the website (course-map-v3 §5, step 4; owner 2026-12-06): the current term's items that are on, in
 * their order, in the navigation and on the front page; the earlier terms in a generated archive page linked at the
 * bottom of the menu. Claim TS.19. Adversarial: titles that try to be markup stay text; an item not in the public copy
 * is never linked; a course file at the archive's place is never replaced; no archive without an earlier term.
 */
import { describe, expect, it } from "vitest";
import { TERM_ARCHIVE_PAGE } from "@alembic/package-contract";
import { siteFrontPage } from "./orz-site-builder";
import { courseIndexText, courseNav, siteInputFiles, termArchiveText } from "./orz-site-builder";

const enc = (s: string) => new TextEncoder().encode(s);
const m = {
  title: "Chem", units: [{ slug: "gases", title: "Gases" }], addons: ["course-website"], currentTerm: "fall-2026",
  terms: [
    { slug: "spring-2026", title: "Spring 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Syllabus <b>old</b>", on: true }, { id: "past-exams", kind: "past-exams", title: "Past exams", on: true }] },
    { slug: "fall-2026", title: "Fall 2026", items: [{ id: "schedule", kind: "schedule", title: "Schedule", on: true }, { id: "syllabus", kind: "syllabus", title: "Syllabus", on: true }, { id: "gone", kind: "page", title: "Not in the copy", on: true }] },
  ],
};
const paths = ["study-guide/gases.md", "current/fall-2026/syllabus.md", "current/fall-2026/schedule.md", "current/spring-2026/syllabus.md", "current/spring-2026/files/past-exams/mt1.pdf"];

describe("[TS.19] the website", () => {
  it("the menu: this term's items in their order, then the earlier semesters' archive last", () => {
    const nav = courseNav(m, [...paths, TERM_ARCHIVE_PAGE], undefined, { archive: true })!;
    expect(nav.pages).toEqual(["study-guide/gases.md", "current/fall-2026/schedule.md", "current/fall-2026/syllabus.md", TERM_ARCHIVE_PAGE]);
    expect(nav.labels[TERM_ARCHIVE_PAGE]).toBe("Earlier semesters");
    expect(nav.pages).not.toContain("current/spring-2026/syllabus.md"); // earlier terms: in the archive, not the main list
  });
  it("the front page: this term's items in order, the archive link after them; never an item not published", () => {
    const text = courseIndexText(m, paths);
    expect(text).toContain("## This semester: Fall 2026");
    expect(text.indexOf("current/fall-2026/schedule.md")).toBeLessThan(text.indexOf("current/fall-2026/syllabus.md"));
    expect(text).toContain(`[Earlier semesters](<${TERM_ARCHIVE_PAGE}>)`);
    expect(text).not.toContain("Not in the copy");
  });
  it("the archive: each earlier term with its published items (a file when its page isn't), titles as text, links from its place", () => {
    const text = termArchiveText(m, paths)!;
    expect(text).toContain("## Spring 2026");
    expect(text).toContain("[Syllabus &lt;b&gt;old&lt;/b&gt;](<spring-2026/syllabus.md>)");
    expect(text).toContain("[Past exams](<spring-2026/files/past-exams/mt1.pdf>)");
    expect(text).not.toContain("Fall 2026");
    expect(termArchiveText({ ...m, terms: [m.terms[1]] }, paths)).toBeNull();
  });
  it("siteInputFiles writes the archive (never over a course file there) and the menu links it", () => {
    const files = new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify(m))], ...paths.map((p) => [p, enc("# x")] as [string, Uint8Array])]);
    const out = siteInputFiles(files);
    expect(new TextDecoder().decode(out.files.get(TERM_ARCHIVE_PAGE))).toContain("## Spring 2026");
    expect(out.nav?.pages.at(-1)).toBe(TERM_ARCHIVE_PAGE);
    const own = new Map(files);
    own.set(TERM_ARCHIVE_PAGE, enc("# The teacher's own"));
    expect(new TextDecoder().decode(siteInputFiles(own).files.get(TERM_ARCHIVE_PAGE))).toBe("# The teacher's own");
  });
  it("a template's semester block: this term's items in order, Earlier semesters last", () => {
    const files = new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify(m))], ...paths.map((p) => [p, enc("# x")] as [string, Uint8Array])]);
    const front = siteFrontPage(files, { template: "classic", blocks: [{ id: "header" }, { id: "semester" }, { id: "chapters" }] }, { owner: null, packageId: "pkg-1", updated: null, siteUrl: "https://x.github.io/c/" });
    const sem = (front.index?.data.semester ?? []) as Array<{ label: string; href: string }>;
    expect(sem.map((s) => s.label)).toEqual(["Schedule", "Syllabus", "Earlier semesters"]);
  });
});

describe("[R1.P-L6] the website links \"Earlier semesters\" only to the archive Alembic generates", () => {
  const files = () => new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify(m))], ...paths.map((p) => [p, enc("# x")] as [string, Uint8Array])]);
  it("a course file at that place: kept, and neither the menu, the front page nor a template's block links it as the archive", () => {
    const own = files();
    own.set(TERM_ARCHIVE_PAGE, enc("# The teacher's own page"));
    const out = siteInputFiles(own);
    expect(new TextDecoder().decode(out.files.get(TERM_ARCHIVE_PAGE))).toBe("# The teacher's own page");
    expect(out.nav?.pages).not.toContain(TERM_ARCHIVE_PAGE);
    expect(new TextDecoder().decode(out.files.get("index.md"))).not.toContain("Earlier semesters");
    const front = siteFrontPage(own, { template: "classic", blocks: [{ id: "header" }, { id: "semester" }] }, { owner: null, packageId: "pkg-1", updated: null, siteUrl: "https://x.github.io/c/" });
    expect(((front.index?.data.semester ?? []) as Array<{ label: string }>).map((x) => x.label)).not.toContain("Earlier semesters");
  });
  it("generated: linked from the menu and the front page", () => {
    const out = siteInputFiles(files());
    expect(out.nav?.pages.at(-1)).toBe(TERM_ARCHIVE_PAGE);
    expect(new TextDecoder().decode(out.files.get("index.md"))).toContain("Earlier semesters");
  });
});

describe("[R1.P-L4] titles that try to be a directive stay text on generated pages", () => {
  it("the front page and the archive break every run of braces", () => {
    const evil = { ...m, title: "Chem x{{span.red t}}}", terms: [{ ...m.terms[0]!, title: "Spring {{{span.red s}}}" }, m.terms[1]!] };
    const index = courseIndexText(evil, paths);
    const archive = termArchiveText(evil, paths)!;
    for (const t of [index, archive]) expect(t.replace(/^\{\{nyml[\s\S]*?\n\}\}\n/, "")).not.toMatch(/\{\{|\}\}/);
  });
});
