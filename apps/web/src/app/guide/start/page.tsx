import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { defaultLicence, firstPageDoc, LabelList, listText, planningDocs, requiredUnitDocs, slidesDoc, UNIT, UNITS, unitDocs } from "../_components/course-type";

const unstarted = unitDocs.length - requiredUnitDocs.length;

export const metadata = {
  title: "Quick start: your first hour — Alembic Guide",
  description:
    "Your first hour with Alembic, step by step: sign in, create a course, write your first pages for one class session, mark them completed, and publish your course website.",
};

export default function StartPage() {
  return (
    <GuidePageShell
      slug="start"
      title="Quick start: your first hour"
      lede="In one hour you can have a course with a chapter, your first pages for one class session, and a public course website to share with students. Each step below says what to do and what you will see."
    >
      <GuideSection heading="Before you begin">
        <p>
          You need a <strong>GitHub</strong> account. It is free; you can make one at{" "}
          <a href="https://github.com/signup">github.com</a>. Alembic keeps your course
          there, privately, in your own account. Only what you choose to publish
          becomes public.
        </p>
        <p>
          Already know your course and want to set it all up at once? Take the{" "}
          <Link href="/guide/fast-path">fast path</Link> instead.
        </p>
      </GuideSection>

      <GuideSection heading="1 · Look around first (optional, 5 minutes)">
        <p>
          Open <Link href="/try">Try it</Link>. No account is needed. Name any topic and
          a sample {UNIT} is written while you watch:{" "}
          {listText(unitDocs.map((d) => d.label.toLowerCase()))}. You can open each one
          in the same editor you will use for your course. Nothing is kept. More on{" "}
          <Link href="/guide/try">Try it without an account</Link>.
        </p>
        <GuideShot
          src="/guide/try.webp"
          width={1100}
          height={458}
          alt="The Try it page: a yellow note says this is a demo and nothing is saved; below, the documents of a sample chapter are listed in order, and a Try it button."
        />
      </GuideSection>

      <GuideSection heading="2 · Sign in">
        <p>
          Press <strong>Sign in</strong> at the top right, then{" "}
          <strong>Continue with GitHub</strong>. The first time, GitHub asks whether
          Alembic may know who you are; agree. You arrive at your{" "}
          <strong>Workspace</strong>.
        </p>
      </GuideSection>

      <GuideSection heading="3 · Create your course">
        <p>
          In the <strong>New course</strong> box on your Workspace:
        </p>
        <ol>
          <li>Type the course title, as your students know it.</li>
          <li>
            Choose a licence.{defaultLicence ? <> <strong>{defaultLicence.label}</strong> is chosen for you.</> : null}{" "}
            (The choices are listed in{" "}
            <Link href="/guide/courses">Courses and chapters</Link>.)
          </li>
          <li>
            Under <strong>Chapters, one per line</strong>, type one or two chapter
            titles, each on its own line.
          </li>
          <li>
            Tick the box to start every document of each {UNIT} now.
          </li>
          <li>
            Press <strong>Create course</strong>. The button says{" "}
            <em>Creating… (about 15 seconds)</em>, then your new course page opens.
          </li>
        </ol>
        <GuideShot
          src="/guide/new-course.webp"
          width={1100}
          height={522}
          alt="The New course box: a Course title field, a licence menu, a box for chapter titles one per line, a tick box to start every chapter's documents now, and the Create course button."
        />
        <GuideNote>
          <p>
            <strong>Your very first course only:</strong> instead of the course page you
            see <em>Connect GitHub first, then create the course again.</em> Press{" "}
            <strong>Connect GitHub</strong>. GitHub shows a page for installing the
            Alembic app: choose your own account and press <strong>Install</strong>. If
            GitHub asks which of your projects Alembic may use, choose{" "}
            <strong>All repositories</strong>, so Alembic can reach each new course it
            makes for you. You come back to your Workspace, which says GitHub is
            connected. Type the title and chapters
            again and press <strong>Create course</strong>.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="4 · Find your way around the course page">
        <p>
          The course page lists your {UNITS} in order, each with how many of its pages
          are completed: every new page is a <strong>draft</strong>, and drafts are not
          on your website. Beside each {UNIT} are its documents:{" "}
          <LabelList labels={unitDocs.map((d) => d.label)} />. Which documents a {UNIT}{" "}
          has comes from your course&rsquo;s type. Click one to open it.
        </p>
        <p>
          Below the title, one line says what you can do in this course (as its owner,
          everything). The links <strong>Needs you</strong>, <strong>People</strong>{" "}
          and <strong>Publish</strong> lead to the other course pages.
        </p>
        <GuideShot
          src="/guide/course.webp"
          width={1100}
          height={1232}
          alt="A course page: the course title, a line saying what you can do, links to the other course pages, then numbered chapters each with links to its documents, and Start buttons for documents not started yet. Below: an open Add chapters box, then Course-wide files and Instructor only."
          caption="A course page. A chapter with documents not yet started shows a Start button for each, and “Start all”."
        />
        {unstarted > 0 ? (
          <p>
            If you did not tick the box in step 3, each {UNIT} has only{" "}
            <LabelList labels={requiredUnitDocs.map((d) => d.label)} />. Press{" "}
            <strong>Start all {unstarted}</strong> to add the others. Changes like this
            appear after a few seconds (up to a minute when the course is busy); the page
            refreshes by itself.
          </p>
        ) : null}
      </GuideSection>

      {planningDocs.length ? (
        <GuideSection heading="5 · Sketch the plan (10 minutes)">
          <p>
            Your course&rsquo;s type has documents that plan the others:{" "}
            <LabelList labels={planningDocs.map((d) => d.label)} />. Open them first.
            Each already has headings to fill in; a few lines under each is plenty for
            now. You can come back to them at any time.
          </p>
        </GuideSection>
      ) : null}

      <GuideSection heading={`6 · Write the ${(firstPageDoc?.label ?? "first page").toLowerCase()} (20 minutes)`}>
        <p>
          Press <strong>← Course</strong> and open the{" "}
          <strong>{firstPageDoc?.label ?? "first page"}</strong>. The editor shows your
          text on the left and how students will see it on the right. Replace the
          starter text with your own for one class session.
        </p>
        <GuideShot
          src="/guide/doc-study.webp"
          width={1100}
          height={513}
          alt="A document open in the editor: Editor, Split and Preview buttons, Theme and Width, a Save button, the text on the left and the finished page on the right. At the top right: 'Saved to the course' and Download."
        />
        <p>
          Watch the line at the top right. While you type it says{" "}
          <em>Kept on this device — not in the course yet</em>. About 30 seconds after
          you stop typing it says <em>Saving to the course…</em>, then{" "}
          <em>Saved to the course at 10:42</em> (your time). Press{" "}
          <strong>Save</strong> (or <kbd>Ctrl</kbd>+<kbd>S</kbd>, <kbd>⌘</kbd>+
          <kbd>S</kbd> on a Mac) to save at once.
        </p>
        <p>
          Formulas go between dollar signs, <code>$E = mc^2$</code>, and chemistry
          like this: <code>{"$\\ce{2H2 + O2 -> 2H2O}$"}</code>. See{" "}
          <Link href="/guide/formats">Writing formats</Link> for tables, boxes, tabs
          and more.
        </p>
      </GuideSection>

      {slidesDoc ? (
        <GuideSection heading="7 · Make a few slides and present them (10 minutes)">
          <p>
            Go back to the course and open <strong>{slidesDoc.label}</strong>. Each slide begins
            with a line <code>{"<!-- slide -->"}</code>. Change the title slide, then
            add two or three slides of your own: a line <code>{"<!-- slide -->"}</code>,
            a heading starting with <code>##</code>, and a few points starting with{" "}
            <code>-</code>.
          </p>
          <GuideShot
            src="/guide/doc-slides.webp"
            width={1100}
            height={513}
            alt="A slide deck open in the editor: the text with slide lines on the left, the slides on the right with a small card showing 'Slide 1 of 29, fits'. At the top right: 'Saved to the course', Present and Download."
          />
          <p>
            Press <strong>Present</strong> at the top right. Your slides open in a new
            tab as a slideshow. The arrow keys move between slides, <kbd>F</kbd> fills
            the screen, and <kbd>Esc</kbd> leaves full screen. Close the tab when you
            are done. More in <Link href="/guide/download">Download and present</Link>.
          </p>
        </GuideSection>
      ) : null}

      <GuideSection heading="8 · Invite a co-author (optional)">
        <p>
          As the course&rsquo;s owner, on the course page press <strong>People</strong>. Under{" "}
          <strong>Invite a co-author</strong>, type your colleague&rsquo;s GitHub user
          name and press <strong>Invite as co-author</strong>. A link appears; press{" "}
          <strong>Copy</strong> and send it to them. It is shown only once and works for
          14 days. See <Link href="/guide/together">Working together</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="9 · Mark your pages completed">
        <p>
          A page goes on the website only once it is marked <strong>completed</strong>.
          Open a page and press <strong>Mark completed</strong> at its top, or mark
          many at once: on the course page press <strong>Publish</strong>, where the
          table lists every {UNIT} with its pages and what the next Publish will do with
          each. Press <strong>Mark chapter completed</strong> in your {UNIT}&rsquo;s
          row. A page you leave as a draft stays off the website.
        </p>
        <GuideShot
          src="/guide/publish.webp"
          width={1100}
          height={899}
          alt="The Publish page: a short explanation of what Publish does, the course website address, the most recent Publish, and a table of chapters with their pages and what Publish will do with each, and the Publish button."
        />
      </GuideSection>

      <GuideNote>
        <p>
          <strong>Before you mark a page completed:</strong> a page you started but
          never changed is published as it is, starter text and all. Fill in or remove
          what you don&rsquo;t want students to see.
        </p>
      </GuideNote>

      <GuideSection heading="10 · Publish">
        <p>
          Press <strong>Publish</strong>. The page says{" "}
          <em>Publishing… this page updates by itself.</em> When it is done you see{" "}
          <em>Published</em>, the time, and how many {UNITS} have pages on the
          website. Above it,{" "}
          <em>Website: being built…</em> turns into your website&rsquo;s address after a
          short wait.
        </p>
      </GuideSection>

      <GuideSection heading="11 · Open your course website">
        <p>
          Click the address. The front page shows your course title and your published
          {UNITS} in order, each with links to its pages. This is the address to give
          your students.
        </p>
        <GuideShot
          src="/guide/site.webp"
          width={1100}
          height={672}
          alt="A published course website: the course title, a short description, and a numbered list of chapters, each followed by links to its pages."
        />
        <GuideNote>
          <p>
            The very first time, GitHub can take a few minutes before the address
            shows your site. If it shows an error page, wait and try again.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Where next">
        <ul>
          <li>
            <Link href="/guide/writing">Writing and saving</Link>: exactly when your
            words reach the course, and what happens when you are offline.
          </li>
          <li>
            <Link href="/guide/formats">Writing formats</Link>: math, chemistry, tables,
            boxes, tabs and slides, with examples.
          </li>
          <li>
            <Link href="/guide/publish">Publishing and your website</Link>: what
            Publish does, and how to update the site.
          </li>
          <li>
            Stuck? <Link href="/contact">Write to us</Link>.
          </li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
