/**
 * Continue's recap (assistant-sessions-v3 §2.1, §22.5; second blind check 2026-12-08: "My notes leave out the first
 * three messages", and a change kept then undone read as still in the course): the whole conversation within the
 * budget, and what became of every changed file, by path and outcome only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
const { buildRecap, changesSection, RECAP_CHARS, RECAP_CHANGES_CHARS } = await import("./assistant-panel");

const turns = (n: number, size = 400) => Array.from({ length: n }, (_, k) => ({
  message: `Message ${k + 1}: ${"please change the gases page ".repeat(Math.ceil(size / 29)).slice(0, size)}`,
  reply: `Reply ${k + 1}: ${"I changed the page as asked ".repeat(Math.ceil(size / 27)).slice(0, size)}`,
  status: "done",
}));

describe("[AS.P12n] the recap keeps the whole conversation (§22.5)", () => {
  it("a short conversation: every message and reply in full, oldest first", () => {
    const r = buildRecap({ turns: turns(3, 80), changes: [] });
    expect(r).toMatch(/^This continues an earlier conversation/);
    expect(r.indexOf("1. They asked: Message 1")).toBeLessThan(r.indexOf("3. They asked: Message 3"));
    expect(r).toContain("You answered: Reply 1");
    expect(r).not.toMatch(/left out/i);
  });

  it("[AS.P12] a long one: the start is never dropped; older turns are told more briefly; it fits", () => {
    for (const n of [8, 20, 60, 400]) {
      const r = buildRecap({ turns: turns(n, 600), changes: [{ path: "study-guide/gases.md", outcome: "undone" }] });
      expect(r.length, String(n)).toBeLessThanOrEqual(RECAP_CHARS);
      expect(r, String(n)).toContain("1. They asked: Message 1");
      expect(r, String(n)).toContain(`They asked: Message ${n}`);
      expect(r, String(n)).not.toMatch(/left out/i);
      // The changes section is always there, whole.
      expect(r, String(n)).toContain("Kept, then undone by them from History (back as it was before): study-guide/gases.md");
    }
    // Between: the newest turn keeps more of its reply than the oldest.
    const r = buildRecap({ turns: turns(8, 600), changes: [] });
    const first = /1\. They asked: [^\n]*(\n {3}You answered: [^\n]*)?/.exec(r)![0];
    const last = /8\. They asked: [^\n]*(\n {3}You answered: [^\n]*)?/.exec(r)![0];
    expect(last.length).toBeGreaterThan(first.length);
    // Very long: the middle named by its gist, on one line.
    expect(buildRecap({ turns: turns(400, 600), changes: [] })).toMatch(/\d+–\d+\. In short, they asked about: Message \d+/);
  });

  it("[AS.P12] what happened to the changes: each outcome with its paths, never file text; bounded, every outcome kept", () => {
    const sec = changesSection([
      { path: "study-guide/gases.md", outcome: "kept" },
      { path: "study-guide/gases.md", outcome: "kept" },
      { path: "slides/gases.slides.md", outcome: "undone" },
      { path: "study-guide/thermo.md", outcome: "left-out" },
      { path: "study-guide/avogadro.md", outcome: "discarded" },
      { path: "private/answers.md", outcome: "unsaved" },
    ]);
    expect(sec.split("\n")).toEqual([
      "What happened to the changes you made (paths only):",
      "- Kept (saved to the course; each in its History): study-guide/gases.md",
      "- Kept, then undone by them from History (back as it was before): slides/gases.slides.md",
      "- Left out by them (put back as it was): study-guide/thermo.md",
      "- Discarded by them (put back as it was): study-guide/avogadro.md",
      "- Still unsaved, waiting for them to keep or discard (read the course as it is now): private/answers.md",
    ]);
    expect(changesSection([])).toBe("");
    const many = changesSection([
      ...Array.from({ length: 300 }, (_, k) => ({ path: `notes/file-${k}.md`, outcome: "kept" as const })),
      { path: "study-guide/gases.md", outcome: "undone" as const },
    ]);
    expect(many.length).toBeLessThanOrEqual(RECAP_CHANGES_CHARS);
    expect(many).toMatch(/and \d+ more/);
    expect(many).toContain("study-guide/gases.md");
  });

  it("a conversation that itself continued an earlier one says so", () => {
    expect(buildRecap({ turns: turns(1, 20), changes: [], earlier: "Tighten the Gases slides" })).toMatch(/which itself went on from “Tighten the Gases slides”/);
  });
});
