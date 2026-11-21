/**
 * Blind round G9, C1: when try mode can't write a new chapter, the visitor reads, in plain words, that the sample shown
 * is a ready-made chapter about its actual topic (Photosynthesis), why, and when it is likely back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE_TOPIC } from "./examples";
import { TRY_WORDS, trySaveStatus, tryNotice } from "./notice";

describe("try mode's notice when it shows the ready-made sample (G9 C1)", () => {
  it("the ready-made sample is about Photosynthesis, as its parts are", () => {
    expect(EXAMPLE_TOPIC).toBe("Photosynthesis");
  });

  const cases: Array<[string, string, RegExp, RegExp]> = [
    ["no demo budget this month", "try mode is resting: no demo budget this month", /budget/i, /next month/i],
    ["the month's budget used up", "Not enough credit", /budget/i, /next month/i],
    ["many people at once", "try mode is busy: hourly limit reached", /many people/i, /hour/i],
    ["this browser's daily limit", "daily limit for this browser reached", /today/i, /tomorrow/i],
    ["this network's daily limit", "daily limit for this network reached", /today/i, /tomorrow/i],
    ["anything else", "relation \"public.try_runs\" does not exist", /can't write a new/i, /later/i],
  ];
  for (const [what, raw, why, when] of cases) {
    it(`${what}: names the sample's topic, says why and when it's likely back, in plain words`, () => {
      const n = tryNotice(raw, "Buffers in blood");
      expect(n).toContain("ready-made sample chapter about Photosynthesis");
      expect(n).toContain("not about “Buffers in blood”");
      expect(n).toMatch(why);
      expect(n).toMatch(when);
      expect(n).not.toMatch(/relation|public\.|credit|exception|hash/i);
    });
  }

  it("no topic repeat when the visitor asked for Photosynthesis itself", () => {
    expect(tryNotice("try mode is resting: no demo budget this month", "photosynthesis")).not.toMatch(/not about/);
  });
});

describe("the demo editor's save words (G9 C1)", () => {
  it("never \"Saved\": nothing is kept", () => {
    expect(trySaveStatus().text).toBe("Not kept");
    expect(trySaveStatus().tone).not.toBe("saved");
  });
});

describe("the demo editor's own words (G9 re-check, family D-149)", () => {
  it("its Save button reads Download a copy and the toast after it never says Saved", () => {
    expect(TRY_WORDS.save).toBe("Download a copy");
    expect(TRY_WORDS.saved).not.toMatch(/saved/i);
  });

  it("the demo gives them to its editor through the kit's setWords, not by reaching into the editor's markup", () => {
    const src = readFileSync(join(__dirname, "../../app/try/try-app.tsx"), "utf8");
    expect(src).toMatch(/\.setWords\?\.\(TRY_WORDS\)/);
    expect(src).not.toMatch(/shadowRoot|orz-editor__save|labelSaveButton/);
  });
});
