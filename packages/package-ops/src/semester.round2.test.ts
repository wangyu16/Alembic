/**
 * Closed-loop round 2 on course map v3 (2026-12-07): This semester's operations, Publish and the link reading. Every
 * test here fails on the code before the round (checked by reverting the sources). Adversarial at the public/private
 * boundary: a switch that would publish a withdrawn page or unreviewed drafts; files in a term's folder that belong to no
 * item; a page that names a private file through an include or a CSS url(); a term coming back from Private.
 */
import { describe, expect, it } from "vitest";
import { linkAddresses } from "@alembic/renderer";
import { applyCourseOp, parseCourseOp, type CourseOp } from "./course-ops";
import { decodeEntities, linkTargets, resolveLink, writtenLinks } from "./link-scan";
import { retargetLinks, rewriteLinksForMove } from "./link-rewrite";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";
import { privateLinkTargets, prunePublicManifest, relativeLinks } from "./publisher";

const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], addons: ["course-website"], ...extra }, null, 2)}\n`;
let n = 0;
const uid = () => `doc-round2${String(++n).padStart(6, "0")}`;
const page = (title: string, body = "Text.\n") => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: doc_t\n}}\n\n# ${title}\n\n${body}`;
const item = (id: string, on: boolean, kind = "page") => ({ id, kind, on });
const manifestOf = (r: ReturnType<typeof applyCourseOp>) => (r.ok ? r.manifest : null)!;

describe("[R2.M1] switching an item on marks only its own page completed: never a withdrawn page, never the drafts in its folder", () => {
  const TERM = { slug: "fall-2026", title: "Fall 2026", items: [item("past-exams", false, "past-exams"), item("notes", false)] };
  const FILES = ["alembic.json", "current/fall-2026/past-exams.md", "current/fall-2026/past-exams/midterm.md", "current/fall-2026/past-exams/exam2-key.md", "current/fall-2026/past-exams/exam3-key.md", "current/fall-2026/notes.md"];
  it("its page completed; the drafts in its folder stay drafts and the line names them", () => {
    const r = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026", status: { "current/fall-2026/past-exams/midterm.md": "completed" } }), new Set(FILES), { op: "setTermItem", term: "fall-2026", id: "past-exams", on: true }, uid);
    expect(r.ok).toBe(true);
    expect(manifestOf(r).status).toEqual({ "current/fall-2026/past-exams/midterm.md": "completed", "current/fall-2026/past-exams.md": "completed" });
    expect((r as { summary: string }).summary).toContain("2 drafts in it stay off the website until marked completed");
  });
  it("a page the teacher took off the website stays off (withdrawn is never overwritten)", () => {
    const r = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026", status: { "current/fall-2026/notes.md": "withdrawn" } }), new Set(FILES), { op: "setTermItem", term: "fall-2026", id: "notes", on: true }, uid);
    expect(manifestOf(r).status).toEqual({ "current/fall-2026/notes.md": "withdrawn" });
    expect((r as { summary: string }).summary).toContain("taken off the website stays off");
  });
  it("Publish after the switch: the item's page goes out, the answer-key drafts never", async () => {
    const r = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026" }), new Set(FILES), { op: "setTermItem", term: "fall-2026", id: "past-exams", on: true }, uid);
    const m = { ...JSON.parse(manifestJson([{ slug: "gases" }])), addons: ["course-website"], terms: manifestOf(r).terms, currentTerm: "fall-2026", status: manifestOf(r).status };
    const pub = new FakePublic();
    const out = await runPublish({ runId: "00000001-0000-4000-8000-111111111111", packageId: "pkg-1", by: "owner", role: "owner" }, working({
      "alembic.json": JSON.stringify(m), "study-guide/gases.md": "# Gases", "current/fall-2026/past-exams.md": "PAST EXAMS",
      "current/fall-2026/past-exams/midterm.md": "MIDTERM", "current/fall-2026/past-exams/exam2-key.md": "KEY 2", "current/fall-2026/past-exams/exam3-key.md": "KEY 3", "current/fall-2026/notes.md": "NOTES",
    }), pub, new FakeStore());
    expect(out.status).toBe("committed");
    expect(pub.file("current/fall-2026/past-exams.md")).toBe("PAST EXAMS");
    for (const p of ["current/fall-2026/past-exams/exam2-key.md", "current/fall-2026/past-exams/exam3-key.md", "current/fall-2026/past-exams/midterm.md"]) expect(pub.file(p), p).toBeUndefined();
  });
});

