import { describe, expect, it } from "vitest";
import { cardsOf, needsYouCount } from "./needs-you-cards";

const item = (id: string, kind: string, at: string, path?: string, op?: string) =>
  ({ id, kind, created_at: `2026-11-10T10:${at}:00Z`, payload: path ? { path, ...(op ? { action: { op } } : {}) } : null });

describe("cardsOf", () => {
  it("one card per page for two-version items, newest on top, where the page's first item was", () => {
    const cards = cardsOf([
      item("a1", "both-changed", "01", "ch1/map.md"),
      item("q", "question", "02"),
      item("b1", "both-changed", "03", "ch1/guide.md"),
      item("a2", "both-changed", "04", "ch1/map.md"),
      item("a3", "both-changed", "05", "ch1/map.md"),
    ]);
    expect(cards.map((c) => [c.lead.id, c.earlier.map((e) => e.id)])).toEqual([
      ["a3", ["a2", "a1"]],
      ["q", []],
      ["b1", []],
    ]);
  });
  it("other kinds and chapter restores are never folded", () => {
    const cards = cardsOf([
      item("r1", "both-changed", "01", "ch1", "restoreChapter"),
      item("r2", "both-changed", "02", "ch1", "restoreChapter"),
      item("e1", "edited-elsewhere", "03", "x.md"),
      item("e2", "edited-elsewhere", "04", "x.md"),
    ]);
    expect(cards.map((c) => c.lead.id)).toEqual(["r1", "r2", "e1", "e2"]);
  });
});

describe("needsYouCount", () => {
  it("counts each open question of a digest, a grouped question as one, other items as one, only those addressed to me", () => {
    const places = Array.from({ length: 25 }, (_, k) => ({ id: `p${k}`, text: `Place ${k}` }));
    const digest = { addressed_to: ["me"], payload: { digest: true, questions: [{ id: "a" }, { id: "g", group: { v: 1, places, more: 40 } }, { id: "c" }] }, answer: { answers: { a: { answer: "Yes" } } } };
    const other = { addressed_to: [], payload: null, answer: null };
    const notMine = { addressed_to: ["you"], payload: null, answer: null };
    expect(needsYouCount([digest, other, notMine], "me")).toBe(3); // g and c, plus the other item
    // All answered but still open (the assistant hasn't caught up): it counts 1.
    expect(needsYouCount([{ ...digest, answer: { answers: { a: "x", g: "y", c: "z" } } }], "me")).toBe(1);
  });
});
