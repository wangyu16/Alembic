import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { LabelList, sectionDocs } from "../_components/course-type";
import { FormatExample } from "./format-example";

export const metadata = {
  title: "Writing formats — Alembic Guide",
  description:
    "How to write in Alembic documents, with examples: headings, emphasis, lists, tables, pictures, math, chemistry, boxes, tabs, line breaks, and slides.",
};

export default function FormatsPage() {
  return (
    <GuidePageShell
      slug="formats"
      title="Writing formats"
      lede="Documents are plain text with a few marks for formatting, a kind of writing called Markdown. Each example below shows what you type and what readers see. Every example can be copied as it is."
    >
      <GuideSection heading="Document settings">
        <p>
          Every document keeps a few settings, such as its title. The editor shows them
          as one folded line at the top, <strong>Document settings</strong>: open it to
          change the title. Alembic fills in the rest for you; leave it as it is. You
          never type the settings yourself.
        </p>
      </GuideSection>

      <GuideSection heading="Headings, emphasis and lists">
        <FormatExample id="headings" label="A line starting with # is the page title; ## starts a section, ### a smaller one." />
        {sectionDocs.length ? (
          <p>
            In the <LabelList labels={sectionDocs.map((d) => d.label.toLowerCase())} />,
            each <code>##</code> section is its own place when two people write at once,
            so give each topic its own <code>##</code> heading.
          </p>
        ) : null}
        <FormatExample id="emphasis" label="Bold, italic, highlighted, subscript (between ~) and superscript (between ^)." />
        <FormatExample id="lists" label="Lists: a dash for bullets, a number and a full stop for steps. Leave an empty line before a list." />
      </GuideSection>

      <GuideSection heading="Tables">
        <FormatExample id="table" label="Columns are separated by |. The line of dashes under the first row makes it the header row; a colon at the right end (---:) lines that column up on the right." />
      </GuideSection>

      <GuideSection heading="Links and pictures">
        <FormatExample id="links" label="A link, and a picture from the web. The words in square brackets are read aloud to readers who use a screen reader, and shown if the picture can’t load. =120x after the address sets the picture’s width." />
      </GuideSection>

      <GuideSection heading="Math">
        <FormatExample id="math" label="Formulas use LaTeX, the usual way of typing math: between single dollar signs inside a sentence, between double dollar signs on lines of their own." />
      </GuideSection>

      <GuideSection heading="Chemistry">
        <FormatExample id="equations" label="Formulas and equations: write \ce{…} inside dollar signs. Numbers become subscripts, a charge goes after ^, and -> and <=> become arrows." />
        <FormatExample id="structure" label="A structure, drawn from the molecule written as one line of text in SMILES, the notation chemists use (CCO is ethanol). The drawing appears when the page opens." />
      </GuideSection>

      <GuideSection heading="Boxes and coloured words">
        <FormatExample id="boxes" label="A box: info, success, warning or danger. Three colons open it and three close it." />
        <FormatExample id="colours" label="A coloured word or a small badge inside a sentence: red, yellow, green, blue, or success, info, warning, danger." />
        <FormatExample id="hint" label="Something to click open, such as a hint." />
      </GuideSection>

      <GuideSection heading="Tabs">
        <p>
          Tabs show one panel at a time; the reader clicks a tab’s name to switch.
          The outer mark has four colons, each tab three. Try the tabs in the result.
        </p>
        <FormatExample id="tabs" />
      </GuideSection>

      <GuideSection heading="Line breaks">
        <FormatExample id="line-breaks" label="Short lines that belong together, such as a list of options: end every line but the last with a backslash. Without it the lines run together into one." />
        <GuideNote>
          <p>
            Write <code>A.</code> rather than <code>(A)</code>: the letter{" "}
            <code>(C)</code> in brackets turns into the © sign unless you write{" "}
            <code>\(C)</code>.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Diagrams and charts">
        <FormatExample id="flowchart" label="A flowchart, written in Mermaid, a short way of describing a diagram: graph LR draws it from left to right, and --> joins two boxes. The drawing appears when the page opens." />
        <FormatExample id="chart" label="A chart: the type (bar, line, pie, doughnut, radar or polarArea), the labels along the bottom, then each series as its name = its values." />
      </GuideSection>

      <GuideSection heading="Slides">
        <p>
          A deck is one document. Each slide starts with a line{" "}
          <code>{"<!-- slide -->"}</code>; a <code>##</code> heading under it is the
          slide’s title. Lines between <code>{"<!--"}</code> and <code>{"-->"}</code>{" "}
          are never shown to readers; in a deck they mark where a slide or a box begins.
        </p>
        <FormatExample id="slides" label="A title slide, a plain slide, a two-column slide, and speaker notes. The pictures show the three slides as they are presented; the notes stay off the slide." />
        <ul>
          <li>
            <code>template=</code> gives a special page: <code>title</code>,{" "}
            <code>section</code>, <code>outline</code> or <code>closing</code>.
          </li>
          <li>
            Layouts: <code>2col</code>, <code>3col</code>, <code>2row</code>,{" "}
            <code>main-side</code>, <code>quad</code>, with boxes filled by{" "}
            <code>{"<!-- @left -->"}</code>, <code>{"<!-- @right -->"}</code> and so on.
          </li>
          <li>
            <code>{"<!-- @notes -->"}</code> starts the speaker notes for that slide; they
            show only in the speaker view.
          </li>
          <li>
            The look of the whole deck (theme, 16:9 or 4:3, slide numbers) is set with
            the buttons above the editor.
          </li>
          <li>
            If a slide has too much on it, its text shrinks to fit; past a point the
            slide is marked, and <strong>Issues</strong> lists it.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="The full reference">
        <p>
          The marks on this page come from orz-markdown, the free writing format that
          Alembic documents use. Its own pages list every mark, with live examples:
        </p>
        <ul>
          <li>
            <a href="https://markdown.orz.how/features.html">Everything you can write</a>:
            math, diagrams, charts, boxes, columns and more.
          </li>
          <li>
            <a href="https://markdown.orz.how/slides.html">Slides</a>: every slide
            layout, template and theme.
          </li>
          <li>
            <a href="https://markdown.orz.how/guide.html">A step-by-step guide to the marks</a>.
          </li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