describe("[R2.M2] files in a term's folder that belong to no item never publish; a loose picture only when a page that goes out shows it", () => {
  const input = (k: number) => ({ runId: `0000000${k}-0000-4000-8000-${String(k).repeat(12)}`, packageId: "pkg-1", by: "owner", role: "owner" as const });
  const SPRING = { slug: "spring-2026", title: "Spring 2026", items: [item("syllabus", true, "syllabus")] };
  const FALL = { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus")] };
  /** Apply an operation to a course held as path → text (blobs by content), as the committer would at the head. */
  function apply(files: Record<string, string>, op: CourseOp, extra: Parameters<typeof applyCourseOp>[4] = {}): Record<string, string> {
    const paths = new Set(Object.keys(files));
    const md = [...paths].filter((p) => /\.md$/i.test(p));
    const r = applyCourseOp(files["alembic.json"]!, paths, op, uid, { termBlobs: [...paths].map((p) => ({ path: p, blobSha: `blob:${p}` })), pages: md.map((p) => ({ path: p, content: files[p]! })), termPublished: [], ...extra });
    if (!r.ok) throw new Error(r.reason);
    const next = { ...files };
    for (const w of r.writes) {
      if ("blobSha" in w) next[w.path] = files[w.blobSha.slice(5)]!;
      else if (w.content === null) delete next[w.path];
      else next[w.path] = w.content;
    }
    next["alembic.json"] = JSON.stringify({ ...JSON.parse(next["alembic.json"]!), ...JSON.parse(JSON.stringify(r.manifest)) });
    return next;
  }
  const start = (): Record<string, string> => ({
    "alembic.json": JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "gases" }])), addons: ["course-website"], terms: [SPRING, FALL], currentTerm: "fall-2026",
      status: { "study-guide/gases.md": "completed", "current/spring-2026/syllabus.md": "completed", "current/fall-2026/syllabus.md": "completed" } }),
    "study-guide/gases.md": "# Gases",
    "current/spring-2026/syllabus.md": `${page("Spring syllabus")}![plot](fig.png)\n`,
    "current/spring-2026/fig.png": "PNG-SHOWN", "current/spring-2026/unused.png": "PNG-UNUSED", "current/spring-2026/grades.pdf": "%PDF GRADES",
    "current/spring-2026/files/ghost/answer-key.pdf": "%PDF KEY", "current/spring-2026/files/ghost/key.png": "PNG-KEY",
    "current/fall-2026/syllabus.md": page("Fall syllabus"),
  });
  it("in the Publish job, and through a whole term's round trip into Private and back", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    let files = start();
    expect((await runPublish(input(1), working(files), pub, store)).status).toBe("committed");
    expect(pub.file("current/spring-2026/fig.png")).toBe("PNG-SHOWN"); // an older term's figure keeps working
    for (const p of ["current/spring-2026/unused.png", "current/spring-2026/grades.pdf", "current/spring-2026/files/ghost/answer-key.pdf", "current/spring-2026/files/ghost/key.png"]) expect(pub.file(p), p).toBeUndefined();
    // Into Private: everything leaves.
    files = apply(files, { op: "moveTermToPrivate", term: "spring-2026" });
    expect(Object.keys(files).filter((p) => p.startsWith("current/spring-2026/"))).toEqual([]);
    expect((await runPublish(input(2), working(files), pub, store)).status).toBe("committed");
    expect(pub.file("current/spring-2026/fig.png")).toBeUndefined();
    expect(pub.file("current/spring-2026/syllabus.md")).toBeUndefined();
    // Back out of Private: every item off, so nothing of it goes out; not even its figure.
    files = apply(files, { op: "moveTermOutOfPrivate", place: "spring-2026" });
    expect(files["current/spring-2026/files/ghost/answer-key.pdf"]).toBe("%PDF KEY");
    expect((await runPublish(input(3), working(files), pub, store)).status).toBe("committed");
    for (const p of Object.keys(files).filter((x) => x.startsWith("current/spring-2026/"))) expect(pub.file(p), p).toBeUndefined();
    // The syllabus switched on: it and the figure it shows go out; the rest of the folder never.
    files = apply(files, { op: "setTermItem", term: "spring-2026", id: "syllabus", on: true });
    expect((await runPublish(input(4), working(files), pub, store)).status).toBe("committed");
    expect(pub.file("current/spring-2026/syllabus.md")).toContain("Spring syllabus");
    expect(pub.file("current/spring-2026/fig.png")).toBe("PNG-SHOWN");
    for (const p of ["current/spring-2026/unused.png", "current/spring-2026/grades.pdf", "current/spring-2026/files/ghost/answer-key.pdf", "current/spring-2026/files/ghost/key.png"]) expect(pub.file(p), p).toBeUndefined();
  });
});

