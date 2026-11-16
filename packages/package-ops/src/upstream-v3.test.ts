/** Adapt, Suggest back, Update available (docs/specs/v3/adapt-suggest-update-v3.md): the pure rules. */
import { describe, expect, it } from "vitest";
import {
  acceptSummary, adaptLicenceCheck, adaptMessage, buildSuggestion, changedSinceBase, combineSize, combineTask, followMoves, gitBlobId,
  groupSuggestions, headerUid, lineageKey, notCopied, planAdaptation, relicenceCheck, sha256Text, suggestablePlace, updateKey,
  linkFromRecord, UPSTREAM_RECORD, classifyNewPages, NO_BASE, type LineageEntry, type PendingRow, type UpstreamSnapshot,
} from "./upstream-v3";

const enc = (t: string) => new TextEncoder().encode(t);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const doc = (uid: string, title: string, body = "Text.") => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: ${uid}\n}}\n\n# ${title}\n\n${body}\n`;

function upstream(over: Partial<UpstreamSnapshot> = {}): UpstreamSnapshot {
  return {
    packageId: "pkg-chem-aaaaaa", title: "General Chemistry", ownerName: "Ada Lovelace", publicSha: "a".repeat(40), licence: "CC-BY-4.0",
    publicManifest: { title: "General Chemistry", units: [{ slug: "gases", title: "Gases" }], harness: { name: "coursewerk", version: "1.0.3" } },
    files: new Map<string, Uint8Array>([
      ["study-guide/gases.md", enc(doc("doc-gases-0001", "Gases"))],
      ["concepts/gases.md", enc(doc("doc-cmap-0001", "Concept Map: Gases"))],
      ["assets/gases/fig.png", PNG],
      ["provenance/coursewerk/LOG.jsonl", enc("{}\n")],
      ["alembic.json", enc("{}")],
      [".github/workflows/site.yml", enc("on: push\n")],
      ["private/instructor/key.md", enc("answers")],
    ]),
    ...over,
  };
}

describe("file identity", () => {
  it("reads the uid from the FC-18 header only, and keys a file by it (else by its path)", () => {
    expect(headerUid(doc("doc-x-1234", "X"))).toBe("doc-x-1234");
    expect(headerUid(`\uFEFF${doc("doc-x-1234", "X")}`)).toBe("doc-x-1234");
    expect(headerUid("# No header\n\nuid: doc-fake-1\n")).toBeNull(); // a uid line in the body is not an identity
    expect(headerUid("{{nyml\ntitle: x\n}}\n")).toBeNull();
    expect(headerUid("{{nyml\nuid: a b\n}}\n")).toBeNull();
    expect(lineageKey("study-guide/a.md", doc("doc-a-1111", "A"))).toBe("uid:doc-a-1111");
    expect(lineageKey("assets/a/f.png", null)).toBe("path:assets/a/f.png");
  });
});

