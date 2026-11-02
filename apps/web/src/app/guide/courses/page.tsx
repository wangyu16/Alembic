import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { defaultLicence, FIRST_UNIT, LabelList, licences, requiredUnitDocs, siteDocs, UNIT, UNITS, UnitDocsTable, unitDocs } from "../_components/course-type";

export const metadata = {
  title: "Courses and chapters — Alembic Guide",
  description:
    "What a course holds, how to create one, the documents of each chapter and where their list comes from, page status, adding chapters, and everything on the course page.",
};

export default function CoursesPage() {
  return (
    <GuidePageShell
      slug="courses"
      title="Courses and chapters"
      lede="A course is a title, a licence, and chapters in order. Which documents each chapter has comes from the course's type. This page covers creating a course, adding chapters, and everything you find on the course page."
    >
      <GuideSection heading="Where your course is kept">
        <p>
          Your course is kept in <strong>your own GitHub account</strong>, privately.
          You will see it in your list of projects on GitHub, with a name ending in{" "}
          <em>-private</em>. Only you can see it on GitHub; the people you invite work on
          it through Alembic.
        </p>
        <p>
          When you publish, Alembic makes a <strong>public copy</strong> of the pages
          marked completed, also in your GitHub account, and builds the{" "}
          <strong>course website</strong> from it. The public copy and the website are
          open to everyone. See <Link href="/guide/publish">Publishing and your website</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Creating a course">
        <p>
          On your <Link href="/workspace">Workspace</Link>, the <strong>New course</strong>{" "}
          box asks for:
        </p>
        <ul>
          <li>
            <strong>Course title.</strong> It becomes the title of your website.
          </li>
          <li>
            <strong>Licence.</strong> How others may reuse your work. The choices are
            those of your course&rsquo;s type:
            <ul data-testid="licence-choices">
              {licences.map((l) => (
                <li key={l.id}>
                  {l.label}
                  {l.id === defaultLicence?.id ? " (chosen for you)" : ""}
                </li>
              ))}
            </ul>
            Choose with care: the licence can&rsquo;t yet be changed from the workspace.
          </li>
          <li>
            <strong>Chapters, one per line</strong> (optional). Up to 30.
            {FIRST_UNIT ? <> Leave it empty and the course starts with one {UNIT} called <em>{FIRST_UNIT}</em>.</> : null}
          </li>
          <li>
            <strong>A tick box</strong> to start every document of each {UNIT} now. Ticked: every {UNIT}{" "}
            starts with all {unitDocs.length} of its documents. Not ticked: each {UNIT} starts
            with only <LabelList labels={requiredUnitDocs.map((d) => d.label)} />, and you
            start the others when you want them.
          </li>
        </ul>
        <p>
          Press <strong>Create course</strong>. It takes about 15 seconds; then the
          course page opens. Your first course asks you to connect GitHub first (see
          step 3 of the <Link href="/guide/start">Quick start</Link>).
        </p>
        <p>
          To come back to a course later, open your Workspace and press{" "}
          <strong>Open course</strong> next to its title.
        </p>
      </GuideSection>

      <GuideSection heading="The documents of a chapter">
        <p>
          Which documents a {UNIT} has, what they are called and where they are kept
          come from your course&rsquo;s <strong>type</strong>, not from Alembic. Your
          course&rsquo;s type gives every {UNIT} these:
        </p>
        <UnitDocsTable />
        <p>
          Each document starts from the type&rsquo;s own starter: a few headings or an
          example to show its shape. Keep what helps; replace the rest.
        </p>
        {siteDocs.length ? (
          <p>
            Documents for the whole course rather than one {UNIT}:{" "}
            <LabelList labels={siteDocs.map((d) => d.label)} />.
          </p>
        ) : null}
        <GuideNote>
          <p>
            Every page you mark completed appears on your public website after the
            next Publish. Don&rsquo;t put anything students must not see in such a
            page: only files in the private instructor folder stay private, because of
            where they are (see <Link href="/guide/publish">Publishing and your website</Link>).
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Draft and completed pages">
        <p>
          Every new page starts as a <strong>draft</strong>. Drafts are not published.
          When a page is done, anyone who writes in the course presses{" "}
          <strong>Mark completed</strong> at the top of the page, or marks many at once
          on the Publish page; the next Publish puts it on the website.{" "}
          <strong>Back to draft</strong> turns it back: the website then keeps the page
          as it was last published, and new edits wait. The owner or deputy can also{" "}
          <strong>Take off the website</strong> a published page, and{" "}
          <strong>Bring back</strong> one taken off.
        </p>
        <p>
          A course option (owner or deputy) makes any saved edit to a completed page
          turn it back into a draft, so changes go public only after someone marks the
          page completed again.
        </p>
      </GuideSection>

      <GuideSection heading="The course page">
        <p>From top to bottom:</p>
        <ul>
          <li>
            <strong>← Your courses</strong> goes back to your Workspace.
          </li>
          <li>
            The course title, and one line saying what you can do in this course: as
            owner, deputy or co-author (see <Link href="/guide/together">Working together</Link>).
          </li>
          <li>
            <strong>Needs you</strong>, <strong>People</strong> and{" "}
            <strong>Publish</strong>: the other course pages.
          </li>
          <li>
            The {UNITS}, numbered in order, each with how many of its pages are
            completed. Beside each, its documents (a ✓ marks a completed page); click
            one to open it in the editor. Documents not yet started each have a{" "}
            <strong>Start</strong> button, and <strong>Start all</strong> when more than
            one is missing.
          </li>
          <li>
            <strong>Add chapters</strong> (owner and deputy only).
          </li>
          <li>
            <strong>Course-wide files</strong>: documents that belong to the whole
            course rather than one {UNIT}.
          </li>
          <li>
            <strong>Instructor only</strong>: the private folder. Files there are never
            published and never appear on the website, because of where they are.
            Starting your own private instructor documents in the workspace is{" "}
            <Link href="/guide/coming-later">coming later</Link>.
          </li>
        </ul>
        <p>
          When you add {UNITS} or start documents, a note at the top says they appear in a
          few seconds, and the page refreshes by itself until they do.
        </p>
      </GuideSection>

      <GuideSection heading="Adding chapters">
        <p>
          Open <strong>Add chapters</strong> on the course page. Type or paste chapter
          titles, one per line; a whole table of contents is fine, up to 30 at a time.
          Keep the tick box ticked to start every document of each new {UNIT} too.
          Press <strong>Add</strong>. The {UNITS} are added at the end of the course;
          their pages start as drafts.
        </p>
        <p>
          Add chapters in the order you teach them: chapters can&rsquo;t yet be moved,
          renamed or removed in the workspace (see{" "}
          <Link href="/guide/coming-later">Coming later</Link>). If you need that now,{" "}
          <Link href="/contact">write to us</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="If GitHub is busy">
        <p>
          Sometimes a page says{" "}
          <em>
            GitHub is limiting how often Alembic may read this course right now; nothing
            was changed.
          </em>{" "}
          Nothing is lost. Wait a few minutes and try again.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