describe("[R2.M3] includes ({{md|markdown|md-include …}}) and CSS url(…) in a style are links: checked, rewritten on moves and copies, read by the kept-figure scan", () => {
  const FROM = "study-guide/gases.md";
  const FORMS: Array<[string, string]> = [
    ["include md", "{{md ../private/instructor/key.md}}"],
    ["include markdown", "{{markdown ../private/instructor/key.md}}"],
    ["include md-include", "{{md-include ../private/instructor/key.md}}"],
    ["include in a quote", "> {{md ../private/instructor/key.md}}"],
    ["include, target on the next line", "{{md\n../private/instructor/key.md}}"],
    ["attrs style url()", "Para {{attrs[style=\"background:url(../private/files/exam.png)\"]}}"],
    ["attrs style url('')", "Para {{attrs[style=\"background:url('../private/files/exam.png')\"]}}"],
    ["raw HTML style url()", "<div style=\"background-image: url(&quot;../private/files/exam.png&quot;)\">x</div>"],
  ];
  it.each(FORMS)("%s names a private file: caught by the check", (_n, text) => {
    expect(privateLinkTargets(FROM, `# Gases\n\n${text}\n`).length).toBeGreaterThan(0);
  });
  it("the parser's reading includes them (orz-markdown's own list of include directives)", () => {
    expect(linkAddresses("Para {{attrs[style=\"background:url(a.png)\"]}}\n\n<p style='background:url(\"b.png\")'>x</p>\n")).toEqual(["a.png", "b.png"]);
  });
  it("a move rewrites them; another page's links to a moved file follow; the kept-figure scan reads them", () => {
    const text = "{{md part.md}}\n\nPara {{attrs[style=\"background:url(fig.png)\"]}}\n";
    const out = rewriteLinksForMove(text, "pages/a.md", "private/instructor/a.md", new Map());
    expect(out).toBe("{{md ../../pages/part.md}}\n\nPara {{attrs[style=\"background:url(../../pages/fig.png)\"]}}\n");
    expect(linkTargets("private/instructor/a.md", out).sort()).toEqual(["pages/fig.png", "pages/part.md"]);
    const moved = new Map([["pages/part.md", "private/instructor/part.md"], ["pages/fig.png", "private/files/fig.png"]]);
    expect(retargetLinks(text, "pages/a.md", moved)).toBe("{{md ../private/instructor/part.md}}\n\nPara {{attrs[style=\"background:url(../private/files/fig.png)\"]}}\n");
    expect(relativeLinks("pages/a.md", text).sort()).toEqual(["pages/fig.png", "pages/part.md"]);
  });
  it("a term started from another: an include in a copied page still reaches its file", () => {
    const FALL = { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus")] };
    const r = applyCourseOp(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/policy.md"]),
      { op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026" }, uid, { termFiles: [{ path: "current/fall-2026/syllabus.md", content: `${page("Syllabus")}{{md policy.md}}\n` }] });
    const copy = r.ok ? r.writes.find((w) => w.path === "current/spring-2027/syllabus.md") : undefined;
    expect(copy && "content" in copy ? copy.content : "").toContain("{{md ../fall-2026/policy.md}}");
  });
});

describe("[R2.L1] a removal-only Publish leaves a term written before step 4 (no items) as it is", () => {
  it("prunePublicManifest", () => {
    const pm = { currentTerm: "fall-2026", terms: [{ slug: "spring-2026", title: "Spring" }, { slug: "fall-2026", title: "Fall" }] };
    expect(prunePublicManifest(pm, new Set(["current/fall-2026/syllabus.md"]))).toEqual(pm);
  });
});

describe("[R2.L2] the rewrite reads every address the check reads: a page moved keeps every link working", () => {
  const FROM = "current/fall-2026/notes.md";
  const TO = "private/instructor/semesters/fall-2026/notes.md";
  const CORPUS: Array<[string, string]> = [
    ["plain", "[a](b.md)"],
    ["entity in an inline link", "[a](x&amp;y.md)"],
    ["numeric entity in an inline link", "[a](&#120;y.md)"],
    ["backslash escape", "[a](a\\_b.md)"],
    ["balanced parentheses", "[a](fig(1).png)"],
    ["image with size", "![a](fig.png =100x)"],
    ["title forms", "[a](b.md 'T') [c](d.md (T)) [e](<f g.md> \"T\")"],
    ["reference", "[a][r]\n\n[r]: ref.md"],
    ["reference with an entity", "[a][r]\n\n[r]: x&amp;z.md"],
    ["reference in a quote", "> [a][r]\n>\n> [r]: quoted.md"],
    ["reference in a list", "- [a][r]\n\n- [r]: listed.md"],
    ["reference, address on the next line", "[a][r]\n\n[r]:\n   next-line.md"],
    ["reference in a quote, address on the next line", "> [a][r]\n>\n> [r]:\n> quoted-next.md"],
    ["raw HTML", "<img src=pic.png> <a href='h.md'>x</a> <a href=\"&#112;q.md\">y</a>"],
    ["percent-encoded", "[a](my%20file.md)"],
    ["query and anchor", "[a](b.md?x=1#top)"],
    ["include", "{{md part.md}}"],
    ["css url", "Para {{attrs[style=\"background:url(bg.png)\"]}}"],
  ];
  const parsed = (from: string, text: string) => new Set([...linkAddresses(text).map((a) => resolveLink(from, decodeEntities(a))), ...linkTargets(from, text).filter((t) => /part\.md|bg\.png/.test(t))].filter((x): x is string => x !== null));
  it.each(CORPUS)("%s", (_n, text) => {
    const before = parsed(FROM, text);
    expect(before.size).toBeGreaterThan(0);
    const after = parsed(TO, rewriteLinksForMove(text, FROM, TO, new Map()));
    for (const t of before) expect(after.has(t), `${t} after ${rewriteLinksForMove(text, FROM, TO, new Map())}`).toBe(true);
  });
  it("another page's links to a moved file follow it, whatever form names it (entities, escapes, a reference in a quote or a list)", () => {
    const moved = new Map([["current/fall-2026/x&y.md", "private/instructor/x&y.md"], ["current/fall-2026/a_b.md", "private/instructor/a_b.md"], ["current/fall-2026/r.md", "private/instructor/r.md"]]);
    for (const text of ["[a](x&amp;y.md)", "[a](x&#38;y.md)", "[a](a\\_b.md)", "[a][r]\n\n[r]: x&amp;y.md", "> [a][q]\n>\n> [q]: r.md", "- [a][q]\n\n- [q]:\n  r.md"]) {
      const out = retargetLinks(text, FROM, moved);
      expect(out, text).not.toBe(text);
      for (const t of [...linkAddresses(out)].map((a) => resolveLink(FROM, decodeEntities(a)))) expect([...moved.keys()].includes(t!), `${text} → ${out}`).toBe(false);
    }
  });
  it("the written reading covers the corpus (each address has a place the rewrite replaces)", () => {
    for (const [name, text] of CORPUS) expect(writtenLinks(text).length, name).toBeGreaterThan(0);
  });
});

describe("[R2.L3] a term moved back out of Private comes back before the current term (an earlier term, as its line says)", () => {
  it("its old place was after the current term: it lands just before it", () => {
    const rec = { place: "spring-2027", slug: "spring-2027", title: "Spring 2027", at: 5, pages: "private/instructor/semesters/spring-2027/", files: "private/files/semesters/spring-2027/", items: [{ id: "syllabus", kind: "syllabus", on: true }] };
    const terms = [{ slug: "fall-2025", title: "Fall 2025", items: [] }, { slug: "fall-2026", title: "Fall 2026", items: [] }, { slug: "spring-2028", title: "Spring 2028", items: [] }];
    const paths = new Set(["alembic.json", "private/instructor/semesters/spring-2027/syllabus.md"]);
    const r = applyCourseOp(manifest({ terms, currentTerm: "fall-2026", privateTerms: [rec] }), paths, { op: "moveTermOutOfPrivate", place: "spring-2027" }, uid,
      { termBlobs: [{ path: "private/instructor/semesters/spring-2027/syllabus.md", blobSha: "b" }], pages: [{ path: "private/instructor/semesters/spring-2027/syllabus.md", content: page("Syllabus") }] });
    expect(r.ok && r.manifest.terms!.map((t) => t.slug)).toEqual(["fall-2025", "spring-2027", "fall-2026", "spring-2028"]);
    expect((r as { summary: string }).summary).toContain("as an earlier term");
  });
});

describe("[R2.L4] a new term's name can't hold a directive's braces (as a rename)", () => {
  it.each(["{{span.red x}}", "Fall }} 2026", "a{{b"])("%s is refused", (title) => {
    expect(parseCourseOp({ op: "addTerm", title })).toBeNull();
  });
});

describe("[R2.L5] pages of items switched on under step 4 (no stored status): completed once, by the first term operation", () => {
  const TERM = { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus"), item("notes", true)] };
  const FILES = new Set(["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/notes.md"]);
  const published = ["current/fall-2026/syllabus.md", "current/fall-2026/notes.md"];
  it("a term operation writes them completed and marks the rule done; without the public copy's paths it does neither", () => {
    const r = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026" }), FILES, { op: "renameTerm", term: "fall-2026", title: "Fall 2026 (MWF)" }, uid, { termPublished: published });
    expect(manifestOf(r).status).toEqual({ "current/fall-2026/syllabus.md": "completed", "current/fall-2026/notes.md": "completed" });
    expect(manifestOf(r).options).toEqual({ termPagesStatus: true });
    const again = applyCourseOp(JSON.stringify({ ...manifestOf(r), status: { "current/fall-2026/notes.md": "completed" } }), FILES, { op: "renameTerm", term: "fall-2026", title: "Fall 2026" }, uid, { termPublished: published });
    expect(manifestOf(again).status).toEqual({ "current/fall-2026/notes.md": "completed" }); // a page set back to draft stays one
    const blind = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026" }), FILES, { op: "renameTerm", term: "fall-2026", title: "Fall" }, uid);
    expect(manifestOf(blind).status).toBeUndefined();
    expect(manifestOf(blind).options).toBeUndefined();
  });
  it("marking one of them draft first writes the others completed, so the draft stays a draft", () => {
    const r = applyCourseOp(manifest({ terms: [TERM], currentTerm: "fall-2026" }), FILES, { op: "setStatus", paths: ["current/fall-2026/notes.md"], status: "draft" }, uid, { termPublished: published });
    expect(manifestOf(r).status).toEqual({ "current/fall-2026/syllabus.md": "completed" });
    expect(manifestOf(r).options).toEqual({ termPagesStatus: true });
  });
});
