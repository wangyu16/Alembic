/** G9 critic 4: a chosen answer without the words its question needs is named, never dropped silently. */
import { describe, expect, it } from "vitest";
import { digestAnswersFrom, keptOpenLine, needChoiceLine, shownDetail, needWordsLine } from "./digest-answers";

const qs = [
  { id: "a", choices: ["Accept as mine", "Later"], recommended: "Accept as mine", words: "required" as const },
  { id: "b", choices: ["Accept as mine", "Later"], words: "required" as const, wordsSuggested: "I wrote it." },
  { id: "c", choices: ["Yes", "No"] },
];
const form = (v: Record<string, string>) => ({ get: (k: string) => v[k] ?? null });
const who = { userId: "u1", at: "2026-11-17T10:00:00Z" };

describe("digest answers from the form", () => {
  it("a choice without the required words isn't taken, and is named", () => {
    const r = digestAnswersFrom(qs, form({ "q:a": "Accept as mine", "q:c": "Yes" }), who);
    expect(Object.keys(r.answers)).toEqual(["c"]);
    expect(r.needWords).toEqual(["a"]);
    expect(needWordsLine(r.needWords.length, 1)).toBe("1 answer wasn't sent: it needs a few words of your own in the box under it. The other answer was sent.");
  });
  it("with the words, it is taken with them", () => {
    const r = digestAnswersFrom(qs, form({ "q:a": "Accept as mine", "w:a": "Mine." }), who);
    expect(r.answers["a"]).toEqual({ answer: "Accept as mine", words: "Mine.", by: "u1", at: who.at });
    expect(r.needWords).toEqual([]);
  });
  it("empty questions stay open without a word said; a choice not offered is ignored", () => {
    const r = digestAnswersFrom(qs, form({ "q:c": "Maybe" }), who);
    expect(r).toEqual({ answers: {}, needWords: [], needChoice: [], keptOpen: [] });
    expect(needWordsLine(0, 0)).toBeNull();
  });
  it("accept all takes the suggestions with their suggested words; one needing words without a suggestion is named", () => {
    const r = digestAnswersFrom(qs.map((q) => ({ ...q, recommended: q.recommended ?? q.choices[0] })), form({}), { ...who, acceptAll: true });
    expect(Object.keys(r.answers).sort()).toEqual(["b", "c"]);
    expect(r.answers["b"]!.words).toBe("I wrote it.");
    expect(r.needWords).toEqual(["a"]);
    expect(needWordsLine(2, 0)).toBe("2 answers weren't sent: each needs a few words of your own in the box under it.");
  });

  describe("a grouped question (family FC-16 v1 §3)", () => {
    const g = { id: "g", choices: ["Apply", "Keep", "Later"], recommended: "Apply", group: { places: [{ id: "p1" }, { id: "p.2" }, { id: "p3" }] } };
    it("one answer for all; exceptions for listed places only, each a choice other than the answer; \"same as all\" sends none", () => {
      const r = digestAnswersFrom([g], form({ "q:g": "Apply", "x:g:p1": "Keep", "x:g:p.2": "", "x:g:p3": "Apply", "x:g:p9": "Later", "x:g:p1x": "Keep" }), who);
      expect(r.answers["g"]).toEqual({ answer: "Apply", by: "u1", at: who.at, exceptions: { p1: "Keep" } });
      expect(r.needChoice).toEqual([]);
    });
    it("a value not among the choices is ignored; with no exception left, none is attached", () => {
      const r = digestAnswersFrom([g], form({ "q:g": "Keep", "x:g:p1": "Something else", "x:g:p3": "Keep" }), who);
      expect(r.answers["g"]).toEqual({ answer: "Keep", by: "u1", at: who.at });
    });
    it("exceptions without an answer for all aren't taken, and the question is named and said", () => {
      const r = digestAnswersFrom([g, qs[2]!], form({ "x:g:p1": "Keep", "q:c": "Yes" }), who);
      expect(Object.keys(r.answers)).toEqual(["c"]);
      expect(r.needChoice).toEqual(["g"]);
      expect(needChoiceLine(r.needChoice.length, 1)).toBe("1 answer wasn't sent: choose an answer for all places first; your exceptions go with it. The other answer was sent.");
      expect(needChoiceLine(0, 1)).toBeNull();
    });
    it("accept all takes the suggestion for every place and sends no exceptions", () => {
      const r = digestAnswersFrom([g], form({ "x:g:p1": "" }), { ...who, acceptAll: true });
      expect(r.answers["g"]).toEqual({ answer: "Apply", by: "u1", at: who.at, via: "accept-all" });
      expect(r.needChoice).toEqual([]);
      expect(r.keptOpen).toEqual([]);
    });
    it("audit 2026-11-19 L-1: shown with its list, a grouped question's detail leaves out its fallback line (the list in words)", () => {
      const detail = "This comes up in 3 places.\nThe first places: a · b · c\nYou chose Later last time.";
      expect(shownDetail({ detail, group: { places: [{ id: "p1" }], fallback: "The first places: a · b · c" } })).toBe("This comes up in 3 places.\nYou chose Later last time.");
      expect(shownDetail({ detail, group: { places: [{ id: "p1" }] } })).toBe(detail);
      expect(shownDetail({ detail })).toBe(detail);
      expect(shownDetail({})).toBe("");
    });
    it("audit 2026-11-19 L-3: accept all leaves a grouped question with an exception set open, and says so", () => {
      const r = digestAnswersFrom([g, qs[2]!], form({ "x:g:p1": "Keep" }), { ...who, acceptAll: true });
      expect(r.answers["g"]).toBeUndefined();
      expect(r.keptOpen).toEqual(["g"]);
      expect(keptOpenLine(1, Object.keys(r.answers).length)).toBe("1 answer wasn't sent: you chose another answer for some places, so “Accept all suggested” left it for you to send with your choice.");
      expect(keptOpenLine(2, 0)).toBe("2 answers weren't sent: you chose another answer for some places, so “Accept all suggested” left them for you to send with your choice.");
      expect(keptOpenLine(0, 1)).toBeNull();
    });
  });
});
