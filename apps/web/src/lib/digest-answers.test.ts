/** G9 critic 4: a chosen answer without the words its question needs is named, never dropped silently. */
import { describe, expect, it } from "vitest";
import { digestAnswersFrom, needWordsLine } from "./digest-answers";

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
    expect(r).toEqual({ answers: {}, needWords: [] });
    expect(needWordsLine(0, 0)).toBeNull();
  });
  it("accept all takes the suggestions with their suggested words; one needing words without a suggestion is named", () => {
    const r = digestAnswersFrom(qs.map((q) => ({ ...q, recommended: q.recommended ?? q.choices[0] })), form({}), { ...who, acceptAll: true });
    expect(Object.keys(r.answers).sort()).toEqual(["b", "c"]);
    expect(r.answers["b"]!.words).toBe("I wrote it.");
    expect(r.needWords).toEqual(["a"]);
    expect(needWordsLine(2, 0)).toBe("2 answers weren't sent: each needs a few words of your own in the box under it.");
  });
});
