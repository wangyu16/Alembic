import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { aboutDoc, frontKinds, defaultLicence, FIRST_UNIT, LabelList, licences, offWebsiteDocs, requiredUnitDocs, siteDocs, UNIT, UNITS, UnitDocsTable, unitDocs } from "../_components/course-type";

export const metadata = {
  title: "Courses and chapters — Alembic Guide",
  description:
    "What a course holds, how to create one, the course overview and outline, Go to, the documents of each chapter, adding, renaming, moving and removing chapters, course options (course details, themes) and semester pages.",
};

export default function CoursesPage() {
  return (
    <GuidePageShell
      slug="courses"
      title="Courses and chapters"
      lede="A course is a title, a licence, and chapters in order. Which documents each chapter has comes from the course's type. This page covers creating a course, finding your way around it, and adding to it."
    >
      <GuideSection heading="Where your course is kept">
        <p>
          Your course is kept in <strong>your own GitHub account</strong>, privately.
          Every version saved from Alembic is kept there too, so nothing you save is ever
          lost, and the course stays yours even without Alembic. The people you invite
          work on it through Alembic.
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
            With an open licence, publishing lists the course on Discover. Choose with
            care: the licence can’t be changed from the overview. The assistant can
            propose a new one, which the owner approves in Needs you.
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
          course opens. Your first course asks you to connect GitHub first (see step 3 of
          the <Link href="/guide/start">Quick start</Link>).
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
          <strong>Restore</strong>.
        </p>
        <p>
          Opening a course takes you back to where you were last time.
        </p>
      </GuideSection>

      <GuideSection heading="The documents of a chapter">
        <p>
          Which documents a {UNIT} has, what they are called and where they are kept
          come from your course’s <strong>type</strong>, not from Alembic. Your
          course’s type gives every {UNIT} these:
        </p>
        <UnitDocsTable />
        <p>
          Each document starts from the type’s own starter: a few headings or an
          example to show its shape. Keep what helps; replace the rest.
        </p>
        {siteDocs.length ? (
          <p>
            Documents for the whole course rather than one {UNIT}:{" "}
            <LabelList labels={siteDocs.map((d) => d.label)} />.
            {siteDocs.some((d) => d.required) && siteDocs.some((d) => !d.required) ? (
              <>
                {" "}Every course starts with{" "}
                <LabelList labels={siteDocs.filter((d) => d.required).map((d) => d.label)} />; the
                others show under <strong>Course-wide files</strong> once the course has
                them (for example, a course brought in from your computer).
              </>
            ) : null}
          </p>
        ) : null}
        <GuideNote>
          <p>
            Every page you mark completed appears on your public website after the
            next Publish, except the planning pages your course’s type keeps off it
            {offWebsiteDocs.length ? <> (<LabelList labels={offWebsiteDocs.map((d) => d.label)} />)</> : null}.
            Don’t put anything students must not see in a page for the website: only
            files in the <strong>Private</strong> part of the course stay private, because
            of where they are (see{" "}
            <Link href="/guide/publish">Publishing and your website</Link>).
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="The course overview">
        <p>
          <strong>Course overview</strong> in the <strong>⋯</strong> menu brings you here.
          From top to bottom:
        </p>
        <ul>
          <li>
            The course title, and one line saying what you can do in this course: as
            owner, deputy or co-author (see <Link href="/guide/together">Working together</Link>).
          </li>
          <li>
            Beside the title, buttons for the whole course; hold the pointer over one (or
            move to it with <kbd>Tab</kbd>) for its name. <strong>Course options</strong>{" "}
            (the sliders; owner and deputy only), <strong>Work on it on your computer</strong>{" "}
            (the laptop; owner only, see <Link href="/guide/computer">Working on your computer</Link>;
            a dot on it while the course is on your computer) and <strong>Snapshots</strong>{" "}
            (the clock with an arrow; see{" "}
            <Link href="/guide/history">History, snapshots and restore</Link>). Each opens
            its panel right under the title; press it again, the close button or{" "}
            <kbd>Esc</kbd> to close it.
          </li>
          <li>
            Three cards: <strong>Website pages completed</strong> (how many of the pages
            meant for the website are completed; planning pages are counted on their own
            line below it),{" "}
            <strong>Website</strong> (once published, <strong>open the website</strong> and
            when it was last published; then <strong>Publish…</strong>) and{" "}
            <strong>Assistant</strong> (<strong>Ask about the whole course</strong>).
          </li>
          <li>
            The course’s files in one box with tabs: <strong>Course-wide files</strong>{" "}
            (shown first: the documents for the whole course), <strong>Private</strong>{" "}
            (the course’s private pages and files, never published; see below) and, when semester pages are on,{" "}
            <strong>This semester</strong>. Each tab says how many pages it holds, for
            example <em>Private (1)</em>; an empty one says so.
          </li>
          <li>
            <strong>Chapters</strong>, with the <strong>Edit chapters</strong> button (a
            pencil in a square; owner and deputy only) beside the heading: add, rename, move
            and remove {UNITS} (below).
          </li>
          <li>
            The {UNITS}, numbered in order, each with how many of its website pages are
            completed and its documents, each marked completed or draft
            {offWebsiteDocs.length ? <>; planning pages are marked <em>private</em></> : null}.
            A document not yet started has a <strong>Start</strong> button, and{" "}
            <strong>Start every document</strong> (with how many are missing) appears when more than one is missing.
          </li>
        </ul>
        <p>
          When you add {UNITS} or start documents, they appear after a few seconds, and
          the page refreshes by itself until they do.
        </p>
      </GuideSection>

      <GuideSection heading="The Private tab: private pages and files">
        <p>
          The <strong>Private</strong> tab holds what only the people working on the
          course see: it is never published, never on the website and never copied when
          someone adapts your course. It is kept in the course’s private part, on GitHub,
          like everything else in the course.
        </p>
        <ul>
          <li>
            <strong>New private page</strong>: choose the kind (<em>Page</em>,{" "}
            <em>Slides</em> or <em>Printable page</em>), give it a title and press the
            button. The page opens in the editor a moment later, like any other page.
          </li>
          <li>
            <strong>Files</strong>: drag files onto the box, or press{" "}
            <strong>Choose files</strong>; several at once, of any kind (PDF, Word, Excel,
            PowerPoint, data, archives, pictures …). Each is listed with its size and the
            day it was added. A file with the same name as one already there is kept as{" "}
            <em>name (2)</em>. Text pages you add this way (<em>.md</em>) open in the
            editor; every other file is only downloaded, never shown in the browser.
          </li>
          <li>
            Each file has <strong>Download</strong>, <strong>Replace</strong> (choose a new
            version; the file keeps its name), <strong>Versions</strong> (its earlier
            versions; <strong>Restore</strong> brings one back) and, for the owner and
            deputy, <strong>Delete</strong> (it asks first). A deleted file is listed under{" "}
            <strong>Deleted files</strong>, where it can be brought back.
          </li>
          <li>
            <strong>Size:</strong> each file may be up to 25 MB (the site’s administrator
            may set another limit, at most 95 MB; the box says the one in force). A larger
            file is refused with both sizes said: make it smaller (split or compress it) and
            add it again.
          </li>
          <li>
            Private files are not handed to your computer with the course, and are not kept
            on your device for working offline (private pages are, when you choose{" "}
            <em>Also keep instructor-only pages</em>).
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Finding your way: the bar, Go to and the outline">
        <ul>
          <li>
            <strong>Go to…</strong> (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>⌘</kbd>+<kbd>K</kbd>{" "}
            on a Mac) opens a box: type part of a page’s or a section’s name
            and press <kbd>Enter</kbd>. With nothing typed it lists the pages you opened
            recently.
          </li>
          <li>
            <strong>Course outline</strong> (the button at the left edge) opens the list of
            every page, grouped:{" "}
            <em>Course</em>, the {UNITS}, <em>Assets</em> (the course’s pictures and
            files) and <em>Private</em>. Pin it to keep it open beside the page.
          </li>
          <li>
            On a page, <strong>Beside</strong> (the two-panel button) shows a related page
            next to it, such as its plan, read-only; <strong>Open it</strong> switches to it.
          </li>
          <li>
            <strong>Focus</strong> (the arrows button, or <kbd>Ctrl</kbd>+<kbd>.</kbd>,{" "}
            <kbd>⌘</kbd>+<kbd>.</kbd>) hides everything but the page; the same keys, or <strong>Show bars</strong>,
            bring the bars back.
          </li>
          <li>
            The bar changes with the width of the screen. Wide: every button has its name.
            Narrower (a tablet, a small window): Go to, Needs you and the Assistant show
            only their icons; hold the pointer over one for its name. On a phone the bar
            keeps the outline button and the <strong>⋯</strong> menu, which then also
            holds <strong>Go to…</strong> and <strong>Publish…</strong>; four tabs at the
            bottom take you to the <strong>Course</strong>, the <strong>Page</strong>, the{" "}
            <strong>Assistant</strong> and <strong>Needs you</strong>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Assets: the course's pictures and files">
        <p>
          <strong>Assets</strong> in the outline lists the pictures and files the
          course’s pages use. Press <strong>Describe it</strong> to say what each
          shows, where it comes from, its credit and its licence (leave the licence empty
          for the course’s own), so it can be found by what it is about.{" "}
          <strong>Where it is used</strong> lists its pages. A picture no page uses can be
          removed.
        </p>
      </GuideSection>

      <GuideSection heading="Adding, renaming, moving and removing chapters">
        <p>
          The owner and deputy see <strong>Edit chapters</strong> on the overview: the
          pencil button beside the <strong>Chapters</strong> heading. It opens a panel
          under the heading: <strong>Add chapters</strong> first, then every {UNIT} in the
          course’s order, each with four buttons, then any removed {UNITS}. Each change is saved
          for everyone at once and takes a few seconds; while it goes in, the buttons wait
          and the list updates by itself. A line at the top of the panel then says what
          happened (for example <em>Moved “Gases” up to chapter 2</em>), or why nothing
          changed.
        </p>
        <ul>
          <li>
            <strong>Add chapters.</strong> Type or paste chapter titles, one per line; a
            whole table of contents is fine, up to 30 at a time. Keep the tick box ticked
            to start every document of each new {UNIT} too. Press <strong>Add</strong>. The{" "}
            {UNITS} are added at the end of the course; their pages start as drafts.
          </li>
          <li>
            <strong>Rename</strong> (the pencil): type the new title (up to 200
            characters, not empty) and press <strong>Save</strong>, or <kbd>Esc</kbd> to
            leave it as it was. Only the title changes: the {UNIT}’s pages, their
            addresses and their History stay as they are.
          </li>
          <li>
            <strong>Move up</strong> and <strong>Move down</strong> (the arrows) move a{" "}
            {UNIT} one place. A move puts it next to the {UNIT} you saw there, even if
            someone else changed the list a moment before; if that {UNIT} was removed
            meanwhile, nothing moves and the panel says so.
          </li>
          <li>
            <strong>Remove</strong> (the bin) first asks, naming the {UNIT}: how many of
            its pages go with it, which of them are on the website now, and what stays.
            Press <strong>Remove chapter</strong> to go ahead, or <strong>Keep it</strong>.
          </li>
        </ul>
        <p>
          <strong>On the website</strong>, nothing changes until your next{" "}
          <Link href="/guide/publish">Publish</Link>: then its front page lists the {UNITS}{" "}
          with their new titles in the new order, and each page’s Previous and Next
          links follow that order. A removed {UNIT}’s pages stay on the website until that
          Publish, which takes them off. After a rename or a move alone, Publish offers
          to update the website.
        </p>
        <p>
          <strong>Bringing a {UNIT} back.</strong> A removed {UNIT} is listed under{" "}
          <strong>Removed chapters</strong> in the same panel. <strong>Bring it back</strong>{" "}
          puts it back at its old place, right after the {UNIT} that was before it (if
          that one was removed too, at its old number; the panel says where, for example{" "}
          <em>Brought back chapter “Gases” as chapter 3</em>), with its pages as they were
          when it was removed, each completed or draft as it was. Pictures its pages
          used stay in the course’s assets all along. If someone was still writing in one
          of its pages, what they saved afterwards waits in <strong>Needs you</strong>,
          which also offers to bring the {UNIT} back.
        </p>
        <GuideNote>
          <p>
            Other pages kept in a {UNIT}’s own folders (beyond its usual documents) are
            not removed with it: they stay in the course, listed under{" "}
            <strong>Course-wide files</strong>. The confirmation says how many there are.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Course options">
        <p>
          The owner and deputy see <strong>Course options</strong> on the overview: the
          sliders button beside the course title. It opens one panel with:
        </p>
        <ul>
          <li>
            <strong>Course details.</strong> What the course says about itself: one field
            for each detail the course’s kind asks for (such as its description, who
            it’s for, its subject and level), filled in with what it has now. The
            description takes several paragraphs; each field shows how many characters it
            may have. <strong>Save details</strong> saves only the fields you changed, as
            one change in History (“Course details updated (description)”). They
            show on Discover, on the course’s page there and on its website{" "}
            <strong>after your next Publish</strong>; until then those keep the details of
            the last Publish. While the details are all empty, the overview says so, with a
            link here.
          </li>
          <li>
            <strong>Make an edit return a completed page to draft.</strong> Off at
            first: an edit to a completed page goes public at the next Publish. Turned on,
            any saved edit makes the page a draft again, so a change goes public only after
            someone marks it completed again.
          </li>
          <li>
            <strong>Themes.</strong> One theme for every page of a kind (one line for each
            kind of page your {UNITS} and course have): choose it from the list (the dot
            shows its colours) and press{" "}
            <strong>Apply to every page</strong>. After you confirm, every page of that kind
            uses it, also pages that had chosen their own, in one change you can see in
            History; new pages of that kind start with it. Applying a theme is an edit: with
            the option above on, completed pages it changes become drafts again. A theme
            chosen inside one page’s settings changes only that page.
          </li>
          <li>
            <strong>Front page.</strong> How the first page of the course’s website looks.
            Choose a <strong>template</strong> from the four small pictures (Classic, Cards,
            Sidebar, Compact), or keep <strong>Default</strong>, the simple list. With a
            template, arrange its <strong>blocks</strong>: switch each one on or off and move
            it up or down (the title stays first). For <strong>Chapters</strong>, tick which
            pages each {UNIT} lists (from <LabelList labels={frontKinds} />; at first the
            first two); the {UNIT}’s title opens the first one ticked.{" "}
            <strong>{aboutDoc?.label ?? "About"}</strong> shows the opening of that page,
            and only once it is published (until then it says so); a description from
            Course details is shown in its place when there is one. <strong>Instructor</strong>{" "}
            shows the owner’s name, title, affiliation and bio from{" "}
            <Link href="/workspace/settings">About you</Link> (with no name there, their
            GitHub name). The <strong>Preview</strong> beside the choices draws the page
            with your course as your next Publish will put it up, at a computer’s or a
            phone’s width. <strong>Save front page</strong> saves the choice as one change in
            History (“Front page: Cards template; …”); the website shows it{" "}
            <strong>after your next Publish</strong>, which is offered
            even when nothing else changed.
          </li>
          <li>
            <strong>Turn on semester pages.</strong> Adds a home page you arrange (it
            becomes the website’s front page, above the {UNITS}), a{" "}
            <strong>This semester</strong> place for pages of the current term, and a
            private <strong>Exams</strong> folder.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Semester pages">
        <p>
          With semester pages on, the overview’s files box has a <strong>This semester</strong> tab:
        </p>
        <ul>
          <li>
            <strong>Start syllabus</strong>, <strong>Start schedule</strong>,{" "}
            <strong>Start announcements</strong> and the like start a page for this term;{" "}
            <strong>Add page</strong> starts one with a name of your own.
          </li>
          <li>
            <strong>New term</strong> adds the next term, optionally starting from the
            current term’s pages (copies arrive as drafts). <strong>Make current</strong>{" "}
            switches the term the website shows, from the next Publish.
          </li>
          <li>
            <strong>Exams (private, never published)</strong>: <strong>Add exam
            page</strong> starts a private page for an exam.
          </li>
        </ul>
        <p>
          Turning semester pages off deletes nothing; those pages are simply not published.
        </p>
      </GuideSection>

      <GuideSection heading="If GitHub is busy">
        <p>
          Sometimes a page says GitHub is limiting how often Alembic may read this course
          right now, or that GitHub can’t be reached. Nothing was changed and
          nothing is lost. Wait a few minutes and try again.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
