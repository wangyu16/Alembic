/**
 * Closed loop round 5 — the fork's code detection runs in linear time
 * (P5.B.1.ad).
 *
 *  - MEDIUM: the container-fence pattern (`CONTAINER_FENCE`) had nested and
 *    adjacent ambiguous quantifiers — `(?:[ \t]{0,3}>[ \t]?)*` followed by
 *    `[ \t]*`, then another `[ \t]*` — so one crafted line backtracked
 *    exponentially (quote markers) or quadratically (a long run of spaces or
 *    of " \t"): quote depth 24 took ~2 s, depth 26 ~10 s (probes
 *    /tmp/p5r5/fork/cf2.mts, p20-quote.mts). The fence is now read by a
 *    left-to-right scan; a differential test pins it to the old pattern on
 *    every short line.
 *  - Review finds (same claim): the HTML open-tag patterns
 *    `<script\b([^>]*)>` / `<(code|pre)\b[^>]*>` rescanned to the end of the
 *    file for every unclosed tag (120 KB of `<code ` took 6 s).
 */
import { describe, expect, it } from "vitest";
import { formatBlockMarker } from "@alembic/package-contract";
import { forkPackage } from "./adaptation";
import { codeSpans, definedBlockIds, markdownCodeSpans, openTags } from "./fork-remint";
import type { PackageFile } from "./store";

const M = formatBlockMarker;
const I = "blk-intro0000001";

function fork(files: Array<[string, string]>) {
  return forkPackage({
    source: {
      packageId: "pkg-src-aaaaaaaa",
      manifest: { schemaVersion: 2, packageId: "pkg-src-aaaaaaaa", title: "Src", license: "CC-BY-4.0" } as never,
      publicFiles: files.map(([path, content]) => ({ repo: "public", path, content }) as PackageFile),
    },
    target: { ownerId: "b", license: "CC-BY-4.0" },
    attribution: "x",
  });
}

const time = (f: () => unknown) => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};

/** The crafted lines of the probes, at sizes the old pattern could not finish. */
const CRAFTED: Array<[string, string]> = [
  ["quote depth 26", "> ".repeat(26) + "x```"],
  ["quote depth 26, fence after text", "> ".repeat(26) + "see ```x"],
  ["16k spaces", " ".repeat(16_000) + "x```"],
  ['8k " \\t"', " \t".repeat(8000) + "x```"],
  ["16k spaces after a list marker", "- " + " ".repeat(16_000) + "x```"],
  ["deep quote then spaces", "> ".repeat(2000) + " ".repeat(8000) + "x~~~"],
];

describe("fork code detection is linear (round 5, P5.B.1.ad)", () => {
  it("[P5.B.1.ad] crafted quote / space / tab lines are read in under 50 ms each, by markdownCodeSpans and by a whole fork", () => {
    fork([["study-guide/warm.md", "## W\n"]]); // the Markdown parser's one-time set-up (A5: sections are orz-markdown's) is not the claim
    for (const [name, line] of CRAFTED) {
      const md = `para\n\n${line}\n`;
      expect(time(() => markdownCodeSpans(md)), `${name}: markdownCodeSpans`).toBeLessThan(50);
      const content = `# Ch\n\n## A${M(I)}\n\n${line}\n`;
      let r: ReturnType<typeof fork> | undefined;
      expect(time(() => (r = fork([["study-guide/ch1.md", content]]))), `${name}: fork`).toBeLessThan(50);
      expect(r!.files.find((f) => f.path === "study-guide/ch1.md")!.content).not.toContain(M(I));
    }
  });

  it("[P5.B.1.ad] HTML with thousands of unclosed <code / <pre / <script tags is read in linear time", () => {
    for (const unit of ["<code ", "<pre ", "<script ", "<SCRIPT id='orz-src' "]) {
      const html = unit.repeat(Math.ceil(200_000 / unit.length));
      expect(time(() => codeSpans(html, "x.html")), unit).toBeLessThan(50);
    }
  });
});