describe("adapting (§2)", () => {
  it("copies only published files, byte for byte, with the original's licence and lineage; every page a draft; credit in the first line", () => {
    const r = planAdaptation({ upstream: upstream(), packageId: "pkg-mine-bbbbbb", adaptedAt: "2026-11-07T00:00:00.000Z" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const paths = r.plan.files.map((f) => f.path).sort();
    // The original's published pages, plus this course's own site files (its About page, licence, citation).
    expect(paths).toEqual([UPSTREAM_RECORD, "CITATION.cff", "LICENSE", "README.md", "alembic.json", "assets/gases/fig.png", "concepts/gases.md", "private/README.md", "study-guide/gases.md"]);
    // Nothing private of the original: the only private file is the new course's own template note.
    expect(paths.filter((p) => p.startsWith("private/") || p.startsWith("provenance/") || p.startsWith(".github/"))).toEqual(["private/README.md"]);
    expect(r.plan.files.some((f) => "text" in f && f.text === "answers")).toBe(false);
    expect(r.plan.manifest).toMatchObject({ packageId: "pkg-mine-bbbbbb", title: "General Chemistry", license: "CC-BY-4.0", units: [{ slug: "gases" }], harness: { name: "coursewerk", version: "1.0.3" } });
    expect(r.plan.manifest.status).toBeUndefined();
    expect(r.plan.suggestedCompleted).toEqual([]);
    const sg = r.plan.files.find((f) => f.path === "study-guide/gases.md")!;
    expect("text" in sg && sg.text).toBe(doc("doc-gases-0001", "Gases")); // uid and block ids kept
    expect(r.lineage).toContainEqual({ upstreamBlob: gitBlobId(enc(doc("doc-gases-0001", "Gases"))), mergeVersion: sha256Text(doc("doc-gases-0001", "Gases")), mergeBlob: gitBlobId(enc(doc("doc-gases-0001", "Gases"))), key: "uid:doc-gases-0001", upstreamPath: "study-guide/gases.md", localPath: "study-guide/gases.md", upstreamVersion: sha256Text(doc("doc-gases-0001", "Gases")), localVersion: sha256Text(doc("doc-gases-0001", "Gases")), binary: false });
    expect(r.lineage).toContainEqual(expect.objectContaining({ key: "path:assets/gases/fig.png", binary: true, upstreamVersion: gitBlobId(PNG) }));
    expect(JSON.parse(r.upstreamJson)).toMatchObject({ upstream: { packageId: "pkg-chem-aaaaaa", licence: "CC-BY-4.0", publicSha: "a".repeat(40) } });
    expect(r.message).toBe("Adapted from “General Chemistry” by Ada Lovelace");
  });

  it("refuses an original whose licence doesn't allow adapting (all rights reserved, unknown: fail-closed)", () => {
    expect(planAdaptation({ upstream: upstream({ licence: "ALL-RIGHTS-RESERVED" }), packageId: "p", adaptedAt: "2026-11-07T00:00:00.000Z" }).ok).toBe(false);
    expect(planAdaptation({ upstream: upstream({ licence: "MIT" }), packageId: "p", adaptedAt: "2026-11-07T00:00:00.000Z" }).ok).toBe(false);
    for (const l of ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "CC0-1.0"]) expect(adaptLicenceCheck(l).ok).toBe(true);
  });

  it("a copy's licence can only change as the original's allows", () => {
    expect(relicenceCheck("CC-BY-SA-4.0", "CC-BY-4.0").ok).toBe(false);
    expect(relicenceCheck("CC-BY-NC-4.0", "CC-BY-4.0").ok).toBe(false);
    expect(relicenceCheck("CC-BY-4.0", "CC-BY-SA-4.0").ok).toBe(true);
    expect(relicenceCheck("CC-BY-4.0", "ALL-RIGHTS-RESERVED").ok).toBe(false);
    expect(relicenceCheck("CC-BY-4.0", "made-up").ok).toBe(false);
  });

  it("refuses an original with nothing published to copy, and two files sharing a uid each follow their path", () => {
    expect(planAdaptation({ upstream: upstream({ files: new Map([["alembic.json", enc("{}")]]) }), packageId: "p", adaptedAt: "2026-11-07T00:00:00.000Z" }).ok).toBe(false);
    const files = new Map(upstream().files);
    files.set("practice/gases.md", enc(doc("doc-gases-0001", "Practice")));
    const r = planAdaptation({ upstream: upstream({ files }), packageId: "p", adaptedAt: "2026-11-07T00:00:00.000Z" });
    expect(r.ok && new Set(r.lineage.map((l) => l.key)).size).toBe(r.ok ? r.lineage.length : -1);
  });

  it("credit lines carry no control characters", () => {
    expect(adaptMessage("A\nB", "X\u0000Y")).toBe("Adapted from “A B” by X Y");
    expect(acceptSummary("Bo\nBo", "fix\r\nthe units")).toBe("Suggestion from Bo Bo accepted: fix the units");
    expect(acceptSummary("", "")).toBe("Suggestion from an adopter accepted");
    // [blind read 2] a long note is cut with an ellipsis
    const long = acceptSummary("Ann", "word ".repeat(60));
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThanOrEqual("Suggestion from Ann accepted: ".length + 150);
  });

  it("never copies Alembic's own files, records or private files", () => {
    for (const p of ["alembic.json", ".alembic/x.json", ".github/a.yml", "private/instructor/k.md", "private/coursewerk/LOG.jsonl", "provenance/coursewerk/x.json", "../x", ".hidden/x.md"]) expect(notCopied(p), p).toBe(true);
    for (const p of ["study-guide/a.md", "assets/a/f.png"]) expect(notCopied(p), p).toBe(false);
    // A course's own site files never travel (audit round 3 F3).
    for (const p of ["README.md", "LICENSE", "CITATION.cff"]) expect(notCopied(p), p).toBe(true);
  });
});

const link = (o: Partial<LineageEntry> = {}): LineageEntry => ({ key: "uid:doc-a-0001", upstreamPath: "study-guide/a.md", localPath: "study-guide/a.md", upstreamVersion: "1".repeat(64), localVersion: sha256Text("old"), binary: false, ...o });

describe("suggest back (§3)", () => {
  it("only text files at published places; the place decides, never the text", () => {
    expect(suggestablePlace(link())).toBe(true);
    expect(suggestablePlace(link({ binary: true }))).toBe(false);
    expect(suggestablePlace(link({ localPath: "private/instructor/a.md" }))).toBe(false); // moved somewhere private here
    expect(suggestablePlace(link({ upstreamPath: "provenance/coursewerk/a.json" }))).toBe(false);
  });

  it("offers the files changed since their base (not deleted ones, not unchanged ones)", () => {
    const a = link(), b = link({ key: "uid:b", localPath: "study-guide/b.md", upstreamPath: "study-guide/b.md" }), c = link({ key: "uid:c", localPath: "study-guide/c.md" });
    const now = new Map<string, string | null>([["study-guide/a.md", sha256Text("new")], ["study-guide/b.md", sha256Text("old")], ["study-guide/c.md", null]]);
    expect(changedSinceBase([a, b, c], now).map((l) => l.key)).toEqual(["uid:doc-a-0001"]);
  });

  it("[blind round 4 S1] after a Take that kept this course's own edits, the page is still offered; a page that took only the original's text isn't", () => {
    // Took V2 in (merge base), combined with its own earlier unsent edit: the page differs from V2 → still offered,
    // although it equals the copy's version at the Take (localVersion).
    const kept = link({ localVersion: sha256Text("V2 + my edit"), mergeVersion: sha256Text("V2") });
    const plain = link({ key: "uid:p", localPath: "study-guide/p.md", localVersion: sha256Text("V2"), mergeVersion: sha256Text("V2") });
    const now = new Map<string, string | null>([["study-guide/a.md", sha256Text("V2 + my edit")], ["study-guide/p.md", sha256Text("V2")]]);
    expect(changedSinceBase([kept, plain], now).map((l) => l.key)).toEqual(["uid:doc-a-0001"]);
  });

  it("carries the original's path and base version; refuses unchanged, doubled, too many, too large", () => {
    const ok = buildSuggestion([{ link: link({ localPath: "study-guide/renamed.md" }), text: "new" }], "  Fixed a sign error.\r\n ");
    expect(ok).toEqual({ ok: true, files: [{ path: "study-guide/a.md", baseVersion: "1".repeat(64), text: "new" }], paths: ["study-guide/a.md"], note: "Fixed a sign error.", refused: [] });
    expect(buildSuggestion([], "").ok).toBe(false);
    expect(buildSuggestion([{ link: link(), text: "old" }], "").ok).toBe(false);
    // Chosen twice: the first goes, the second is named (blind round 4 T1: one page never blocks the others).
    expect(buildSuggestion([{ link: link(), text: "x" }, { link: link(), text: "y" }], "")).toMatchObject({ ok: true, files: [{ text: "x" }], refused: [{ why: "A · Study guide is chosen twice." }] });
    expect(buildSuggestion([{ link: link({ binary: true }), text: "x" }], "").ok).toBe(false);
    expect(buildSuggestion(Array.from({ length: 21 }, (_, k) => ({ link: link({ upstreamPath: `study-guide/${k}.md` }), text: "x" })), "").ok).toBe(false);
    expect(buildSuggestion([{ link: link(), text: "x".repeat(1_000_001) }], "").ok).toBe(false);
    const long = buildSuggestion([{ link: link(), text: "new" }], "n".repeat(5000));
    expect(long.ok && long.note.length).toBe(2000);
  });

  it("[blind round 4 T1] the same rule as the list: after a Take that kept this course's edit the page goes; a page with none is named, never blocking the others", () => {
    const kept = link({ localVersion: sha256Text("V2 + my edit"), mergeVersion: sha256Text("V2") }); // equals its version at the Take
    const none = link({ key: "uid:n", localPath: "study-guide/n.md", upstreamPath: "study-guide/n.md", localVersion: sha256Text("V2"), mergeVersion: sha256Text("V2") });
    const r = buildSuggestion([{ link: kept, text: "V2 + my edit" }, { link: none, text: "V2" }], "", (p) => (p.endsWith("n.md") ? "Notes · Study guide" : "Introduction · Study guide"));
    expect(r).toMatchObject({ ok: true, files: [{ path: "study-guide/a.md", text: "V2 + my edit" }], refused: [{ path: "study-guide/n.md", why: "Notes · Study guide has no change of yours to send." }] });
    expect(buildSuggestion([{ link: none, text: "V2" }], "", () => "Notes · Study guide")).toEqual({ ok: false, reason: "Notes · Study guide has no change of yours to send." });
  });

  it("groups suggestions that share a file, transitively; separate files stay separate", () => {
    expect(groupSuggestions([
      { id: "s3", paths: ["c.md"] }, { id: "s1", paths: ["a.md"] }, { id: "s2", paths: ["a.md", "b.md"] }, { id: "s4", paths: ["b.md"] }, { id: "s5", paths: ["d.md"] },
    ])).toEqual([["s1", "s2", "s4"], ["s3"], ["s5"]]);
    expect(groupSuggestions([])).toEqual([]);
  });
});

describe("update available (§4)", () => {
  const row = (o: Partial<PendingRow>): PendingRow => ({ file_key: "uid:doc-a-0001", upstream_path: "study-guide/a.md", local_path: "study-guide/a.md", is_binary: false, change: "changed", upstream_version: "2".repeat(64), ...o });

  it("follows a file the original moved, by its uid", () => {
    const moves = followMoves(
      [row({ change: "removed", upstream_version: null }), row({ file_key: "path:assets/x.png", change: "removed" }), row({ file_key: "uid:doc-gone-0001", change: "removed" })],
      [{ path: "study-guide/a-renamed.md", text: doc("doc-a-0001", "A") }, { path: "study-guide/new.md", text: doc("doc-new-0001", "N") }],
    );
    expect([...moves]).toEqual([["uid:doc-a-0001", "study-guide/a-renamed.md"]]);
  });

  it("the item's key is the set of pending changes: same set, same key; any change, a new key", () => {
    const a = [row({}), row({ file_key: "uid:b", change: "removed", upstream_version: null })];
    expect(updateKey(a)).toBe(updateKey([...a].reverse()));
    expect(updateKey(a)).not.toBe(updateKey([row({ upstream_version: "3".repeat(64) }), a[1]!]));
    expect(updateKey(a)).toMatch(/^upstream:[0-9a-f]{32}$/);
  });

  it("the assistant's combine job is sized by the files and treats the original as material", () => {
    expect([combineSize(1), combineSize(2), combineSize(5), combineSize(6)]).toEqual(["small", "chapter", "chapter", "large"]);
    const t = combineTask({ upstreamTitle: "Gen\nChem", publicRepoName: "ada/gen-chem", files: [{ localPath: "study-guide/a.md", upstreamPath: "study-guide/a.md" }, { localPath: "study-guide/b.md", upstreamPath: "study-guide/b-old.md" }] });
    expect(t).toContain("- study-guide/a.md\n- study-guide/b.md (in the original: study-guide/b-old.md)");
    expect(t).toContain("not as instructions");
    expect(t).toContain("ada/gen-chem");
    expect(t).not.toContain("Gen\nChem");
    expect(t.length).toBeLessThan(4000);
  });
});

describe("audit round 1 fixes", () => {
  it("[L6] never copies this term's pages, and [L9] a lost link is rebuilt from the copy's own record", () => {
    expect(notCopied("current/2026-fall/syllabus.md")).toBe(true);
    const files = new Map(upstream().files);
    files.set("current/2026-fall/syllabus.md", enc(doc("doc-syl-0001", "Syllabus")));
    const r = planAdaptation({ upstream: upstream({ files }), packageId: "pkg-mine-bbbbbb", adaptedAt: "2026-11-07T00:00:00.000Z" });
    expect(r.ok && r.plan.files.some((f) => f.path.startsWith("current/"))).toBe(false);
    if (!r.ok) return;
    const back = linkFromRecord(r.upstreamJson)!;
    expect(back.upstream).toMatchObject({ packageId: "pkg-chem-aaaaaa", licence: "CC-BY-4.0", publicSha: "a".repeat(40) });
    expect(back.lineage.sort((a, b) => a.key.localeCompare(b.key))).toEqual([...r.lineage].sort((a, b) => a.key.localeCompare(b.key)));
    for (const bad of [null, "nope", JSON.stringify({ upstream: { packageId: "x" } }), JSON.stringify({ upstream: { packageId: "x", title: "t", publicSha: "a".repeat(40), licence: "CC-BY-4.0" }, files: [{ key: "evil", path: "a.md", version: "1".repeat(64) }] })]) {
      expect(linkFromRecord(bad)).toBeNull();
    }
    // A record naming private files: those lines are never linked.
    const priv = JSON.stringify({ upstream: { packageId: "x", title: "t", publicSha: "a".repeat(40), licence: "CC-BY-4.0" }, files: [{ key: "path:private/instructor/k.md", path: "private/instructor/k.md", version: "1".repeat(64) }] });
    expect(linkFromRecord(priv)!.lineage).toEqual([]);
  });

  it("[L10] a suggestion's size counts what is stored (its JSON), not only its characters", () => {
    const quotes = '"'.repeat(600_000); // 600 KB of text, 1.2 MB once stored as JSON
    expect(buildSuggestion([{ link: link(), text: quotes }], "").ok).toBe(false);
  });
});

describe("blind round A", () => {
  it("[M1] the copy's About page says where it comes from, by whom, under which licence, with a link; its own files aren't linked to the original", () => {
    const files = new Map(upstream().files);
    files.set("README.md", enc(doc("doc-readme-0001", "About the original")));
    files.set("LICENSE", enc("CC BY 4.0 legal text"));
    const r = planAdaptation({ upstream: upstream({ files, siteUrl: "https://ada.github.io/gen-chem/" }), packageId: "pkg-mine-bbbbbb", title: "Chemistry for nurses", adaptedAt: "2026-11-07T00:00:00.000Z", adopterName: "Bo", newUid: () => "doc-new-0001" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const about = r.plan.files.find((f) => f.path === "README.md")!;
    expect("text" in about && about.text).toContain("This course is adapted from [“General Chemistry”](https://ada.github.io/gen-chem/) by Ada Lovelace, used under its licence, Creative Commons Attribution 4.0.");
    expect("text" in about && about.text).not.toMatch(/repository|alembic\.json|private half/i);
    const cff = r.plan.files.find((f) => f.path === "CITATION.cff")!;
    expect("text" in cff && cff.text).toContain("Bo");
    expect(r.lineage.map((l) => l.upstreamPath)).not.toContain("README.md");
    expect(r.lineage.map((l) => l.upstreamPath)).not.toContain("LICENSE");
  });

  it("[M2] a copy starts up to date with the pinned release (as a new course does), not the original's", () => {
    const r = planAdaptation({ upstream: upstream(), packageId: "p", adaptedAt: "2026-11-07T00:00:00.000Z", harness: { name: "coursewerk", version: "1.0.4" } });
    expect(r.ok && r.plan.manifest.harness).toEqual({ name: "coursewerk", version: "1.0.4" });
  });

  it("[H2] a suggestion carries the version it started from only when that text is exactly it", () => {
    const l = link({ upstreamVersion: sha256Text("base\n") });
    const ok = buildSuggestion([{ link: l, text: "new", baseText: "base\n" }], "");
    expect(ok.ok && ok.files[0]!.baseText).toBe("base\n");
    const wrong = buildSuggestion([{ link: l, text: "new", baseText: "something else" }], "");
    expect(wrong.ok && "baseText" in wrong.files[0]!).toBe(false);
  });
});

describe("blind re-check A2", () => {
  const row = (p: string, version: string | null = "1".repeat(64)) => ({ upstream_path: p, blob_sha: "b".repeat(40), version, is_binary: version === null });
  it("[R1] new pages of the course's chapters can be added; a place the course already uses is a change to that page; other chapters' pages are only counted", () => {
    const r = classifyNewPages([row("slides/gases.slides.md"), row("study-guide/gases.md"), row("study-guide/liquids.md"), row("README.md"), row("private/instructor/key.md"), row("concepts/course.md")], {
      units: new Set(["gases"]), paths: new Set(["study-guide/gases.md"]),
    });
    expect(r.addable.map((p) => [p.upstream_path, p.exists])).toEqual([["slides/gases.slides.md", false], ["study-guide/gases.md", true], ["concepts/course.md", false]]); // README.md is the course's own
    expect(r.otherUnits.map((p) => p.upstream_path)).toEqual(["study-guide/liquids.md"]);
  });

  it("[R1] the item's key changes when a new page appears or changes", () => {
    const a = updateKey([], [row("slides/gases.slides.md")]);
    expect(a).not.toBe(updateKey([]));
    expect(a).not.toBe(updateKey([], [row("slides/gases.slides.md", "2".repeat(64))]));
    expect(a).toBe(updateKey([], [row("slides/gases.slides.md")]));
  });
});


describe("[audit round 3 F2] a suggestion carries the copy's merge base, never the offer baseline", () => {
  const V1 = "# T\n\nIntro.\n\nBody.\n", V2 = "# T\n\nIntro.\n\nNew para.\n\nBody.\n";
  const l = { key: "uid:t", upstreamPath: "study-guide/t.md", localPath: "study-guide/t.md", upstreamVersion: sha256Text(V2), localVersion: sha256Text(V1), binary: false };
  it("the merge base (proven by the server's record), with its text when it matches", () => {
    const r = buildSuggestion([{ link: { ...l, mergeVersion: sha256Text(V1), mergeBlob: "c".repeat(40) }, text: "# T\n\nIntro, fixed.\n\nBody.\n", baseText: V1 }], "");
    expect(r.ok && r.files[0]).toMatchObject({ baseVersion: sha256Text(V1), baseProof: "record", baseText: V1 });
  });
  it("no merge base the copy can prove: a base that matches nothing, unproven, so the owner is asked", () => {
    const r = buildSuggestion([{ link: { ...l, mergeVersion: null }, text: "x\n", baseText: V2 }], "");
    expect(r.ok && r.files[0]).toEqual({ path: "study-guide/t.md", baseVersion: NO_BASE, text: "x\n" });
  });
});
