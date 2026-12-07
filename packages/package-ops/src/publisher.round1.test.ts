/**
 * Closed-loop round 1 on course map v3 (2026-12-07): the private-link check reads links as orz-markdown does (P-M3),
 * a kept draft keeps only figures deleted from the whole course (P-M4), a removal-only Publish names only what is left
 * (P-L1), and titles never render a directive (P-L4). Adversarial: every link form a page could use to name a private
 * path; figures switched off, moved into Private or left in an upcoming term.
 */
import { describe, expect, it } from "vitest";
import { coursePageTitle, termItemTitle, WorkingManifestV3Schema, type StatusMap } from "@alembic/package-contract";
import { linkAddresses, renderMarkdown } from "@alembic/renderer";
import { assembleByFile, privateLinkTargets, prunePublicManifest, relativeLinks, type TreeFile } from "./publisher";
import { linkTargets, resolveLink, writtenLinks } from "./link-scan";
import { retargetLinks, rewriteLinksForMove } from "./link-rewrite";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";

const FROM = "study-guide/gases.md";

/** Every form a page could use to link or embed a path (the audit's and their siblings). */
const FORMS: Array<[string, string]> = [
  ["single-quoted title", "[k](../private/instructor/key.md 'the key')"],
  ["parenthesised title", "[k](../private/instructor/key.md (the key))"],
  ["angle brackets with spaces", "[k](<../private/instructor/answer key.md>)"],
  ["angle brackets, title", "[k](<../private/instructor/answer key.md> \"t\")"],
  ["image with title", "![k](../private/files/exam.png 'x')"],
  ["unquoted src", "<img src=../private/files/exam.png>"],
  ["unquoted href", "<a href=../private/instructor/key.md>k</a>"],
  ["single-quoted href", "<a href='../private/instructor/key.md'>k</a>"],
  ["entity-encoded href", "<a href=\"../&#112;rivate/instructor/key.md\">k</a>"],
  ["reference with title", "[k][r]\n\n[r]: ../private/instructor/key.md \"t\""],
  ["reference in angles", "[k][r]\n\n[r]: <../private/instructor/answer key.md>"],
  ["folder link", "[all keys](../private/instructor/)"],
  ["folder link, root", "[p](/private/)"],
  ["backslashes", "[k](..\\private\\instructor\\key.md)"],
  ["percent-encoded slash", "[k](..%2Fprivate%2Finstructor%2Fkey.md)"],
  ["query and anchor", "[k](../private/instructor/key.md?x=1#a)"],
];

describe("[R1.P-M3] the private-link check reads every link form (orz-markdown's tokens and the text as written)", () => {
  it.each(FORMS)("%s is caught", (_name, text) => {
    expect(privateLinkTargets(FROM, `# Gases\n\n${text}\n`).length).toBeGreaterThan(0);
  });
  it("public links, web addresses and anchors are not private", () => {
    expect(privateLinkTargets(FROM, "[a](gases-2.md) [w](https://e.org/private/x) [h](#private) ![f](../assets/private.png) [p](../privately/x.md)")).toEqual([]);
  });
  it("the parser's reading and the written reading agree: every address the parser sees, the rewrite sees too", () => {
    for (const [name, text] of FORMS) {
      const parsed = linkAddresses(text).map((a) => resolveLink(FROM, a, { folders: true })).filter((x): x is string => x !== null);
      const written = new Set(writtenLinks(text).flatMap((w) => [resolveLink(FROM, w.raw, { folders: true }), resolveLink(FROM, w.raw.replace(/&#112;/g, "p"), { folders: true })]).filter((x): x is string => x !== null));
      for (const p of parsed) expect(written.has(p), `${name}: ${p}`).toBe(true);
    }
  });
  it("a move rewrites every form the check reads (titles, angles, unquoted attributes, references)", () => {
    const moved = new Map([["private/instructor/key.md", "private/instructor/keys/key.md"], ["private/instructor/answer key.md", "private/instructor/keys/answer key.md"], ["private/files/exam.png", "private/files/x/exam.png"]]);
    for (const [name, text] of FORMS.filter(([n]) => !/folder|backslash|percent|entity/.test(n))) {
      const out = retargetLinks(text, FROM, moved);
      expect(out, name).not.toBe(text);
      for (const t of linkTargets(FROM, out)) expect([...moved.keys()].includes(t), `${name}: ${out}`).toBe(false);
    }
    // A page's own move keeps every title form intact.
    expect(rewriteLinksForMove("[a](x.md 'T') [b](<y z.md> (T)) <img src=p.png>", "pages/a.md", "private/instructor/a.md", new Map()))
      .toBe("[a](../../pages/x.md 'T') [b](<../../pages/y z.md> (T)) <img src=../../pages/p.png>");
  });
  it("the kept-figure scan reads the same forms (relativeLinks)", () => {
    expect(relativeLinks(FROM, "![f](../assets/a.png 'x') <img src=../assets/b.png> ![g](<../assets/c d.png> (t))").sort()).toEqual(["assets/a.png", "assets/b.png", "assets/c d.png"]);
  });
  it("Publish holds back a completed page that links into Private with a single-quoted title or an unquoted src", async () => {
    const files = {
      "alembic.json": JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "gases" }])), status: { [FROM]: "completed" } }),
      [FROM]: "# Gases\n\n[k](../private/instructor/key.md 'the key') <img src=../private/files/exam.png>\n",
      "private/instructor/key.md": "KEY",
    };
    const pub = new FakePublic();
    const out = await runPublish({ runId: "00000001-0000-4000-8000-111111111111", packageId: "pkg-1", by: "owner", role: "owner" }, working(files), pub, new FakeStore());
    expect(out.status).toBe("committed");
    expect(pub.file(FROM)).toBeUndefined();
    for (const c of pub.commits) for (const t of c.files.values()) expect(t).not.toMatch(/private\//);
  });
});

