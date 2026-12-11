import Link from "next/link";
import { GuideExample, GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";

export const metadata = {
  title: "Fast path for experienced users — Alembic Guide",
  description:
    "Already know your course? Create it with all chapters and their documents in one step, paste a table of contents into Add chapters, start every document, mark pages completed and publish.",
};

export default function FastPathPage() {
  return (
    <GuidePageShell
      slug="fast-path"
      title="Fast path for experienced users"
      lede="You know your course and its chapters. Here is the shortest way from a table of contents to a published course website. Everything on this page is explained in detail elsewhere in the guide."
    >
      <GuideSection heading="1 · Create the course with every chapter at once">
        <p>
          On your <Link href="/workspace">Workspace</Link>, open{" "}
          <strong>New course</strong> (below your courses): type the title, choose the licence, paste
          your table of contents into <strong>Chapters, one per line</strong>, tick the
          box to start every document of each {UNIT}, and press{" "}
          <strong>Create course</strong>. About 15 seconds later the course opens with
          every {UNIT} and all its documents.
        </p>
        <GuideExample label="Paste one chapter title per line. No numbers needed: the course numbers them in this order.">
          {"First chapter title\nSecond chapter title\nThird chapter title"}
        </GuideExample>
        <GuideNote>
          <p>
            Up to 30 chapters go in at a time. For a longer course, put the first 30
            here and the rest under <strong>Add chapters</strong> (next step). Your first
            course asks you to connect GitHub first; see step 3 of the{" "}
            <Link href="/guide/start">Quick start</Link>.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="2 · Add chapters to a course you already have">
        <p>
          Open the course list and click the <strong>Chapters</strong> heading (or{" "}
          <strong>✎ Add chapters</strong> at its end); under <strong>✎ Add chapters</strong>, paste the
          titles one per line, keep the box to start every document ticked, and press{" "}
          <strong>Add</strong>. The new {UNITS} go at the end of the course, with their
          pages as drafts. They appear after a few seconds (up to a minute when the course
          is busy). Only the course’s owner or deputy sees this box.
        </p>
      </GuideSection>

      <GuideSection heading="3 · Start any missing documents">
        <p>
          A document not yet started is listed as <em>not started</em> in the course
          list; click it to start it. Or open the {UNIT}’s own page (its title in the
          course list) and press <strong>Start every missing page</strong> to start them
          together.
        </p>
      </GuideSection>

      <GuideSection heading="4 · Write, or paste what you have">
        <p>
          Open each document from the course list, or jump to it with{" "}
          <strong>Go to…</strong> (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>⌘</kbd>+<kbd>K</kbd>),
          and write, or paste text you already have. Text written in Markdown keeps its formatting; see{" "}
          <Link href="/guide/formats">Writing formats</Link>. Your words are saved to
          the course 30 seconds after you stop typing, every version kept, or at once with{" "}
          <kbd>Ctrl</kbd>+<kbd>S</kbd> (<kbd>⌘</kbd>+<kbd>S</kbd>).{" "}
          <kbd>Ctrl</kbd>+<kbd>\</kbd> (<kbd>⌘</kbd>+<kbd>\</kbd>) switches between
          Editor, Split and Preview.
        </p>
        <p>
          Keep <strong>Document settings</strong>, the folded line at the top of each
          document (the lines between <code>{"{{nyml"}</code> and <code>{"}}"}</code>):
          they are its settings. You may change its <code>title:</code>.
        </p>
      </GuideSection>

      <GuideSection heading="5 · Mark pages completed, then Publish">
        <p>
          Press <strong>Publish…</strong> in the bar. Press <strong>Mark chapter completed</strong>{" "}
          in each {UNIT}’s row you want public, or{" "}
          <strong>Mark … website drafts completed</strong> for the whole course. Then press{" "}
          <strong>Publish…</strong>, check what becomes public for the first time (untick
          anything to hold it back), and press <strong>Publish</strong>. Pages still in draft are left out; they join a
          later Publish once they are completed. Completed planning pages are public · not listed: published, but not on the website’s lists.
        </p>
      </GuideSection>

      <GuideSection heading="6 · Share the website">
        <p>
          When the Publish is done, the Publish page shows the course website’s
          address. Give it to your students. To update the website later, edit and
          press <strong>Publish</strong> again. On the Publish page, each completed page
          you changed since the last Publish is labelled <em>goes up</em>.
        </p>
      </GuideSection>

      <GuideSection heading="Worth knowing">
        <ul>
          <li>
            An edit to a completed page goes public at the next Publish. If you want
            every change looked at first, the owner or deputy can turn on{" "}
            <strong>Settings → Editing</strong>: an edit then returns a completed page to
            draft.
          </li>
          <li>
            Co-authors write everything and mark pages completed; only the owner or
            deputy adds {UNITS} and publishes. See{" "}
            <Link href="/guide/together">Working together</Link>.
          </li>
          <li>
            A title you mistyped or a {UNIT} in the wrong place is quick to fix: the{" "}
            <strong>Chapters</strong> page (its heading in the course list) renames, moves
            and removes {UNITS}; see{" "}
            <Link href="/guide/courses">Courses, chapters and Settings</Link>.
          </li>
          <li>
            The assistant can fill gaps or check a whole {UNIT} for you, paid from your
            AI credit; you keep only the changes you want. Have a course on your computer already? Bring it in instead; see{" "}
            <Link href="/guide/computer">Working on your computer</Link>.
          </li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
