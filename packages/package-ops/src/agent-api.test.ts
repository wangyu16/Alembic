import { describe, expect, it } from "vitest";
import { appliedAppend, HANDIN_LIMITS, parseDigest, parseEvent, parseHandIn } from "./agent-api";

const V = "a".repeat(64);
const ok = (b: unknown, role: "owner" | "co-author" = "co-author") => parseHandIn(b, role);

describe("reading the agent's hand-in (agent-runtime §11, §14, §15)", () => {
  it("[K1.40] a hand-in of edits, records, appends, proposals and questions is read as the agent's writes", () => {
    const r = ok({
      changesetId: "cs-0001-abc",
      files: [
        { path: "study-guide/gases.md", baseVersion: V, text: "# Gases\n" },
        { path: "provenance/coursewerk/CHECKED.json", baseVersion: null, text: "{}" },
        { path: "practice/new.md", movedFrom: "practice/old.md", baseVersion: null },
      ],
      appends: [{ path: "private/coursewerk/LOG.jsonl", baseVersion: V, append: "{\"step\":1}" }],
      courseOps: [{ op: "renameChapter", slug: "gases", title: "The Gas Laws" }],
      digest: { questions: [{ id: "q1", text: "Round to 3 significant figures?", choices: ["Yes", "No"], recommended: "Yes" }] },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.files.map((f) => f.path)).toEqual(["study-guide/gases.md", "provenance/coursewerk/CHECKED.json", "practice/new.md"]);
    expect(r.value.files[2]).toMatchObject({ movedFrom: "practice/old.md", text: null });
    expect(r.value.courseOps).toHaveLength(1);
    expect(r.value.questions[0]).toEqual({ id: "q1", text: "Round to 3 significant figures?", choices: ["Yes", "No"], recommended: "Yes" });
  });

  it("[K1.40] refused: files the agent may not write, records deleted or moved, appends outside .jsonl records, unclean paths, repeats, bad ids", () => {
    const one = (f: unknown) => ok({ changesetId: "cs-0001-abc", files: [f] });
    expect(one({ path: "alembic.json", baseVersion: V, text: "{}" }).ok).toBe(false);
    expect(one({ path: ".github/workflows/x.yml", baseVersion: null, text: "on: push" }).ok).toBe(false);
    expect(one({ path: "private/sources/x.json", baseVersion: null, text: "{}" }).ok).toBe(false);
    expect(one({ path: "README.md", baseVersion: V, text: "x" }).ok).toBe(false); // a course file: the lead's
    expect(one({ path: "study-guide/../alembic.json", baseVersion: V, text: "{}" }).ok).toBe(false);
    expect(one({ path: "private/coursewerk/LOG.jsonl", baseVersion: V, text: null }).ok).toBe(false);
    expect(one({ path: "provenance/coursewerk/A.md", movedFrom: "study-guide/gases.md", baseVersion: null }).ok).toBe(false);
    expect(one({ path: "study-guide/gases.md", baseVersion: null, text: null }).ok).toBe(false); // a delete names what was read
    expect(one({ path: "study-guide/gases.md", baseVersion: "HEAD", text: "x" }).ok).toBe(false);
    expect(ok({ changesetId: "cs-0001-abc", appends: [{ path: "study-guide/gases.md", baseVersion: V, append: "x" }] }).ok).toBe(false);
    expect(ok({ changesetId: "cs-0001-abc", files: [{ path: "practice/a.md", baseVersion: null, text: "a" }, { path: "practice/a.md", baseVersion: null, text: "b" }] }).ok).toBe(false);
    for (const id of ["short", "x".repeat(65), "has space!", 7]) expect(ok({ changesetId: id, files: [{ path: "practice/a.md", baseVersion: null, text: "a" }] }).ok).toBe(false);
    expect(ok({ changesetId: "cs-0001-abc" }).ok).toBe(false); // empty
    // A path no place of the course holds is refused, never an exception (C4 attack round L1).
    for (const p of ["weird/x.md", "evil.md"]) expect(ok({ changesetId: "cs-0001-abc", files: [{ path: p, baseVersion: null, text: "x" }] })).toMatchObject({ ok: false });
    expect(ok({ changesetId: "cs-0001-abc", courseOps: [{ op: "setLicense", license: "MIT; drop table" }] }).ok).toBe(false);
  });

  it("[K1.40] every list is bounded: content files, records, record bytes, operations, questions", () => {
    const many = (n: number, dir: string) => Array.from({ length: n }, (_, k) => ({ path: `${dir}/f${k}.md`, baseVersion: null, text: "x" }));
    expect(ok({ changesetId: "cs-0001-abc", files: many(HANDIN_LIMITS.contentFiles, "practice") }).ok).toBe(true);
    expect(ok({ changesetId: "cs-0001-abc", files: many(HANDIN_LIMITS.contentFiles + 1, "practice") }).ok).toBe(false);
    // Records don't count toward the 50 (§15 M1), but have their own bounds.
    expect(ok({ changesetId: "cs-0001-abc", files: [...many(50, "practice"), ...many(100, "provenance/coursewerk")] }).ok).toBe(true);
    expect(ok({ changesetId: "cs-0001-abc", files: many(HANDIN_LIMITS.recordFiles + 1, "provenance/coursewerk") }).ok).toBe(false);
    const big = "x".repeat(1024 * 1024);
    expect(ok({ changesetId: "cs-0001-abc", files: Array.from({ length: 5 }, (_, k) => ({ path: `private/coursewerk/r${k}.json`, baseVersion: null, text: big })) }).ok).toBe(false);
    expect(ok({ changesetId: "cs-0001-abc", courseOps: Array.from({ length: 11 }, () => ({ op: "renameChapter", slug: "gases", title: "G" })) }).ok).toBe(false);
    expect(parseDigest({ questions: Array.from({ length: 21 }, (_, k) => ({ id: `q${k}`, text: "Why?" })) }).ok).toBe(false);
  });

  it("[K1.40] a figure is base64, at most 4 MB, never a record; it is held apart until stored through the upload checks", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");
    const r = ok({ changesetId: "cs-fig-0001", files: [{ path: "assets/gases/fig.png", encoding: "base64", content: png }] });
    expect(r.ok && r.value.figures.map((f) => [f.path, f.bytes.length, f.baseBlob])).toEqual([["assets/gases/fig.png", 11, null]]);
    expect(r.ok && r.value.files).toEqual([]);
    for (const bad of [
      { path: "assets/gases/fig.png", encoding: "base64", content: "not base64!" },
      { path: "assets/gases/fig.png", encoding: "base64", content: "" },
      { path: "assets/gases/fig.png", encoding: "base64", content: Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64") },
      { path: "provenance/coursewerk/x.png", encoding: "base64", content: png },
      { path: "assets/gases/fig.png", encoding: "base64", content: png, baseBlob: "HEAD" },
      { path: "alembic.json", encoding: "base64", content: png },
    ]) expect(ok({ changesetId: "cs-fig-0002", files: [bad] }).ok).toBe(false);
  });

  it("[K1.40] questions are plain one-line text with unique ids and a recommendation among the choices", () => {
    expect(parseDigest({ questions: [{ id: "q1", text: "A?" }, { id: "q1", text: "B?" }] }).ok).toBe(false);
    expect(parseDigest({ questions: [{ id: "q1", text: "x".repeat(501) }] }).ok).toBe(false);
    expect(parseDigest({ questions: [{ id: "q1", text: "A?", choices: ["Yes", "No"], recommended: "Maybe" }] }).ok).toBe(false);
    expect(parseDigest({ questions: [{ id: "q1", text: "A?", recommended: "Yes" }] }).ok).toBe(false);
    expect(parseDigest({ questions: [{ id: "q1", text: "A?", choices: ["Yes"] }] }).ok).toBe(false);
    expect(parseDigest({ questions: [{ id: "q1", text: "A?", choices: ["a\u0007", "b"] }] }).ok).toBe(false);
  });

  it("[K1.54] a question may carry more text, links to course pages and a request for the person's own words (with suggested words); each is bounded", () => {
    const q = { id: "plan-gases", text: "Approve the plan for Gases?", choices: ["Approve", "Not yet"], recommended: "Approve" };
    const ok = parseDigest({ questions: [{ ...q, detail: "Two documents.\nVersion 2.", refs: ["concepts/gases.md", "concepts/gases.md"], words: "required", wordsSuggested: "I approve it." }] });
    expect(ok.ok && ok.value[0]).toEqual({ ...q, detail: "Two documents.\nVersion 2.", refs: ["concepts/gases.md"], words: "required", wordsSuggested: "I approve it." });
    for (const bad of [
      { detail: "x".repeat(2001) },
      { refs: ["../outside.md"] },
      { refs: Array.from({ length: 11 }, (_, k) => `p${k}.md`) },
      { words: "always" },
      { wordsSuggested: "no words requested" },
    ]) expect(parseDigest({ questions: [{ ...q, ...bad }] }).ok, JSON.stringify(bad).slice(0, 60)).toBe(false);
  });

  it("[FC16-G] a grouped question (family FC-16 v1 §3): one question, its places listed, unknown fields dropped", () => {
    const q = { id: "dash-01", text: "Use an en dash in number ranges?", choices: ["Apply the suggestion", "Keep it"], recommended: "Apply the suggestion" };
    const places = [
      { id: "p1", text: "Gases: \"pages 10-12 show…\"", detail: "pages 10–12", ref: "study-guide/gases.md", colour: "red" },
      { id: "p.2", text: "Liquids: \"1-3 atm…\"" },
    ];
    const r = parseDigest({ questions: [{ ...q, extra: 1, group: { v: 1, places, more: 3, note: "x" } }] });
    expect(r.ok && r.value[0]).toEqual({ ...q, group: { v: 1, places: [{ id: "p1", text: "Gases: \"pages 10-12 show…\"", detail: "pages 10–12", ref: "study-guide/gases.md" }, { id: "p.2", text: "Liquids: \"1-3 atm…\"" }], more: 3 } });
    // A newer group shape, or a group that isn't an object, is dropped: the question is shown as an older Alembic shows it.
    for (const group of [{ v: 2, places: [], more: "x" }, "group", 7, [1], null]) {
      expect(parseDigest({ questions: [{ ...q, group }] })).toEqual({ ok: true, value: [q] });
    }
    // Unknown question fields are still dropped.
    expect(parseDigest({ questions: [{ ...q, groups: { v: 1 } }] })).toEqual({ ok: true, value: [q] });
  });

  it("[FC16-G] a malformed v1 group refuses the hand-in, naming the field", () => {
    const q = { id: "dash-01", text: "Use an en dash?", choices: ["Apply", "Keep"] };
    const p = (o: object = {}) => ({ id: "p1", text: "Gases", ...o });
    const g = (o: object) => ({ v: 1, places: [p()], more: 0, ...o });
    const cases: Array<[object, string]> = [
      [{ id: "q", text: "No choices?", group: g({}) }, "digest.questions[0].group"],
      [{ ...q, group: g({ places: [] }) }, "digest.questions[0].group.places"],
      [{ ...q, group: g({ places: Array.from({ length: HANDIN_LIMITS.groupPlaces + 1 }, (_, k) => p({ id: `p${k}` })) }) }, "digest.questions[0].group.places"],
      [{ ...q, group: g({ places: "p1" }) }, "digest.questions[0].group.places"],
      [{ ...q, group: g({ more: -1 }) }, "digest.questions[0].group.more"],
      [{ ...q, group: g({ more: 1.5 }) }, "digest.questions[0].group.more"],
      [{ ...q, group: g({ more: undefined }) }, "digest.questions[0].group.more"],
      [{ ...q, group: g({ places: [p(), p()] }) }, "digest.questions[0].group.places[1].id"],
      [{ ...q, group: g({ places: [p({ id: "has space" })] }) }, "digest.questions[0].group.places[0].id"],
      [{ ...q, group: g({ places: [p({ id: "x".repeat(65) })] }) }, "digest.questions[0].group.places[0].id"],
      [{ ...q, group: g({ places: [p({ text: "" })] }) }, "digest.questions[0].group.places[0].text"],
      [{ ...q, group: g({ places: [p({ text: "x".repeat(501) })] }) }, "digest.questions[0].group.places[0].text"],
      [{ ...q, group: g({ places: [p({ text: "bell\u0007" })] }) }, "digest.questions[0].group.places[0].text"],
      [{ ...q, group: g({ places: [p({ text: "two\nlines" })] }) }, "digest.questions[0].group.places[0].text"],
      [{ ...q, group: g({ places: [p({ detail: "x".repeat(1001) })] }) }, "digest.questions[0].group.places[0].detail"],
      [{ ...q, group: g({ places: [p({ ref: "../outside.md" })] }) }, "digest.questions[0].group.places[0].ref"],
      [{ ...q, group: g({ places: [p({ ref: ["a.md"] })] }) }, "digest.questions[0].group.places[0].ref"],
      [{ ...q, group: g({ places: ["p1"] }) }, "digest.questions[0].group.places[0]"],
    ];
    for (const [question, field] of cases) {
      const r = parseDigest({ questions: [question] });
      expect(r.ok, JSON.stringify(question).slice(0, 80)).toBe(false);
      if (!r.ok) expect(r.reason.startsWith(field + ":") || r.reason.startsWith(field + "."), r.reason).toBe(true);
    }
    expect(parseDigest({ questions: [{ ...q, group: g({ places: Array.from({ length: 25 }, (_, k) => p({ id: `p${k}`, text: "x".repeat(500), detail: "y".repeat(1000) })) }) }] }).ok).toBe(true);
  });

  it("[FC16-G] audit 2026-11-19 L-1: a group's fallback is kept when it is one line of the question's detail; otherwise the hand-in is refused", () => {
    const q = { id: "dash-01", text: "Use an en dash?", choices: ["Apply", "Keep"], detail: "Applies to all 3.\nThe first places: Gases · Liquids" };
    const g = (o: object) => ({ v: 1, places: [{ id: "p1", text: "Gases" }], more: 0, ...o });
    const r = parseDigest({ questions: [{ ...q, group: g({ fallback: "The first places: Gases · Liquids" }) }] });
    expect(r.ok && r.value[0]?.group?.fallback).toBe("The first places: Gases · Liquids");
    for (const fallback of ["Not in the detail", "Applies to all 3.\nThe first places: Gases · Liquids", 7, "x".repeat(2001)]) {
      const bad = parseDigest({ questions: [{ ...q, group: g({ fallback }) }] });
      expect(bad.ok, String(fallback).slice(0, 40)).toBe(false);
      if (!bad.ok) expect(bad.reason.startsWith("digest.questions[0].group.fallback:"), bad.reason).toBe(true);
    }
  });

  it("[K1.40] events: the database's kinds; a newer kind is kept as progress (never an approval); payloads at most 64 KiB", () => {
    expect(parseEvent({ kind: "progress", payload: { text: "Reading chapter 6" } }).ok).toBe(true);
    // [ES-7] The kinds are the database's (question included); a newer kind is kept as progress with payload.kind,
    // never refused and never stored under a kind the database lacks (extension-seams-v3 §3).
    expect(parseEvent({ kind: "question", payload: { text: "Which?" } })).toEqual({ ok: true, value: { kind: "question", payload: { text: "Which?" } } });
    for (const kind of ["approve", "publish", "both-changed"]) {
      expect(parseEvent({ kind, payload: { text: "x" } })).toEqual({ ok: true, value: { kind: "progress", payload: { text: "x", kind } } });
    }
    for (const kind of ["", "Approve", "a b", "x".repeat(41), 7]) expect(parseEvent({ kind, payload: {} }).ok).toBe(false);
    expect(parseEvent({ kind: "message", payload: { t: "x".repeat(70_000) } }).ok).toBe(false);
  });

  it("[K1.40] an append lands only on the log version it was read at", () => {
    expect(appliedAppend("a\n", V, { baseVersion: V, append: "b" })).toBe("a\nb\n");
    expect(appliedAppend("a", V, { baseVersion: V, append: "b\n" })).toBe("a\nb\n");
    expect(appliedAppend("a\n", "b".repeat(64), { baseVersion: V, append: "b" })).toBeNull();
    expect(appliedAppend(null, null, { baseVersion: V, append: "b" })).toBeNull();
  });
});
