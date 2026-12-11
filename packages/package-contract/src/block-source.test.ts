import { describe, expect, it } from "vitest";
import {
  formatBlock,
  serializeStudyGuide,
  type StudyGuideBlock,
} from "./block-source";
import { parseStudyGuide } from "./block-parse";

describe("parseStudyGuide", () => {
  it("splits H2-bounded blocks and extracts IDs", () => {
    const source = `# Thermochemistry

intro line

## Energy and Heat{{attrs[#blk-aaaaaaaa]}}

Heat flows.

## Enthalpy{{attrs[#blk-bbbbbbbb]}}

$\\Delta H$ is enthalpy.
`;
    const { preamble, blocks } = parseStudyGuide(source);
    expect(preamble).toBe("# Thermochemistry\n\nintro line");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      id: "blk-aaaaaaaa",
      title: "Energy and Heat",
      body: "Heat flows.",
    });
    expect(blocks[1]?.id).toBe("blk-bbbbbbbb");
    expect(blocks[1]?.title).toBe("Enthalpy");
  });

  it("treats a heading without a marker as id: null", () => {
    const { blocks } = parseStudyGuide("## New Section\n\nbody");
    expect(blocks[0]?.id).toBeNull();
    expect(blocks[0]?.title).toBe("New Section");
  });

  it("keeps H3 sub-headings inside the section body", () => {
    const { blocks } = parseStudyGuide(
      "## Parent{{attrs[#blk-cccccccc]}}\n\n### Child\n\ntext",
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.body).toBe("### Child\n\ntext");
  });

  it("does not split on ## inside a fenced code block", () => {
    const source = `## Real Heading{{attrs[#blk-dddddddd]}}

\`\`\`
## not a heading
\`\`\`

after
`;
    const { blocks } = parseStudyGuide(source);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.body).toContain("## not a heading");
  });

  it("ignores a malformed ID marker (treats block as unidentified)", () => {
    const { blocks } = parseStudyGuide("## Bad{{attrs[#blk-XYZ]}}\n\nbody");
    expect(blocks[0]?.id).toBeNull();
  });

  it("strips a hyphenated (malformed) marker from the title instead of leaving it as text", () => {
    // An offline producer emitted a semantic-slug id with hyphens (upload-contract
    // H4 violation). It must NOT match the strict pattern, so the block is
    // anonymous — but the marker must still be removed from the heading, not baked
    // into the title as literal text.
    const { blocks } = parseStudyGuide(
      "## 2.1 Fault Loading{{attrs[#blk-hazard-fault]}}\n\nbody",
    );
    expect(blocks[0]?.id).toBeNull();
    expect(blocks[0]?.title).toBe("2.1 Fault Loading");
    expect(blocks[0]?.title).not.toContain("attrs");
  });
});

describe("serializeStudyGuide / formatBlock", () => {
  const blocks: StudyGuideBlock[] = [
    { id: "blk-aaaaaaaa", title: "Energy", body: "Heat flows." },
    { id: "blk-bbbbbbbb", title: "Enthalpy", body: "$\\Delta H$" },
  ];

  it("formats a block with the canonical marker", () => {
    expect(formatBlock(blocks[0]!)).toBe(
      "## Energy{{attrs[#blk-aaaaaaaa]}}\n\nHeat flows.",
    );
  });

  it("omits the marker for an unidentified block", () => {
    expect(formatBlock({ id: null, title: "Draft", body: "x" })).toBe(
      "## Draft\n\nx",
    );
  });

  it("round-trips: parse → serialize → parse is stable", () => {
    const source = serializeStudyGuide("# Title", blocks);
    const reparsed = parseStudyGuide(source);
    const reserialized = serializeStudyGuide(reparsed.preamble, reparsed.blocks);
    expect(reserialized).toBe(source);
    expect(reparsed.blocks).toEqual(blocks);
  });

  it("preserves IDs across an edit to title and body", () => {
    const source = serializeStudyGuide("", blocks);
    const { blocks: parsed } = parseStudyGuide(source);
    parsed[0]!.title = "Energy and Heat (revised)";
    parsed[0]!.body = "Completely rewritten.";
    const out = parseStudyGuide(serializeStudyGuide("", parsed));
    expect(out.blocks[0]?.id).toBe("blk-aaaaaaaa");
  });
});

describe("parseStudyGuide reads sections from orz-markdown's splitBlocks (A5.6)", () => {
  it("[A5.6] a `## ` line inside a container, a list or a quote is not a section; nor is a setext or `#` heading", () => {
    const { preamble, blocks } = parseStudyGuide(
      "{{nyml\nkind: document\nformat: 1\nuid: doc-abcdefghijkl\n}}\n\n# Title\n\n## A{{attrs[#blk-aaaaaaaa]}}\n\n::: note\n## inside\n:::\n\n> ## quoted\n\nSetext\n------\n\n# Again\n\n## B\n\nb\n",
    );
    expect(preamble).toBe("{{nyml\nkind: document\nformat: 1\nuid: doc-abcdefghijkl\n}}\n\n# Title");
    expect(blocks.map((b) => b.title)).toEqual(["A", "B"]);
    expect(blocks[0]!.body).toBe("::: note\n## inside\n:::\n\n> ## quoted\n\nSetext\n------\n\n# Again");
  });

  it("[A5.6] fences are the parser's: an indented closing fence closes, a longer opening fence needs a longer closer", () => {
    expect(parseStudyGuide("## A\n\n```\ncode\n  ```\n\n## B\n").blocks.map((b) => b.title)).toEqual(["A", "B"]);
    expect(parseStudyGuide("## A\n\n````\n```\n## not a heading\n````\n\n## B\n").blocks.map((b) => b.title)).toEqual(["A", "B"]);
  });

  it("[A5.6] an id written `{{attrs[id=\"…\"]}}` is the block's and is not title text; serialize writes the canonical marker", () => {
    const { blocks } = parseStudyGuide('## Heat{{attrs[id="blk-abcdefgh1234"]}}\n\nbody\n');
    expect(blocks).toEqual([{ id: "blk-abcdefgh1234", title: "Heat", body: "body" }]);
    expect(serializeStudyGuide("", blocks)).toBe("## Heat{{attrs[#blk-abcdefgh1234]}}\n\nbody\n");
  });

  it("[A5.6][L3] a heading with two well-formed markers: the one the parser does not read stays in the title, so a re-parse drops no id", () => {
    const src = "## X{{attrs[#blk-aaaaaaaa1]}}{{attrs[#blk-bbbbbbbb2]}}\n\nt\n";
    const { blocks } = parseStudyGuide(src);
    expect(blocks).toHaveLength(1);
    const ids = [blocks[0]!.id, ...[...blocks[0]!.title.matchAll(/blk-[a-z0-9]+/g)].map((m) => m[0])];
    expect(ids.sort()).toEqual(["blk-aaaaaaaa1", "blk-bbbbbbbb2"]);
    // Serialize and read again: the same block, both ids kept.
    const again = parseStudyGuide(serializeStudyGuide("", blocks));
    expect(again.blocks).toEqual(blocks);
    // A malformed marker beside the parser's id is still stripped (its block takes the parser's id).
    expect(parseStudyGuide("## Y{{attrs[#blk-bad-id]}}{{attrs[#blk-cccccccc3]}}\n").blocks).toEqual([{ id: "blk-cccccccc3", title: "Y", body: "" }]);
  });
});
