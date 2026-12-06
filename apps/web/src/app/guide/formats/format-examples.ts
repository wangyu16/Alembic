/**
 * The examples on the Writing formats page: what a teacher types, and what
 * readers see. Most results are drawn live from the source by @alembic/renderer
 * (the same orz-markdown the editor preview uses), in a frame of their own.
 * Structures, diagrams and charts are drawn in the reader's browser after the
 * page opens, and slides by the slide engine, so those results are pictures
 * of the real thing, one for the dark look and one for the light look.
 */

/** A picture of a result, in the dark and the light look. Sizes are the files' own pixels. */
export interface ThemedPicture {
  alt: string;
  dark: { src: string; width: number; height: number };
  light: { src: string; width: number; height: number };
}

export interface FormatExample {
  /** Names the example in the page and in its result's address. */
  id: string;
  /** Exactly what you would type. */
  source: string;
  /** Shown instead of a live result, for things drawn after the page opens. */
  picture?: ThemedPicture;
  /** Slides: one picture per slide, as the slide engine shows them. */
  slides?: { src: string; alt: string; width: number; height: number }[];
}

const examples = [
  { id: "headings", source: "# Gases\n\n## Pressure\n\n### Units of pressure" },
  { id: "emphasis", source: "**bold**   *italic*   ==highlighted==   H~2~O   x^2^" },
  {
    id: "lists",
    source: "- Boyle's law\n- Charles's law\n\n1. Write the balanced equation.\n2. Convert grams to moles.",
  },
  { id: "table", source: "| Gas | Molar mass (g/mol) |\n| --- | ---: |\n| N~2~ | 28.02 |\n| O~2~ | 32.00 |" },
  {
    id: "links",
    source:
      "[NIST Chemistry WebBook](https://webbook.nist.gov)\n\n![A mercury barometer](https://upload.wikimedia.org/wikipedia/commons/8/83/MercuryBarometer.svg =120x)",
  },
  {
    id: "math",
    source:
      "The ideal gas law is $PV = nRT$.\n\n$$\nK_c = \\frac{[\\mathrm{NH_3}]^2}{[\\mathrm{N_2}][\\mathrm{H_2}]^3}\n$$",
  },
  { id: "equations", source: "$\\ce{2H2 + O2 -> 2H2O}$\n\n$\\ce{Fe^{2+} + 2e- -> Fe}$\n\n$\\ce{N2 + 3H2 <=> 2NH3}$" },
  {
    id: "structure",
    source: "{{smiles CCO}}",
    picture: {
      alt: "The structure of ethanol drawn as a skeletal formula: two carbons in a zigzag line, with OH at one end.",
      dark: { src: "/guide/formats/smiles-dark.png", width: 720, height: 516 },
      light: { src: "/guide/formats/smiles-light.png", width: 720, height: 512 },
    },
  },
  {
    id: "boxes",
    source: "::: info\n**Key idea:** pressure is force per unit area.\n:::\n\n::: warning\nWatch the units: use kelvin, not °C.\n:::",
  },
  { id: "colours", source: "This step is {{span[red] easy to forget}}. {{span[info] Key term}}" },
  { id: "hint", source: "::: spoil Show a hint\nStart from the number of moles.\n:::" },
  {
    id: "tabs",
    source: ":::: tabs\n::: tab First\nWhat the first tab shows.\n:::\n::: tab Second\nWhat the second tab shows.\n:::\n::::",
  },
  { id: "line-breaks", source: "A. First option\\\nB. Second option\\\nC. Third option" },
  {
    id: "flowchart",
    source: "{{mermaid\ngraph LR\nA[Mass] --> B[Moles] --> C[Particles]\n}}",
    picture: {
      alt: "A flowchart of three boxes joined by arrows from left to right: Mass, Moles, Particles.",
      dark: { src: "/guide/formats/flowchart-dark.png", width: 720, height: 340 },
      light: { src: "/guide/formats/flowchart-light.png", width: 720, height: 184 },
    },
  },
  {
    id: "chart",
    source: "{{chart\ntype: line\nlabels: 0, 10, 20, 30\nseries: Volume (L) = 22.4, 23.2, 24.0, 24.8\n}}",
    picture: {
      alt: "A line chart titled Volume (L): the line rises evenly from 22.4 at 0 to 24.8 at 30.",
      dark: { src: "/guide/formats/chart-dark.png", width: 720, height: 432 },
      light: { src: "/guide/formats/chart-light.png", width: 720, height: 412 },
    },
  },
  {
    id: "slides",
    source:
      "<!-- slide template=title -->\n# Gases\n## Pressure, volume and temperature\n\n<!-- slide -->\n## Today\n- Pressure and its units\n- Boyle's law\n\n<!-- slide 2col -->\n## Boyle's law\n<!-- @left -->\n$PV = \\text{constant}$\n<!-- @right -->\n- Halve the volume\n- Double the pressure\n<!-- @notes -->\nAsk who has used a bicycle pump.",
    slides: [
      { src: "/guide/formats/slide-1.png", alt: "Slide 1, the title slide: Gases, with the line Pressure, volume and temperature under it.", width: 921, height: 518 },
      { src: "/guide/formats/slide-2.png", alt: "Slide 2: the title Today over two bullet points, Pressure and its units, and Boyle’s law.", width: 921, height: 518 },
      { src: "/guide/formats/slide-3.png", alt: "Slide 3: the title Boyle’s law; PV = constant on the left, and two bullet points on the right.", width: 921, height: 518 },
    ],
  },
] as const satisfies readonly FormatExample[];

export type FormatExampleId = (typeof examples)[number]["id"];

export const FORMAT_EXAMPLES: readonly FormatExample[] = examples;

export function formatExample(id: string): FormatExample | undefined {
  return FORMAT_EXAMPLES.find((e) => e.id === id);
}

/** The examples whose result is drawn live (no picture). */
export const LIVE_EXAMPLES: readonly FormatExample[] = FORMAT_EXAMPLES.filter((e) => !e.picture && !e.slides);
