/**
 * Closed loop round 5 — parseStudyGuide runs in linear time (P5.B.1.ad,
 * regex review). Two patterns backtracked super-linearly on one crafted line:
 * the H2 pattern `^##\s+(.*)$` (every split of a space run before a stray
 * `\r`) and the tolerant marker `\{\{attrs\[#(blk-[^\]]*)\]\}\}` (a rescan to
 * the next `]` from every unclosed opener). Both are replaced; differential
 * tests pin them to the old patterns.
 */
import { describe, expect, it } from "vitest";
import { splitBlocks } from "orz-markdown/carrier";
import { parseStudyGuide } from "./block-parse";

const time = (f: () => unknown) => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const OLD_ANY_MARKER = /\{\{attrs\[#(blk-[^\]]*)\]\}\}/;
/** A CommonMark ATX level-2 heading line (the oracle for the parser's sections since A5). */
const ATX_H2 = /^ {0,3}##(?:[ \t]|$)/;

describe("parseStudyGuide is linear (round 5, P5.B.1.ad; A5: sections from orz-markdown)", () => {
  it("[P5.B.1.ad][A5.6] a crafted heading (32k spaces before a stray return, 20k unclosed markers) costs no more than orz-markdown's own split of it", () => {
    const lines = [
      "## " + " ".repeat(32_000) + "x\r",
      "##" + "\t ".repeat(16_000) + "x y",
      "## T" + "{{attrs[#blk-".repeat(20_000),
      "## T" + "{{attrs[#blk-a]".repeat(20_000) + "{{attrs[#blk-abcdefgh1234]}}",
    ];
    for (const line of lines) {
      const text = `# Ch\n\n${line}\n\nbody\n`;
      splitBlocks(text, { kind: "md", unit: "section", depth: 2 }); // warm
      const parser = Math.min(time(() => splitBlocks(text, { kind: "md", unit: "section", depth: 2 })), time(() => splitBlocks(text, { kind: "md", unit: "section", depth: 2 })));
      // The round-5 regexes are gone; what's left is one parse (bounded by orz-markdown, CLAIMS B.8) plus linear work.
      expect(time(() => parseStudyGuide(text)), line.slice(0, 20)).toBeLessThan(parser * 2 + 50);
    }
    expect(parseStudyGuide(`${lines[3]}\n`).blocks[0]!.id).toBe("blk-abcdefgh1234");
  }, 30_000); // each crafted line is a ~0.5 s parse (orz-markdown), several times

  it("[P5.B.1.ad][A5.6] headings are the parser's ATX `##` headings; titles read as the round-4 patterns read them, ids the parser's else theirs", () => {
    const alphabet = ["#", "##", " ", "\t", " ", "x", "]", "}}", "]}}", "{{attrs[#", "{{attrs[#blk-", "blk-", "abcdefgh1234", "-z", "{"];
    const rand = rng(424242);
    for (let i = 0; i < 40_000; i++) {
      let line = rand() < 0.7 ? "##" : "";
      const n = Math.floor(rand() * 10);
      for (let k = 0; k < n; k++) line += alphabet[Math.floor(rand() * alphabet.length)];
      const got = parseStudyGuide(line).blocks;
      if (!ATX_H2.test(line)) {
        expect(got, JSON.stringify(line)).toEqual([]);
        continue;
      }
      const text = line.replace(/^ {0,3}##/, "");
      const raw = text.match(OLD_ANY_MARKER)?.[1];
      expect(got.length, JSON.stringify(line)).toBe(1);
      expect(got[0]!.title, JSON.stringify(line)).toBe(text.replace(OLD_ANY_MARKER, "").trim());
      // The parser's id wins where it reads one (the id the renderer anchors); else the tolerant marker's, as before.
      const parserId = line.includes("{{") ? (splitBlocks(line, { kind: "md", unit: "section", depth: 2 }).find((b) => b.type === "section")?.id ?? null) : null;
      expect(got[0]!.id, JSON.stringify(line)).toBe(parserId ?? (raw && /^blk-[a-z0-9]{8,}$/.test(raw) ? raw : null));
    }
  }, 30_000); // 40 000 parses

  it("[A5.6] a carriage return ends a line for the parser: CR LF headings are sections", () => {
    const { preamble, blocks } = parseStudyGuide("# Ch\r\n\r\n## A{{attrs[#blk-abcdefgh1234]}}\r\nbody\r\n");
    expect(preamble).toBe("# Ch");
    expect(blocks).toEqual([{ id: "blk-abcdefgh1234", title: "A", body: "body" }]);
  });
});
