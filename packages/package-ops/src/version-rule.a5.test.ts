/**
 * Claims A5.1–A5.6 of docs/specs/v3/write-path-v3.md §4.1: the version rule combines by the blocks orz-markdown
 * sees (`splitBlocks` / `canonicalize` / `blockFingerprint`, orz-markdown 2.8.0, FC-02 "Stability limits").
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockKind, decideFile, mergeBlocks, mergeText, splitBlocks, textParts, type FileChangeInput, type FileKind } from "./version-rule";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const decide = (path: string, kind: FileKind, base: string, current: string, incoming: string, extra: Partial<FileChangeInput> = {}) =>
  decideFile({ path, kind, baseVersion: h(base), baseText: base, currentText: current, incomingText: incoming, fromOpenEditor: false, ...extra });

/* ------------------------------------------------------------------ *
 * The merge before A5, kept here as the oracle for A5.1.
 * ------------------------------------------------------------------ */
function oldSplit(text: string): string[] {
  const lines = text.split(/(?<=\n)/);
  const out: string[] = [];
  let cur = "";
  let fence: string | null = null;
  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, "");
    const f = /^(```|~~~)/.exec(bare);
    if (f) {
      if (fence === null) fence = f[1]!;
      else if (bare.startsWith(fence)) fence = null;
    }
    if (fence === null && !f && /^##\s+\S/.test(bare) && cur !== "") {
      out.push(cur);
      cur = "";
    }
    cur += line;
  }
  if (cur !== "") out.push(cur);
  return out;
}
interface Hk { start: number; end: number; with: string[] }
function oldHunks(base: string[], other: string[]): Hk[] {
  const n = base.length, m = other.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = base[i] === other[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: Hk[] = [];
  let i = 0, j = 0;
  let open: Hk | null = null;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === other[j]) { if (open) out.push(open); open = null; i++; j++; }
    else if (j < m && (i === n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) { open ??= { start: i, end: i, with: [] }; open.with.push(other[j]!); j++; }
    else { open ??= { start: i, end: i, with: [] }; open.end = i + 1; i++; }
  }
  if (open) out.push(open);
  return out.flatMap((hk) => (hk.end - hk.start === hk.with.length && hk.with.length > 1 ? hk.with.map((w, k) => ({ start: hk.start + k, end: hk.start + k + 1, with: [w] })) : [hk]));
}
function oldMerge(baseT: string, curT: string, incT: string): string | null {
  const base = oldSplit(baseT), hc = oldHunks(base, oldSplit(curT));
  const same = (x: Hk, y: Hk) => x.start === y.start && x.end === y.end && x.with.length === y.with.length && x.with.every((w, k) => w === y.with[k]);
  const hi = oldHunks(base, oldSplit(incT)).filter((y) => !hc.some((x) => same(x, y)));
  const conflicts = (a: Hk, b: Hk) => {
    const aI = a.start === a.end, bI = b.start === b.end;
    if (aI && bI) return a.start === b.start;
    if (aI) return a.start >= b.start && a.start <= b.end;
    if (bI) return b.start >= a.start && b.start <= a.end;
    return a.start < b.end && b.start < a.end;
  };
  for (const a of hc) for (const b of hi) if (conflicts(a, b)) return null;
  const all = [...hc.map((x) => ({ ...x, side: 0 })), ...hi.map((x) => ({ ...x, side: 1 }))].sort((x, y) => x.start - y.start || x.end - y.end || x.side - y.side);
  const out: string[] = [];
  let pos = 0;
  for (const x of all) { while (pos < x.start) out.push(base[pos++]!); out.push(...x.with); pos = Math.max(pos, x.end); }
  while (pos < base.length) out.push(base[pos++]!);
  return out.join("");
}

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */
const starter = readFileSync(new URL("../../../type-packages/oer-course/1/starters/study-guide.md", import.meta.url), "utf8")
  .replaceAll("{{title}}", "Gases").replaceAll("{{uid}}", "doc-abcdefghijkl");
const forkFixture = readFileSync(new URL("./__fixtures__/fork-v2/study-guide/ch1.md", import.meta.url), "utf8");
const sg = (...sections: string[]) => "# Gases\n\nIntro.\n\n" + sections.map((s, i) => `## S${i + 1}\n\n${s}\n\n`).join("");
const rich = [
  "{{nyml\nkind: document\nformat: 1\ntitle: Gases\nuid: doc-abcdefghijkl\n}}\n\n# Gases\n\nIntro with $x^2$.\n\n",
  "## Pressure{{attrs[#blk-aaaaaaaa01]}}\n\nForce per area.\n\n```\n## not a heading\n```\n\n### Detail\n\n- a\n- b\n\n",
  "## Volume{{attrs[#blk-bbbbbbbb02]}}\n\n$$\nV = nRT/P\n$$\n\n::: note\nA callout.\n:::\n\n",
  "## Temperature{{attrs[#blk-cccccccc03]}}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n",
  "## Moles{{attrs[#blk-dddddddd04]}}\n\nLast section.\n",
].join("");
const FIXTURES = [sg("one", "two", "three", "four"), starter, forkFixture, rich];

/** The study guide's sections (old split), each edited, deleted, or with a section inserted after it. */
function edits(text: string): Array<{ name: string; at: number; apply: (parts: string[]) => string[] }> {
  const n = oldSplit(text).length;
  const out: Array<{ name: string; at: number; apply: (parts: string[]) => string[] }> = [];
  for (let k = 0; k < n; k++) {
    out.push({ name: `edit ${k}`, at: k, apply: (p) => p.map((s, i) => (i === k ? s.replace(/\n*$/, (m) => `\nEdited ${k} here.\n${m || ""}`) : s)) });
    if (k > 0) out.push({ name: `delete ${k}`, at: k, apply: (p) => p.filter((_, i) => i !== k) });
    out.push({ name: `insert after ${k}`, at: k + 0.5, apply: (p) => [...p.slice(0, k + 1), `## New ${k}\n\nInserted ${k}.\n\n`, ...p.slice(k + 1)] });
  }
  return out;
}

describe("A5.1 study guides: the same results as before A5 on the existing fixtures", () => {
  it("[A5.1] every pair of section edits that combined before combines to the identical text; none that conflicted before loses text now", async () => {
    let compared = 0;
    for (const base of FIXTURES) {
      const parts = oldSplit(base);
      // Each fixture's last section ends with a blank line, as an editor writes it: an append then changes no section.
      if (!/\n\n$/.test(parts[parts.length - 1]!)) parts[parts.length - 1] = parts[parts.length - 1]!.replace(/\n*$/, "\n\n");
      const b = parts.join("");
      const es = edits(b);
      for (const x of es) for (const y of es) {
        const cur = x.apply(oldSplit(b)).join("");
        const inc = y.apply(oldSplit(b)).join("");
        if (cur === b || inc === b || cur === inc) continue;
        const before = oldMerge(b, cur, inc);
        const d = await decide("study-guide/gases.md", "sections", b, cur, inc);
        if (before !== null) {
          expect(d, `${x.name} / ${y.name}`).toEqual({ outcome: "combined", write: before });
          compared++;
        } else if (d.outcome === "both-changed") {
          expect(new Set([d.top, d.kept])).toEqual(new Set([cur, inc]));
        } else {
          // Combined now, refused before: only where the old split glued the header to the title (finer blocks now).
          expect(d.outcome, `${x.name} / ${y.name}`).toBe("combined");
          expect(x.at === 0 || y.at === 0, `${x.name} / ${y.name}`).toBe(true);
        }
      }
    }
    expect(compared).toBeGreaterThan(300);
  });

  it("[A5.1] a study guide splits at the same `##` sections as before (the header and a `#` title are their own blocks now)", () => {
    for (const t of FIXTURES) {
      const now = splitBlocks(t, "sections", "study-guide/x.md");
      expect(now.join("")).toBe(t);
      const starts = (ps: string[]) => ps.map((_, k) => ps.slice(0, k).join("").length);
      const before = new Set(starts(oldSplit(t)).filter((s) => /^##\s/.test(t.slice(s))));
      expect(new Set(starts(now).filter((s) => /^##\s/.test(t.slice(s))))).toEqual(before);
    }
  });
});

describe("A5.2 a type that chooses `blocks` combines by orz-markdown's blocks; `whole` stays whole", () => {
  const deck = (...slides: string[]) =>
    "{{nyml\nkind: document\nformat: 1\ncarrier: slides\ntitle: Gases\nuid: doc-abcdefghijkl\n}}\n\n" + slides.map((s, k) => `<!-- slide -->\n## Slide ${k + 1}\n\n${s}\n\n`).join("");
  const md = (a: string, b: string) => `# About\n\nIntro.\n\n## Who\n\n${a}\n\n## What\n\n${b}\n`;

  it("[A5.2] `blocks`: slides combine slide by slide; the same slide changed on both sides keeps both", async () => {
    expect(blockKind("slides/gases.slides.md", "blocks")).toBe("slides");
    const base = deck("a", "b", "c");
    const d = await decide("slides/gases.slides.md", "blocks", base, deck("A", "b", "c"), deck("a", "b", "C"));
    expect(d).toEqual({ outcome: "combined", write: deck("A", "b", "C") });
    expect(splitBlocks(base, "blocks", "slides/gases.slides.md")).toHaveLength(4); // header + 3 slides
    expect(await decide("slides/gases.slides.md", "blocks", base, deck("A", "b", "c"), deck("AA", "b", "c"))).toMatchObject({ outcome: "both-changed", reason: "same-block" });
  });

  it("[A5.2] `blocks`: other Markdown (md, paged) by `##` section; a text file that is not Markdown is one block", async () => {
    expect(await decide("README.md", "blocks", md("x", "y"), md("X", "y"), md("x", "Y"))).toEqual({ outcome: "combined", write: md("X", "Y") });
    expect(blockKind("handouts/a.paged.md", "blocks")).toBe("paged");
    expect(await decide("handouts/a.paged.md", "blocks", md("x", "y"), md("X", "y"), md("x", "Y"))).toEqual({ outcome: "combined", write: md("X", "Y") });
    expect(blockKind("assets/x.ketcher.svg", "blocks")).toBeNull();
    expect(await decide("data/a.csv", "blocks", "a\nb\n", "A\nb\n", "a\nB\n")).toMatchObject({ outcome: "both-changed", reason: "same-block" });
  });

  it("[A5.2] `whole` keeps its meaning: any concurrent change keeps both versions, slides and Markdown included; plan files never combine", async () => {
    expect(blockKind("slides/gases.slides.md", "whole")).toBeNull();
    expect(await decide("slides/gases.slides.md", "whole", deck("a", "b"), deck("A", "b"), deck("a", "B"))).toMatchObject({ outcome: "both-changed", reason: "same-block" });
    expect(await decide("README.md", "whole", md("x", "y"), md("X", "y"), md("x", "Y"))).toMatchObject({ outcome: "both-changed", reason: "same-block" });
    expect(await decide("concepts/gases.md", "keep-both", sg("a", "b"), sg("A", "b"), sg("a", "B"))).toMatchObject({ outcome: "both-changed", reason: "plan-file" });
  });

  it("[A5.2] the bundled course type (1.0.0-dev.2) opts slides and the README into `blocks`", async () => {
    const { kindForPath } = await import("./course-committer");
    expect(kindForPath("slides/gases.slides.md")).toBe("blocks");
    expect(kindForPath("slides/chapters/gases/intro.slides.md")).toBe("blocks");
    expect(kindForPath("README.md")).toBe("blocks");
    expect(kindForPath("study-guide/gases.md")).toBe("sections");
  });
});

describe("A5.3 whitespace-only differences never conflict", () => {
  // (Two or more spaces before a line break inside a paragraph are a hard break: not whitespace-only, so not used here.)
  it("[A5.3] trailing spaces, blank-line runs and line endings on one side, a real edit of the same block on the other → combined, the edit written", async () => {
    const base = sg("one\ntwo", "three");
    const spaced = base.replace("## S1\n\none\ntwo", "## S1\n\n\n\none\ntwo   ");
    const crlf = base.replace("## S1\n\none\ntwo\n\n", "## S1\r\n\r\none\r\ntwo\r\n\r\n");
    const edited = sg("one\nTWO", "three");
    for (const ws of [spaced, crlf]) {
      expect(await decide("study-guide/g.md", "sections", base, ws, edited), JSON.stringify(ws)).toEqual({ outcome: "combined", write: edited });
      expect(await decide("study-guide/g.md", "sections", base, edited, ws), JSON.stringify(ws)).toEqual({ outcome: "combined", write: edited });
    }
  });

  it("[A5.3] whitespace-only edits of different blocks on both sides are both written (each side's own bytes)", async () => {
    const base = sg("one", "two");
    const cur = base.replace("one\n", "one  \n");
    const inc = base.replace("two\n", "two\t\n");
    const d = await decide("study-guide/g.md", "sections", base, cur, inc);
    expect(d).toEqual({ outcome: "combined", write: base.replace("one\n", "one  \n").replace("two\n", "two\t\n") });
  });
});

describe("A5.4 a change of block boundaries is a conflict (FC-02 stability limits, CLAIMS B.3)", () => {
  it("[A5.4] an unclosed fence that swallows the sections after it, with an edit to one of them on the other side → both kept", async () => {
    const base = sg("one", "two", "three");
    const swallow = sg("one\n\n```", "two", "three");
    const d = await decide("study-guide/g.md", "sections", base, swallow, sg("one", "two", "THREE"));
    expect(d).toMatchObject({ outcome: "both-changed" });
    if (d.outcome === "both-changed") expect(new Set([d.top, d.kept])).toEqual(new Set([swallow, sg("one", "two", "THREE")]));
  });

  it("[A5.4] a broken heading joins two sections: an edit to either on the other side → both kept", async () => {
    const base = sg("one", "two", "three");
    const broken = base.replace("## S2", "S2");
    expect(await decide("study-guide/g.md", "sections", base, broken, sg("one", "TWO", "three"))).toMatchObject({ outcome: "both-changed" });
    expect(await decide("study-guide/g.md", "sections", base, broken, sg("ONE", "two", "three"))).toMatchObject({ outcome: "both-changed" });
    expect(await decide("study-guide/g.md", "sections", base, broken, sg("one", "two", "THREE"))).toEqual({ outcome: "combined", write: broken.replace("three", "THREE") });
  });

  it("[A5.4] the merged text is split again: a block id that would end up carried twice is a conflict", () => {
    const base = sg("one", "two", "three");
    const block = "## Shared{{attrs[#blk-zzzzzzzz01]}}\n\nSame.\n\n";
    const parts = splitBlocks(base, "sections", "study-guide/g.md");
    const cur = [...parts.slice(0, 2), block, ...parts.slice(2)].join("");
    const inc = [...parts, block].join("");
    expect(mergeText(base, cur, inc, "md")).toEqual({ ok: false, reason: "same-block" });
  });

  it("[A5.4] a non-final block from one side always ends with a blank line before a block from the other (no join)", () => {
    const base = "## A\n\na\n\n## B\n\nb"; // no newline at the end
    const cur = base + "\n## C\n\nc"; // B then C
    const inc = base.replace("\n\nb", "\n\nB!"); // B edited, last
    expect(mergeText(base, base + "\n\n## C\n\nc\n", "## A\n\nA!\n\n## B\n\nb", "md")).toEqual({ ok: true, text: "## A\n\nA!\n\n## B\n\nb\n\n## C\n\nc\n" });
    // B kept from the current side (its own whitespace edit, no newline at the end), C inserted after it by the other.
    expect(mergeText(base, "## A\n\nA!\n\n## B\n\nb  ", base + "\n\n## C\n\nc", "md")).toEqual({ ok: true, text: "## A\n\nA!\n\n## B\n\nb  \n\n## C\n\nc" });
    expect(mergeText(base, cur, inc, "md").ok).toBe(false); // an insertion next to an edit: refuse to guess
  });
});

describe("A5.5 never lose text (property)", () => {
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  }
  type Op = { kind: "edit" | "delete" | "insert" | "space" | "break" | "fence" | "move" | "duplicate"; at: number; token: string };
  /** Per block key, how many times each version has it (the auditor's oracle: result = current + incoming − base). */
  const counts = (t: string) => {
    const m = new Map<string, number>();
    for (const p of textParts(t, "md")) m.set(p.key, (m.get(p.key) ?? 0) + 1);
    return m;
  };

  it("[A5.5] random concurrent edits, moves, deletions, duplicates: combined keeps every change of both sides and resurrects or duplicates no block; a conflict keeps both versions", async () => {
    const rand = rng(20261114);
    let combined = 0;
    let conflicts = 0;
    for (let round = 0; round < 600; round++) {
      const repeated = round % 2 === 1;
      const n = (repeated ? 4 : 3) + Math.floor(rand() * 4);
      // Every other section carries no id (a move of an id-less block is what audit M2 found written twice). In
      // every other round some sections are repeated blocks, the same text more than once (an empty `## Notes`,
      // an "Answer:" stub: audit round 2 M1, M2), and an insertion may add another copy.
      const stubOfRound = rand() < 0.5 ? { head: "## Notes", body: "" } : { head: "## Answer", body: "Answer:" };
      const stub = () => ({ ...stubOfRound });
      const sections = Array.from({ length: n }, (_, k) =>
        repeated && rand() < 0.85 ? stub() : { head: k % 2 ? `## T${k}` : `## T${k}{{attrs[#blk-sect${String(k).padStart(4, "0")}]}}`, body: `Body ${k} text.` },
      );
      const isStub = (x: { head: string; body: string } | undefined) => x !== undefined && x.head === stubOfRound.head && x.body === stubOfRound.body;
      const render = (ss: Array<{ head: string; body: string }>) => "# Title\n\nIntro.\n\n" + ss.map((s) => `${s.head}\n\n${s.body}\n\n`).join("");
      const base = render(sections);
      const side = (tag: string) => {
        const ss = sections.map((s) => ({ ...s }));
        const ops: Op[] = [];
        const count = repeated && rand() < 0.85 ? 1 : 1 + Math.floor(rand() * 2);
        for (let k = 0; k < count && ss.length > 1; k++) {
          // Rounds with repeated blocks mostly fill them (an edit), insert copies, delete or move them.
          const r = repeated ? [0.1, 0.2, 0.3, 0.33, 0.42, 0.55, 0.6, 0.88][Math.floor(rand() * 8)]! : rand();
          const at = Math.floor(rand() * ss.length);
          const token = `${tag}${round}x${k}`;
          if (r < 0.35) { ss[at]!.body += ` ${token}`; ops.push({ kind: "edit", at, token }); }
          else if (r < 0.5) { ops.push({ kind: "delete", at, token: ss[at]!.body }); ss.splice(at, 1); }
          else if (r < 0.65) {
            if (repeated && rand() < 0.7) { ss.splice(at + 1, 0, stub()); ops.push({ kind: "insert", at, token: "stub" }); }
            else { ss.splice(at + 1, 0, { head: `## ${token}`, body: `New ${token}.` }); ops.push({ kind: "insert", at, token }); }
          }
          else if (r < 0.72) { ss[at]!.body += "   "; ops.push({ kind: "space", at, token: "" }); }
          else if (r < 0.78) { ss[at]!.head = ss[at]!.head.replace(/^## /, ""); ops.push({ kind: "break", at, token: ss[at]!.head }); }
          else if (r < 0.83) { ss[at]!.body += `\n\n\`\`\`\n${token}`; ops.push({ kind: "fence", at, token }); }
          else if (r < 0.93) { const [x] = ss.splice(at, 1); ss.splice(Math.floor(rand() * (ss.length + 1)), 0, x!); ops.push({ kind: "move", at, token: "" }); }
          else { ss.splice(at, 0, { ...ss[at]! }); ops.push({ kind: "duplicate", at, token: "" }); }
        }
        return { text: render(ss), ops };
      };
      const c = side("cur");
      const i = side("inc");
      if (c.text === base || i.text === base || c.text === i.text) continue;
      const d = await decide("study-guide/p.md", "sections", base, c.text, i.text);
      // One plain insertion on each side, at different places: disjoint, so combined, the same block inserted by
      // both included (audit round 2 M1). A copy of a repeated block inserted among copies of it may be read at
      // any place in that run: places are different only outside each other's run.
      const [oc, oi] = [c.ops, i.ops];
      if (oc.length === 1 && oi.length === 1 && oc[0]!.kind === "insert" && oi[0]!.kind === "insert") {
        const places = (o: Op) => {
          let lo = o.at + 1;
          let hi = o.at + 1;
          if (o.token === "stub") {
            while (lo > 0 && isStub(sections[lo - 1])) lo--;
            while (hi < sections.length && isStub(sections[hi])) hi++;
          }
          return [lo, hi] as const;
        };
        const [pc, pi] = [places(oc[0]!), places(oi[0]!)];
        if (pc[1] < pi[0] || pi[1] < pc[0]) expect(d.outcome, `${base}\n---\n${c.text}\n---\n${i.text}`).toBe("combined");
      }
      if (d.outcome === "both-changed") {
        conflicts++;
        expect(new Set([d.top, d.kept])).toEqual(new Set([c.text, i.text]));
        continue;
      }
      expect(d.outcome).toBe("combined");
      if (d.outcome !== "combined") continue;
      combined++;
      for (const s of [c, i]) {
        for (const op of s.ops) {
          // (A later op of the same side may have removed it again: only what that side's text still has.)
          if ((op.kind === "edit" || op.kind === "insert" || op.kind === "fence" || op.kind === "break") && s.text.includes(op.token)) expect(d.write, `${op.kind} ${op.token}`).toContain(op.token);
        }
      }
      // Edits only on both sides (each fills or changes a block in place): as many blocks as the base, so no copy
      // of a repeated block comes back (audit round 2 M2: each side fills a different blank, one came back).
      if ([...c.ops, ...i.ops].every((o) => o.kind === "edit" || o.kind === "space")) {
        expect(textParts(d.write, "md").length, `${base}\n---\n${c.text}\n---\n${i.text}\n---\n${d.write}`).toBe(textParts(base, "md").length);
      }
      // A base section neither side deleted is still there, by its id.
      const deleted = [...c.ops, ...i.ops].filter((o) => o.kind === "delete").map((o) => o.token);
      for (const s of sections) if (!deleted.some((t) => t.startsWith(s.body))) expect(d.write).toContain(s.body);
      // No block resurrected or duplicated, none lost: per key, result = current + incoming − base, or deduped
      // identical changes (the same deletion or insertion of a repeated block on both sides counts once; with
      // identical blocks it cannot be told apart from two): then a count between that and each side's own, never
      // more than the most of them nor fewer than the least (audit round 2 L1).
      const [B, C, I, R] = [base, c.text, i.text, d.write].map(counts) as [Map<string, number>, Map<string, number>, Map<string, number>, Map<string, number>];
      for (const k of new Set([...B.keys(), ...C.keys(), ...I.keys(), ...R.keys()])) {
        const [b, cc, ii, rr] = [B, C, I, R].map((m) => m.get(k) ?? 0) as [number, number, number, number];
        const sum = Math.max(cc + ii - b, 0);
        if (rr === sum) continue;
        const msg = `block ${k}: base ${b}, current ${cc}, incoming ${ii}, result ${rr}\n${base}\n---\n${c.text}\n---\n${i.text}\n---\n${d.write}`;
        expect(rr, msg).toBeGreaterThanOrEqual(Math.min(cc, ii, sum));
        expect(rr, msg).toBeLessThanOrEqual(Math.max(cc, ii, sum));
      }
    }
    expect(combined).toBeGreaterThan(50);
    expect(conflicts).toBeGreaterThan(20);
  });
});

describe("A5 audit round 1: moves (§4 rule 5, reorders count as changes to every moved block)", () => {
  const T = "# Gases\n\nIntro.\n\n";
  const A = "## A{{attrs[#blk-aaaaaaaa1]}}\n\nAlpha.\n\n";
  const B = "## B\n\nBeta.\n\n";
  const Bid = "## B{{attrs[#blk-bbbbbbbb2]}}\n\nBeta.\n\n";
  const C = "## C\n\nGamma.\n\n";

  it("[A5.5][M1] a move on one side never undoes the other side's deletion (the deleted block is not resurrected)", async () => {
    expect(mergeBlocks(["A", "B", "C"], ["A", "C"], ["B", "A", "C"])).toBeNull();
    expect(mergeBlocks(["A", "B", "C", "D"], ["A", "C", "D"], ["A", "C", "D", "B"])).toBeNull();
    for (const b of [B, Bid]) {
      const d = await decide("study-guide/u1.md", "sections", T + A + b + C, T + A + C, T + b + A + C);
      expect(d.outcome).toBe("both-changed");
    }
    const S = (n: string) => `<!-- slide -->\n\n## ${n}\n\ntext ${n}\n\n`;
    const slides = await decide("slides/u1.slides.md", "blocks", S("a") + S("b") + S("c"), S("a") + S("b"), S("c") + S("a") + S("b"));
    expect(slides.outcome).toBe("both-changed");
  });

  it("[A5.5][M2] two different moves of the same block never write it twice", async () => {
    expect(mergeBlocks(["A", "B", "C"], ["A", "C", "B"], ["B", "A", "C"])).toBeNull();
    expect(mergeBlocks(["A", "B", "C"], ["A", "C", "B"], ["C", "A", "B"])).toBeNull();
    // An edited block moved to different places on both sides.
    expect(mergeBlocks(["A", "B", "C"], ["C'", "A", "B"], ["A", "C'", "B"])).toBeNull();
    for (const [c, i] of [[T + A + C + B, T + B + A + C], [T + A + C + B, T + C + A + B]] as const) {
      const d = await decide("study-guide/u1.md", "sections", T + A + B + C, c, i);
      expect(d.outcome).toBe("both-changed");
    }
  });

  it("[A5.5] the same move made on both sides (a resent move) still lands as one block; a move beside an unrelated edit combines", async () => {
    expect(mergeBlocks(["A", "B", "C"], ["B", "A", "C"], ["B", "A", "C"])).toEqual(["B", "A", "C"]);
    expect(mergeBlocks(["A", "B", "C", "D"], ["B", "A", "C", "D"], ["A", "B", "C", "D'"])).toEqual(["B", "A", "C", "D'"]);
  });
});

describe("A5 audit round 2: repeated blocks (blank slides, identical sections, \"Answer:\" stubs)", () => {
  const H = "{{nyml\nkind: document\nformat: 1\ncarrier: slides\ntitle: G\nuid: doc-abcdefghijkl\n}}\n\n";
  const blank = "<!-- slide -->\n\n";
  const sl = (t: string) => `<!-- slide -->\n\n## ${t}\n\ntext\n\n`;
  const slides = (t: string) => textParts(t, "slides").length - 1; // the header is a block
  const sec = (t: string, body = "") => `## ${t}\n\n${body}`;

  it("[A5.5][R2-M1] the same new block inserted by both sides in different places (a blank slide, an \"Answer:\" stub) combines: two copies", async () => {
    expect(mergeBlocks(["A", "B", "C"], ["A", "S", "B", "C"], ["A", "B", "C", "S"])).toEqual(["A", "S", "B", "C", "S"]);
    const b = H + sl("1") + sl("2") + sl("3") + sl("4");
    const d = await decide("slides/u1.slides.md", "blocks", b, H + sl("1") + blank + sl("2") + sl("3") + sl("4"), H + sl("1") + sl("2") + sl("3") + blank + sl("4"));
    expect(d.outcome).toBe("combined");
    if (d.outcome === "combined") expect(d.write).toBe(H + sl("1") + blank + sl("2") + sl("3") + blank + sl("4"));
    const q = (n: string) => sec(`Q${n}`, `What is ${n}?\n\n`);
    const ans = sec("Answer", "Answer:\n\n");
    const m = await decide("study-guide/u1.md", "sections", "# T\n\n" + q("A") + q("B") + q("C"), "# T\n\n" + q("A") + ans + q("B") + q("C"), "# T\n\n" + q("A") + q("B") + q("C") + ans);
    expect(m.outcome).toBe("combined");
    if (m.outcome === "combined") expect(m.write).toBe("# T\n\n" + q("A") + ans + q("B") + q("C") + ans);
    // The M2 shape still conflicts: an edited block moved to two places (both delete it, both insert the edit).
    expect(mergeBlocks(["A", "B", "C"], ["C'", "A", "B"], ["A", "C'", "B"])).toBeNull();
  });

  it("[A5.5][R2-M2] each side fills a different one of several identical blocks: both fills, no copy comes back", async () => {
    const s = (x: string) => x.split(",");
    for (const [b, c, i, want] of [
      ["A,E,E,E,E", "A,E,E,c,E", "A,i,E,E,E", "A,i,E,c,E"],
      ["A,E,E,E", "A,E,c,E", "A,i,E,E", "A,i,c,E"],
      ["E,E,E", "E,c,E", "i,E,E", "i,c,E"],
      ["E,E", "E,c", "i,E", "i,c"],
      ["E,E", "c,E", "E,i", "c,i"],
    ] as const) {
      expect(mergeBlocks(s(b), s(c), s(i)), `${b} | ${c} | ${i}`).toEqual(s(want));
    }
    // A deck with three blank slides; each side fills a different one: four slides, not five.
    const base = H + sl("Intro") + blank + blank + blank;
    const d = await decide("slides/u2.slides.md", "blocks", base, H + sl("Intro") + blank + sl("Mine") + blank, H + sl("Intro") + sl("Yours") + blank + blank);
    expect(d.outcome).toBe("combined");
    if (d.outcome === "combined") {
      expect(slides(d.write)).toBe(4);
      expect(d.write).toBe(H + sl("Intro") + sl("Yours") + sl("Mine") + blank);
    }
    // Repeated empty `## Notes` sections, the same.
    const mb = "# T\n\n" + sec("Q1") + sec("Notes") + sec("Notes") + sec("Notes");
    const m = await decide("study-guide/u2.md", "sections", mb, "# T\n\n" + sec("Q1") + sec("Notes") + sec("Notes", "mine\n\n") + sec("Notes"), "# T\n\n" + sec("Q1") + sec("Notes", "yours\n\n") + sec("Notes") + sec("Notes"));
    expect(m.outcome).toBe("combined");
    if (m.outcome === "combined") expect(m.write).toBe("# T\n\n" + sec("Q1") + sec("Notes", "yours\n\n") + sec("Notes", "mine\n\n") + sec("Notes"));
  });

  it("[A5.5][R2-M1] property: plain insertions of repeated blocks by both sides at different places always combine, every copy kept", () => {
    let s = 20261115 >>> 0;
    const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const pick = <T,>(a: readonly T[]) => a[Math.floor(rand() * a.length)]!;
    const STUBS = ["S", "Ans"] as const;
    for (let round = 0; round < 500; round++) {
      const base: string[] = Array.from({ length: 3 + Math.floor(rand() * 8) }, () => pick(["S", "Ans", "A", "B", "C"] as const));
      // Insert a stub only where neither neighbour is that stub (else its place among identical blocks is
      // ambiguous and an identical insertion there is the same change); each side at its own places.
      const used = new Set<number>();
      const side = () => {
        const ins: Array<{ at: number; key: string }> = [];
        for (let k = 0, n = 1 + Math.floor(rand() * 2); k < n; k++) {
          const at = Math.floor(rand() * (base.length + 1));
          const key = pick(STUBS);
          if (used.has(at) || base[at - 1] === key || base[at] === key) continue;
          used.add(at);
          ins.push({ at, key });
        }
        const out = [...base];
        for (const x of [...ins].sort((p, q) => q.at - p.at)) out.splice(x.at, 0, x.key);
        return { out, ins };
      };
      const c = side();
      const i = side();
      if (!c.ins.length || !i.ins.length) continue;
      const r = mergeBlocks(base, c.out, i.out);
      const want = [...base];
      for (const x of [...c.ins, ...i.ins].sort((p, q) => q.at - p.at)) want.splice(x.at, 0, x.key);
      expect(r, `B=${base} C=${c.out} I=${i.out}`).not.toBeNull();
      for (const k of STUBS) expect(r!.filter((x) => x === k).length, `${k}: B=${base} C=${c.out} I=${i.out} R=${r}`).toBe(want.filter((x) => x === k).length);
    }
  });
});
