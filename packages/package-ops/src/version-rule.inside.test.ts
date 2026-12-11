/**
 * A `##` section both people changed is combined inside it, construct by construct (2026-12-10, BV12 D1; write-path-v3
 * §4.1 "Inside a section"): two people's edits of neighbouring paragraphs of one section combine; the same paragraph,
 * list or table changed by both, or an insertion next to the other's edit, still keeps both versions. Slides keep their
 * rule (a slide both changed keeps both versions).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { kindForPath } from "./course-committer";
import { decideFile, mergeText, textParts, type FileKind } from "./version-rule";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const decide = (path: string, base: string, current: string, incoming: string, kind: FileKind = kindForPath(path)) =>
  decideFile({ path, kind, baseVersion: h(base), baseText: base, currentText: current, incomingText: incoming, fromOpenEditor: true });
const SG = "study-guide/gases.md";
const HEAD = "{{nyml\nkind: document\ntitle: Gases\n}}\n\n# Gases\n\n";
const sec = (title: string, ...paras: string[]) => `## ${title}\n\n${paras.join("\n\n")}\n\n`;
const doc = (...sections: string[]) => HEAD + sections.join("");

describe("[IN.1] neighbouring paragraphs of one section combine", () => {
  const base = doc(sec("Objectives", "QA anchor."), sec("First section", "Start writing here.", "PA anchor.", "PB anchor."));
  it("the BV12 case: one edits PA, the other the next paragraph PB", async () => {
    const cur = base.replace("PA anchor.", "PA anchor. e1");
    const inc = base.replace("PB anchor.", "PB anchor. f1");
    expect(await decide(SG, base, cur, inc)).toEqual({ outcome: "combined", write: base.replace("PA anchor.", "PA anchor. e1").replace("PB anchor.", "PB anchor. f1") });
    // Either order.
    expect(await decide(SG, base, inc, cur)).toEqual({ outcome: "combined", write: base.replace("PA anchor.", "PA anchor. e1").replace("PB anchor.", "PB anchor. f1") });
  });
  it("a heading's words and a paragraph of its section; a paragraph added at the end and one edited at the start", async () => {
    const cur = base.replace("## First section", "## The first section");
    const inc = base.replace("Start writing here.", "Start here.");
    expect(await decide(SG, base, cur, inc)).toMatchObject({ outcome: "combined", write: base.replace("## First section", "## The first section").replace("Start writing here.", "Start here.") });
    const add = base.replace("PB anchor.\n", "PB anchor.\n\nA new last paragraph.\n");
    expect(await decide(SG, base, add, inc)).toMatchObject({ outcome: "combined", write: add.replace("Start writing here.", "Start here.") });
  });
  it("the section keeps its id once (an id-carrying heading, a paragraph edited by each)", async () => {
    const b = doc(sec("Pressure{{attrs[#blk-aaaaaaaa01]}}", "One.", "Two.", "Three."), sec("Volume", "V."));
    const r = await decide(SG, b, b.replace("One.", "One!"), b.replace("Three.", "Three!"));
    expect(r).toMatchObject({ outcome: "combined" });
    if (r.outcome === "combined") expect(r.write.match(/blk-aaaaaaaa01/g)).toHaveLength(1);
  });
  it("README and paged documents (`blocks` by section) combine inside too", async () => {
    const b = "# Lab safety\n\nGoggles on.\n\nGloves on.\n";
    expect(await decide("handouts/lab.paged.md", b, b.replace("Goggles on.", "Goggles on, always."), b.replace("Gloves on.", "Gloves on, too."), "blocks")).toMatchObject({ outcome: "combined" });
  });
});

describe("[IN.2] what still keeps both versions", () => {
  const base = doc(sec("S", "Alpha.", "Beta.", "- one\n- two", "| a | b |\n|---|---|\n| 1 | 2 |"));
  const both = async (cur: string, inc: string, kind?: FileKind) => {
    const d = await decide(SG, base, cur, inc, kind);
    expect(d.outcome, `${cur}\n---\n${inc}`).toBe("both-changed");
    if (d.outcome === "both-changed") expect(new Set([d.top, d.kept])).toEqual(new Set([cur, inc]));
  };
  it("the same paragraph, the same list, the same table", async () => {
    await both(base.replace("Alpha.", "Alpha 1."), base.replace("Alpha.", "Alpha 2."));
    await both(base.replace("- one", "- uno"), base.replace("- two", "- dos"));
    await both(base.replace("| 1 | 2 |", "| 1 | 3 |"), base.replace("| a | b |", "| a | c |"));
  });
  it("an insertion next to the other's edit, or two insertions at one place", async () => {
    await both(base.replace("Beta.", "Beta!"), base.replace("Alpha.\n\n", "Alpha.\n\nNew.\n\n"));
    await both(base.replace("Alpha.\n\n", "Alpha.\n\nX.\n\n"), base.replace("Alpha.\n\n", "Alpha.\n\nY.\n\n"));
  });
  it("slides: a slide both changed keeps both versions (A5.2)", async () => {
    const deck = (a: string, b: string) => `{{nyml\nkind: slides\ntitle: G\n}}\n\n## One\n\n${a}\n\n${b}\n\n---\n\n## Two\n\nx\n`;
    const d = await decide("slides/g.slides.md", deck("a", "b"), deck("A", "b"), deck("a", "B"), "blocks");
    expect(d.outcome).toBe("both-changed");
  });
  it("whole and keep-both unchanged", async () => {
    await both(base.replace("Alpha.", "Alpha!"), base.replace("Beta.", "Beta!"), "whole");
  });
});

describe("[IN.3] never lose text (property: 400 random pairs of paragraph changes inside one section)", () => {
  function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
  it("combined: every change of each side is there, every paragraph neither changed is there once; else both kept", async () => {
    const rand = rng(20261210);
    let combined = 0, kept = 0;
    for (let round = 0; round < 400; round++) {
      const n = 3 + Math.floor(rand() * 4);
      const paras = Array.from({ length: n }, (_, k) => `P${k} text.`);
      const base = doc(sec("Intro", "I."), sec("S", ...paras), sec("End", "E."));
      const side = (tag: string) => {
        const ps = [...paras];
        const ops: string[] = [];
        for (let k = 0, m = 1 + Math.floor(rand() * 2); k < m; k++) {
          const at = Math.floor(rand() * ps.length);
          const r = rand();
          if (r < 0.6) { ps[at] = `${ps[at]} ${tag}${round}x${k}`; ops.push(`${tag}${round}x${k}`); }
          else if (r < 0.8) { ps.splice(at + 1, 0, `New ${tag}${round}x${k}.`); ops.push(`New ${tag}${round}x${k}.`); }
          else if (ps.length > 1) ps.splice(at, 1);
        }
        return { text: doc(sec("Intro", "I."), sec("S", ...ps), sec("End", "E.")), ps, ops };
      };
      const c = side("c"), i = side("i");
      if (c.text === base || i.text === base || c.text === i.text) continue;
      const d = await decide(SG, base, c.text, i.text);
      if (d.outcome === "both-changed") { kept++; expect(new Set([d.top, d.kept])).toEqual(new Set([c.text, i.text])); continue; }
      expect(d.outcome).toBe("combined");
      if (d.outcome !== "combined") continue;
      combined++;
      for (const s of [c, i]) for (const t of s.ops) if (s.text.includes(t)) expect(d.write, t).toContain(t);
      // A paragraph neither side changed or removed is there exactly once.
      for (const p of paras) if (c.ps.includes(p) && i.ps.includes(p)) expect(d.write.split(`\n${p}\n`).length - 1, p).toBe(1);
      // A paragraph one side removed and the other left alone is gone.
      for (const p of paras) if (c.ps.includes(p) !== i.ps.includes(p)) expect(d.write.includes(`\n${p}\n`), p).toBe(false);
      // The section structure is kept: as many `##` sections as the base.
      expect(textParts(d.write, "md").length).toBe(textParts(base, "md").length);
    }
    expect(combined).toBeGreaterThan(100);
    expect(kept).toBeGreaterThan(30);
  });
  it("mergeText at section unit with no orz kind (plain text) is one block, as before", () => {
    expect(mergeText("a\n\nb\n", "A\n\nb\n", "a\n\nB\n", null).ok).toBe(false);
  });
});