describe("[R1.P-M4] a kept draft keeps only figures deleted from the whole course", () => {
  const manifest = WorkingManifestV3Schema.parse({ schemaVersion: 3, packageId: "pkg-1", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-27T00:00:00Z", units: [{ slug: "gases", title: "Gases" }] });
  const shown = "# Gases THEN\n![a](../assets/deleted.png) ![b](../current/fall-2026/files/notes/key.png) ![c](../assets/moved.png) ![d](../assets/still-here.png)\n";
  const pubFile = (b: string): TreeFile & { unit: string } => ({ blobSha: b, sourceBlob: b, unit: "asset:x" });
  const published = new Map<string, TreeFile & { unit: string }>([
    [FROM, { text: shown, unit: "chapter:gases" }],
    ["assets/deleted.png", pubFile("b-del")],
    ["current/fall-2026/files/notes/key.png", pubFile("b-key")],
    ["assets/moved.png", pubFile("b-moved")],
    ["assets/still-here.png", pubFile("b-still")],
  ]);
  it("kept: deleted everywhere; never: still in the course (an item off), a term path, a picture whose content is now under private/", () => {
    const working = new Map<string, TreeFile & { unit: string }>([[FROM, { blobSha: "w-guide", unit: "chapter:gases" }]]);
    const workingTree = new Map([[FROM, "w-guide"], ["current/fall-2026/files/notes/key.png", "b-key"], ["private/instructor/figures/gases/moved.png", "b-moved"], ["assets/still-here.png", "b-still"]]);
    const status: StatusMap = {};
    const t = assembleByFile({ working, published, publishedTexts: new Map([[FROM, shown]]), workingTree, status, manifest });
    expect(t.kept).toEqual([FROM]);
    expect(t.files.has("assets/deleted.png")).toBe(true);
    expect(t.files.has("current/fall-2026/files/notes/key.png")).toBe(false);
    expect(t.files.has("assets/moved.png")).toBe(false);
    expect(t.files.has("assets/still-here.png")).toBe(false); // in the course but not placed now (its own rule decided): leaves
    // Without the whole tree: nothing kept (fail closed).
    expect(assembleByFile({ working, published, publishedTexts: new Map([[FROM, shown]]), status, manifest }).files.has("assets/deleted.png")).toBe(false);
  });
});

describe("[R1.P-L1] a removal-only Publish names only what is left in the public manifest", () => {
  it("prunePublicManifest drops removed course pages, term items and empty chapters; the current term stays", () => {
    const pm = { title: "Chem", currentTerm: "fall-2026", units: [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }],
      pages: [{ path: "pages/a.md", title: "Secret plan A" }, { path: "pages/b.md", title: "B" }],
      terms: [{ slug: "spring-2026", title: "Spring", items: [{ id: "syllabus", title: "Old syllabus" }] }, { slug: "fall-2026", title: "Fall", items: [{ id: "notes", title: "Notes NAME" }] }] };
    const out = prunePublicManifest(pm, new Set(["pages/b.md", "study-guide/gases.md"]), new Set(["gases"])) as typeof pm;
    expect(out.pages).toEqual([{ path: "pages/b.md", title: "B" }]);
    expect(out.terms).toEqual([{ slug: "fall-2026", title: "Fall", items: [] }]);
    expect(out.units).toEqual([{ slug: "gases", title: "Gases" }]);
    expect(JSON.stringify(out)).not.toMatch(/Secret plan|Old syllabus|Notes NAME|Atoms/);
  });
  it("in the job: taking a course page off now removes its title from the public alembic.json in the same commit", async () => {
    const id = (k: number) => `0000000${k}-0000-4000-8000-${String(k).repeat(12)}`;
    const m = { ...JSON.parse(manifestJson([{ slug: "gases" }])), pages: ["pages/plan.md"], status: { [FROM]: "completed", "pages/plan.md": "completed" } };
    const files = { "alembic.json": JSON.stringify(m), [FROM]: "# Gases", "pages/plan.md": "{{nyml\nkind: document\nformat: 1\ntitle: Grading plan\nuid: u1\n}}\n\n# Grading plan\n" };
    const pub = new FakePublic();
    const store = new FakeStore();
    await runPublish({ runId: id(1), packageId: "pkg-1", by: "owner", role: "owner" }, working(files), pub, store);
    expect(pub.file("alembic.json")).toContain("Grading plan");
    const out = await runPublish({ runId: id(2), packageId: "pkg-1", by: "owner", role: "owner", removeOnly: ["pages/plan.md"] }, working(files), pub, store);
    expect(out).toMatchObject({ status: "committed", removed: ["pages/plan.md"] });
    expect(pub.file("pages/plan.md")).toBeUndefined();
    expect(pub.file("alembic.json")).not.toContain("Grading plan");
    expect(JSON.stringify(store.runs.get(id(2))!.publicManifest)).not.toContain("Grading plan");
  });
});

describe("[R1.P-L4] a title that tries to be a directive renders as text", () => {
  it.each(["x{{span.red t}}}", "{{{span.red t}}}", "a {{sp.red b}} c"])("%s", (raw) => {
    for (const t of [termItemTitle(raw), coursePageTitle(raw)]) {
      const html = renderMarkdown(`# ${t}\n`);
      expect(html, t).not.toMatch(/<span/);
    }
  });
});
