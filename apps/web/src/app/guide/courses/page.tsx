import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { chapterListDoc, defaultLicence, derivedDetail, FIRST_UNIT, LabelList, licences, offWebsiteDocs, requiredUnitDocs, siteDocs, UNIT, UNITS, UnitDocsTable } from "../_components/course-type";

const Units = UNITS.charAt(0).toUpperCase() + UNITS.slice(1);

export const metadata = {
  title: "Courses, chapters and Settings — Alembic Guide",
  description:
    "Creating a course, the course list on the left, the course home and its Settings, the course's own pages, and adding, renaming, moving and removing chapters.",
};

export default function CoursesPage() {
  return (
    <GuidePageShell
      slug="courses"
      title="Courses, chapters and Settings"
      lede="A course is a title, a licence, pages about the whole course, and chapters in order. The course list on the left shows all of it; the course's name opens its home and Settings."
    >
      <GuideSection heading="Where your course is kept">
        <p>
          Your course is kept in <strong>your own GitHub account</strong>. Every version
          saved from Alembic is kept there too, so nothing you save is ever lost, and the
          course stays yours even without Alembic. The people you invite work on it
          through Alembic.
        </p>
        <p>
          When you publish, Alembic puts the completed pages in the course’s{" "}
          <strong>public copy</strong>, also in your GitHub account, and builds the{" "}
          <strong>course website</strong> from it.
        </p>
      </GuideSection>

      <GuideSection heading="Only Private is private; everything else is public">
        <p>
          This one rule decides what can become public. Everything in the{" "}
          <strong>Private</strong> box of the course list is never published. Everything
          else (the course’s pages, the {UNITS}, This semester, Pictures & media) is
          public once it is completed and published. A page is private because of where it
          is, never because of what it says.
        </p>
        <p>
          So put anything students must not see (exams you are preparing, answer keys,
          notes) in Private. See{" "}
          <Link href="/guide/files">Private, files and pictures</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Creating a course">
        <p>
          On your <Link href="/workspace">Workspace</Link>, <strong>New course</strong>{" "}
          (below your courses; press it to open) asks for:
        </p>
        <ul>
          <li>
            <strong>Course title.</strong> It becomes the title of your website.
          </li>
          <li>
            <strong>Licence.</strong> How others may reuse your work. The choices are
            those of your course’s type:
            <ul data-testid="licence-choices">
              {licences.map((l) => (
                <li key={l.id}>
                  {l.label}
                  {l.id === defaultLicence?.id ? " (chosen for you)" : ""}
                </li>
              ))}
            </ul>
            With an open licence, publishing lists the course on Discover. The owner can
            change it later in Settings.
          </li>
          <li>
            <strong>Chapters, one per line</strong> (optional). Up to 30.
            {FIRST_UNIT ? <> Leave it empty and the course starts with one {UNIT} called <em>{FIRST_UNIT}</em>.</> : null}
          </li>
          <li>
            <strong>A tick box</strong> to start every document of each {UNIT} now. Not
            ticked, each {UNIT} starts with only{" "}
            <LabelList labels={requiredUnitDocs.map((d) => d.label)} />, and you start the
            others when you want them.
          </li>
        </ul>
        <p>
          Press <strong>Create course</strong>. It takes about 15 seconds; then the
          course opens on its home. Your first course asks you to connect GitHub first (see
          step 3 of the <Link href="/guide/start">Quick start</Link>).
        </p>
        <p>
          Two other ways in sit under the same box: <strong>Bring in a course from my
          computer</strong> (see <Link href="/guide/computer">Working on your computer</Link>)
          and <strong>Adapt a published course</strong> (see{" "}
          <Link href="/guide/sharing">Discover, sharing and adapting</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Your courses">
        <p>
          Your Workspace lists your courses, newest first. Each has{" "}
          <strong>Open course</strong>, <strong>Needs you</strong> and{" "}
          <strong>People</strong>. Its <strong>⋯</strong> menu has{" "}
          <strong>Rename</strong> and <strong>Archive</strong>: an archived course is
          hidden from your Workspace and taken off Discover, while its website stays
          online. <strong>Archived</strong> at the bottom of the list shows them, each with{" "}
          <strong>Restore</strong>. Opening a course takes you back to the page you were
          on last time.
        </p>
      </GuideSection>

      <GuideSection heading="The course list">
        <p>
          The <strong>Course list</strong> button at the left edge (first in the bar on a
          phone) opens the list of the whole course. Click a page to open it; click a
          section’s heading to open that section’s own page, with everything you can do
          there; click the course’s name at the top for the{" "}
          <strong>course home and its settings</strong>. The pin keeps the list open
          beside the page; <kbd>Esc</kbd> closes it.
        </p>
        <p>The sections, in order:</p>
        <ul>
          <li>
            <strong>Course</strong> (Public): the pages about the whole course.
          </li>
          <li>
            <strong>{Units}</strong> (Public): each {UNIT} with how many of its pages are
            completed; its arrow unfolds its pages.
          </li>
          <li>
            <strong>This semester</strong> (Public, only while semester pages are on): this
            term’s items, and folded groups for earlier and upcoming terms. See{" "}
            <Link href="/guide/semester">This semester</Link>.
          </li>
          <li>
            <strong>Pictures & media</strong> (Public): the pictures the pages use.
          </li>
          <li>
            <strong>Private</strong>, the highlighted box with a lock:{" "}
            <strong>Pages</strong>, <strong>Exams</strong> and <strong>Files</strong>.
          </li>
        </ul>
        <p>
          The marks beside a page (the folded <strong>Marks</strong> box explains them):
          a filled dot for <em>completed</em>, an open dot for <em>draft</em>, a dashed
          dot for <em>not started</em> (a page your course type expects; click it to
          start it), an eye crossed out for <em>public, not listed</em>
          {offWebsiteDocs.length ? <> (planning pages such as <LabelList labels={offWebsiteDocs.map((d) => d.label)} />: published, but kept out of the website’s menus)</> : null}
          , and a lock for <em>private</em>. A <strong>✎</strong> line at the end of a
          section is where you add your own.
        </p>
      </GuideSection>

      <GuideSection heading="The bar and Go to">
        <ul>
          <li>
            <strong>Go to…</strong> (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>⌘</kbd>+<kbd>K</kbd>{" "}
            on a Mac): type part of a page’s or a section’s name and press{" "}
            <kbd>Enter</kbd>. With nothing typed it lists recent pages.
          </li>
          <li>
            <strong>Needs you</strong> (the bell, with how many), <strong>Assistant</strong>{" "}
            (the sparkle) and <strong>Publish…</strong>.
          </li>
          <li>
            The <strong>⋯</strong> menu: <strong>Course home</strong>,{" "}
            <strong>People</strong>, <strong>Course sharing</strong>,{" "}
            <strong>History & snapshots</strong>; then All your courses, Discover,
            the Guide, Theme, what this device keeps for working offline, and Sign out.
          </li>
          <li>
            On a page, <strong>Beside</strong> (the two-panel button) shows a related page
            next to it, such as its plan. <strong>Focus</strong> (<kbd>Ctrl</kbd>+
            <kbd>.</kbd>, <kbd>⌘</kbd>+<kbd>.</kbd>) hides everything but the page;{" "}
            <strong>Show bars</strong> brings them back.
          </li>
          <li>
            On a narrow screen Go to, Needs you and the Assistant show only their icons.
            On a phone the <strong>⋯</strong> menu also holds Go to and Publish, and four
            tabs at the bottom take you to the <strong>Course</strong>, the{" "}
            <strong>Page</strong>, the <strong>Assistant</strong> and{" "}
            <strong>Needs you</strong>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="The course home">
        <p>
          Click the course’s name at the top of the course list (or{" "}
          <strong>Course home</strong> in the <strong>⋯</strong> menu). Under the title, a
          line says what you can do in this course: as owner, deputy or co-author. Three
          cards follow:
        </p>
        <ul>
          <li>
            <strong>Website</strong>: whether it is published and when, what changed since
            (for example <em>Since then: 3 pages go up at the next Publish</em>), and{" "}
            <strong>Publish…</strong>.
          </li>
          <li>
            <strong>Pages completed</strong>: the pages your course type expects,
            completed of all of them.
          </li>
          <li>
            <strong>Waiting for you</strong>: how many questions and decisions wait in
            Needs you, with <strong>Open Needs you</strong>.
          </li>
        </ul>
        <p>Below the cards are the course’s <strong>Settings</strong>.</p>
      </GuideSection>

      <GuideSection heading="Settings">
        <p>
          Everything about the course that isn’t a page, in five tabs. Anyone can look;
          the owner or deputy changes them (the licence and On your computer: the owner).
          Most changes reach the website <strong>at your next Publish</strong>.
        </p>
        <ul>
          <li>
            <strong>Details & licence.</strong> The course <strong>Title</strong>{" "}
            (<strong>Rename</strong>). <strong>Course details</strong>: one field for each
            detail your course type asks for (its description, number, level …);{" "}
            <strong>Save details</strong> saves the ones you changed. Discover and the
            website show them after your next Publish.{" "}
            {derivedDetail ? (
              <>
                The {derivedDetail.label.toLowerCase()} can come from the{" "}
                {derivedDetail.page.toLowerCase()}’s “{derivedDetail.heading}” section:
                press <strong>Use the {derivedDetail.page.toLowerCase()}’s “{derivedDetail.heading}”</strong>{" "}
                and from then on you edit it there, and each Publish takes it from the
                published {derivedDetail.page.toLowerCase()}. <strong>Type it here
                instead</strong> switches back; your typed text is kept.{" "}
              </>
            ) : null}
            <strong>Licence</strong> (owner): choose one and press{" "}
            <strong>Change the licence</strong>; it takes effect at your next Publish.
          </li>
          <li>
            <strong>Look.</strong> <strong>Page themes</strong>: one theme for every page
            of a kind; <strong>Apply to every page</strong> changes them all in one change
            (also pages that chose their own). <strong>Front page</strong>: the first page
            of the website. Keep <strong>Default</strong> (the simple list) or choose a
            template (Classic, Cards, Sidebar, Compact), switch its blocks on or off and
            put them in order; the <strong>Preview</strong> shows it at a computer’s or a
            phone’s width. <strong>Save front page</strong>; the website shows it after
            your next Publish.
          </li>
          <li>
            <strong>Website.</strong> <strong>Semester pages</strong>:{" "}
            <strong>Turn on semester pages</strong> adds This semester to the course list
            and its items to the website (see{" "}
            <Link href="/guide/semester">This semester</Link>). Turning them off deletes
            nothing; their pages simply aren’t published.
          </li>
          <li>
            <strong>Editing.</strong> <strong>An edit returns a completed page to
            draft</strong>. Off at first: an edit to a completed page goes public at the
            next Publish. Turned on, an edit makes the page a draft again, so a change goes
            public only after someone marks it completed.
          </li>
          <li>
            <strong>On your computer</strong> (owner): hand the whole course to your
            computer and bring it back; see{" "}
            <Link href="/guide/computer">Working on your computer</Link>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Course: pages about the whole course">
        <p>
          Click <strong>Course</strong> in the course list. It lists the pages your course
          type expects
          {siteDocs.length ? <> (<LabelList labels={siteDocs.map((d) => d.label)} />)</> : null}
          ; one not started yet has <strong>Start</strong>.
        </p>
        <p>
          <strong>✎ Add a course page</strong> (owner or deputy) adds a page of your own,
          with any title (for example <em>Lab safety</em>): type it and press{" "}
          <strong>Add</strong>. It starts as a draft and is listed after the others, and on
          the website once completed and published. Your own pages have{" "}
          <strong>Rename</strong>, the arrows to put them in order, and{" "}
          <strong>Remove…</strong> (its versions stay in History).
        </p>
      </GuideSection>

      <GuideSection heading="The documents of a chapter">
        <p>
          Which documents a {UNIT} has, what they are called and where they are kept come
          from your course’s <strong>type</strong>, not from Alembic:
        </p>
        <UnitDocsTable />
        <p>
          Each document starts from the type’s own starter: a few headings or an example
          to show its shape. Keep what helps; replace the rest. Click a {UNIT}’s title in
          the course list for its own page: how many of its pages are completed,{" "}
          <strong>Start</strong> for one not started, and{" "}
          <strong>Start every missing page</strong>.
        </p>
      </GuideSection>

      <GuideSection heading="Adding, renaming, moving and removing chapters">
        <p>
          Click <strong>{Units}</strong> in the course list. The owner or deputy changes
          the {UNITS} there; everyone else sees the list. Each change is saved for everyone
          at once, takes a few seconds, and a line says what happened.
        </p>
        <ul>
          <li>
            <strong>✎ Add {UNITS}</strong>: type or paste titles, one per line (a whole
            table of contents is fine, up to 30 at a time). Keep the box ticked to start
            every document of each new {UNIT}. Press <strong>Add</strong>. They go at the
            end, as drafts.
          </li>
          <li>
            <strong>Rename</strong>: only the title changes; the pages, their addresses
            and their History stay.
          </li>
          <li>
            <strong>Move up</strong> and <strong>Move down</strong>: one place at a time.
          </li>
          <li>
            <strong>Remove…</strong> first says how many pages go with it and which are on
            the website. <strong>Remove chapter</strong> goes ahead;{" "}
            <strong>Keep it</strong> doesn’t.
          </li>
          <li>
            <strong>Removed chapters</strong>: <strong>Bring it back</strong> puts a{" "}
            {UNIT} back at its old place, its pages as they were.
          </li>
        </ul>
        <p>
          The website follows at your next <Link href="/guide/publish">Publish</Link>:
          new titles, the new order, and a removed {UNIT}’s pages taken off.
        </p>
        {chapterListDoc ? (
          <GuideNote>
            <p>
              The <strong>{chapterListDoc.label}</strong> has a list of the {UNITS} under
              “{chapterListDoc.heading}”, which Alembic keeps in step: each change of the{" "}
              {UNITS} rewrites that list, and nothing else in the page. For a course made
              earlier, the {Units} page first offers{" "}
              <strong>Bring the {chapterListDoc.label.toLowerCase()}’s chapter list up to
              date</strong>, showing the list before and after. If the list can’t be kept
              in step, Needs you says so.
            </p>
          </GuideNote>
        ) : null}
      </GuideSection>

      <GuideSection heading="If GitHub is busy">
        <p>
          Sometimes a page says GitHub is limiting how often Alembic may read this course
          right now, or that GitHub can’t be reached. Nothing was changed and nothing is
          lost. Wait a few minutes and try again.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