/** Deterministic PRNG so a failure reproduces. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("fork code detection is unchanged (round 5, P5.B.1.ad)", () => {
  it("[P5.B.1.ad] the open-tag scan agrees with the round-4 patterns", () => {
    const rand = rng(7);
    const parts = ["<code", "<pre", "<script", "<CODE", "<codex", " id='orz-src'", ">", " ", "a", "<", "\n", "</code>"];
    for (let i = 0; i < 20_000; i++) {
      let s = "";
      const n = Math.floor(rand() * 10);
      for (let k = 0; k < n; k++) s += parts[Math.floor(rand() * parts.length)];
      for (const [name, old] of [
        ["script", /<script\b([^>]*)>/gi],
        ["code|pre", /<(code|pre)\b[^>]*>/gi],
      ] as const) {
        const want = [...s.matchAll(old)].map((m) => ({ index: m.index!, end: m.index! + m[0].length, name: m[1]! }));
        const tags = name === "script" ? (["script"] as const) : (["code", "pre"] as const);
        const got = openTags(s, tags, 0).map((t) =>
          name === "script" ? { index: t.index, end: t.end, name: s.slice(t.index + 7, t.end - 1) } : { index: t.index, end: t.end, name: s.slice(t.index + 1, t.index + 1 + t.tag.length) },
        );
        expect(got, JSON.stringify(s)).toEqual(want);
      }
    }
  });

  it("[A5.6] a heading after a fence orz-markdown closes (indented closer) is a section: its id is re-minted", () => {
    const src = [`## Intro${M(I)}`, "", "```", "code", "  ```", "", `## Next${M("blk-next00000001")}`, "", "text"].join("\n");
    const out = fork([["study-guide/ch1.md", src]]).files.find((f) => f.path === "study-guide/ch1.md")!.content;
    expect(out).not.toContain(M("blk-next00000001"));
    expect(out).toContain("## Next{{attrs[#blk-");
  });

  it("[A5.6][L2] code is orz-markdown's: after a fence the parser closes with an indented closer, links to re-minted ids are rewritten", () => {
    const A = "blk-aaaaaaaa1";
    const src = [`## A${M(A)}`, "", "```", "code", "  ```", "", `## B${M("blk-bbbbbbbb2")}`, "", "See [A](#" + A + ") and `#" + A + "`.", ""].join("\n");
    const out = fork([["study-guide/ch1.md", src]]).files.find((f) => f.path === "study-guide/ch1.md")!.content;
    const fresh = /^## A\{\{attrs\[#(blk-[a-z0-9]+)\]\}\}/.exec(out)![1]!;
    expect(fresh).not.toBe(A);
    expect(out).toContain(`See [A](#${fresh})`);
    expect(out).toContain("`#" + A + "`"); // inline code is still code
  });

  it("[A5.6][L2] code is orz-markdown's: a marker inside a longer fence that holds a shorter one is not touched", () => {
    const src = [`## A${M(I)}`, "", "````md", "```", `### Ex${M(I)}`, `see #${I}`, "````", "", `Link [A](#${I}).`, ""].join("\n");
    const out = fork([["study-guide/ch1.md", src]]).files.find((f) => f.path === "study-guide/ch1.md")!.content;
    expect(out.split("\n")[0]).not.toBe(`## A${M(I)}`);
    expect(out).toContain(`### Ex${M(I)}\nsee #${I}\n`);
    expect(out).not.toContain(`Link [A](#${I})`);
    // The code regions are the parser's: the fence, a fence in a container, indented code.
    const md = ["para `x`", "", "::: info", "```", "in", "```", ":::", "", "    indented", "", "````", "```", "````", ""].join("\n");
    const spans = markdownCodeSpans(md).map((s) => md.slice(s.start, s.end)).sort();
    expect(spans).toEqual(["````\n```\n````", "```\nin\n```", "`x`", "    indented"].sort());
  });

  it("[P5.B.1.ad] fences inside quotes and lists are still code; a parser heading never is", () => {
    const cases: Array<{ name: string; src: string[]; kept: string[] }> = [
      { name: "quote fence", src: [`## Intro${M(I)}`, "", "> ```", `> ## Ex${M(I)}`, "> ```"], kept: [`> ## Ex${M(I)}`] },
      { name: "nested quote fence", src: [`## Intro${M(I)}`, "", "> > ~~~", `> > ### Ex${M(I)}`, "> > ~~~"], kept: [`> > ### Ex${M(I)}`] },
      { name: "list fence", src: [`## Intro${M(I)}`, "", "1. Write:", "", "   ```", `   ### Ex${M(I)}`, "   ```"], kept: [`   ### Ex${M(I)}`] },
      { name: "quoted list fence", src: [`## Intro${M(I)}`, "", "> - ```", `>   ### Ex${M(I)}`, ">   ```"], kept: [`>   ### Ex${M(I)}`] },
    ];
    for (const c of cases) {
      const r = fork([["study-guide/ch1.md", c.src.join("\n")]]);
      const out = r.files.find((f) => f.path === "study-guide/ch1.md")!.content;
      expect(out.split("\n")[0], c.name).not.toBe(`## Intro${M(I)}`);
      for (const k of c.kept) expect(out.split("\n"), c.name).toContain(k);
    }
  });
});

describe("A5 audit round 2: inline code is read where the parser reads inline text", () => {
  const A = "blk-aaaaaaaa1";
  /** The copy's text after the heading line, and the id the heading was re-minted to. */
  const forked = (body: string) => {
    const out = fork([["study-guide/ch1.md", `## A${M(A)}\n\n${body}\n`]]).files.find((f) => f.path === "study-guide/ch1.md")!.content;
    const fresh = /^## A\{\{attrs\[#(blk-[a-z0-9]+)\]\}\}/.exec(out)![1]!;
    return { rest: out.slice(out.indexOf("\n")), fresh };
  };

  it("[A5.6][R2-L2] a backtick in a math block, a `:::` line, an HTML comment or another table cell opens no code span: the link after it is rewritten", () => {
    for (const [name, body] of [
      ["math block with a backtick", `$$\nx\`\n$$\nSee [A](#${A}) and \`y\`.`],
      ["container line with a backtick", `::: info\nnote \`x\n:::\nSee [A](#${A}) y\`.`],
      ["HTML comment with a backtick", `<!-- a\`b -->\nSee [A](#${A}) \`c\`.`],
      ["table cells", `| a | b | c |\n|---|---|---|\n| \`x | [A](#${A}) | y\` |`],
    ] as const) {
      const { rest, fresh } = forked(body);
      expect(fresh, name).not.toBe(A);
      expect(rest, name).toContain(`[A](#${fresh})`);
      expect(rest, name).not.toContain(A);
    }
  });

  it("[A5.6][R2-L2] inline code inside a paragraph, a heading, a list item, a quote and one table cell is still code", () => {
    const md = ["para `p`", "", "### H `h`", "", "- item `l`", "", "> quote `q`", "", "| a | `c` |", "|---|---|", "| `d` | e |", ""].join("\n");
    const spans = markdownCodeSpans(md).map((s) => md.slice(s.start, s.end)).sort();
    expect(spans).toEqual(["`p`", "`h`", "`l`", "`q`", "`c`", "`d`"].sort());
    const { rest } = forked(`| \`#${A}\` | x |\n|---|---|\n| y | z |`);
    expect(rest).toContain(`\`#${A}\``);
  });

  it("[A5.6][R2-L3] a file defining ten thousand ids is read in linear time", () => {
    const ids = Array.from({ length: 10_000 }, (_, k) => `blk-${k.toString(36).padStart(9, "0")}`);
    const text = ids.map((id) => `## S${M(id)}\n`).join("");
    const t0 = performance.now();
    const got = definedBlockIds("study-guide/big.md", text, []);
    expect(performance.now() - t0).toBeLessThan(100); // an array scan per id: about 10 s
    expect(got).toEqual(ids);
  });
});
