import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { defaultLicence, firstPageDoc, LabelList, listText, offWebsiteDocs, planningDocs, requiredUnitDocs, slidesDoc, UNIT, UNITS, unitDocs } from "../_components/course-type";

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
          there, privately, in your own account, and every version you save is kept.
          Only what you choose to publish becomes public.
        </p>
        {offWebsiteDocs.length ? (
          <p>
            Some pages of a course are for planning:{" "}
            <LabelList labels={offWebsiteDocs.map((d) => d.label)} />. They are
            public · not listed: once you mark them completed, Publish puts them in the
            course’s public copy (so other teachers can adapt the course), but the website
            doesn’t list them. Only Private is private; everything else is public.
          </p>
        ) : null}
        <p>
          Already know your course and want to set it all up at once? Take the{" "}
          <Link href="/guide/fast-path">fast path</Link> instead. Have a course on your
          computer already? See <Link href="/guide/computer">Working on your computer</Link>.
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
      </GuideSection>

      <GuideSection heading="2 · Sign in">
        <p>
          Press <strong>Sign in</strong> at the top right, then{" "}
          <strong>Continue with GitHub</strong>. The first time, GitHub asks whether
          Alembic may know who you are; agree. You arrive at your{" "}
          <strong>Workspace</strong>, the list of your courses.
        </p>
      </GuideSection>

      <GuideSection heading="3 · Create your course">
        <p>
          On your Workspace, the <strong>New course</strong> box is already open while you
          have no course yet (later it sits closed below your courses; press it to open):
        </p>
        <ol>
          <li>Type the course title, as your students know it.</li>
          <li>
            Choose a licence.{defaultLicence ? <> <strong>{defaultLicence.label}</strong> is chosen for you.</> : null}{" "}
            An open licence lets other teachers find your course on Discover and adapt it.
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
            <em>Creating… (about 15 seconds)</em>, then your new course opens.
          </li>
        </ol>
        <GuideShot
          src="/guide/new-course.webp"
          width={720}
          height={518}
          alt="The New course box: a Course title field, a licence menu, a box for chapter titles one per line, a tick box to start every document of each chapter now, and the Create course button. Below it: Bring in a course from my computer, and Adapt a published course."
        />
        <GuideNote>
          <p>
            <strong>Your very first course only:</strong> pressing{" "}
            <strong>Create course</strong> first connects Alembic to your GitHub account.
            GitHub shows a page for installing the Alembic app: choose your own account
            and press <strong>Install</strong>. If GitHub asks which of your projects
            Alembic may use, choose <strong>All repositories</strong> (GitHub’s word for
            projects), so Alembic can reach each new course it makes for you. You come
            back to your Workspace, which says GitHub is connected, and the course is
            created from what you typed: nothing to type again.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="4 · Find your way around the course">
        <p>
          The course opens on its <strong>overview</strong>. Under the title, one line
          says what you can do in this course (as its owner, everything). Three cards
          follow: <strong>Website pages completed</strong>, <strong>Website</strong> and{" "}
          <strong>Assistant</strong>. Below them are your {UNITS} in order, each with its
          documents: <LabelList labels={unitDocs.map((d) => d.label)} />. Which documents
          a {UNIT} has comes from your course’s type. Every new page is a{" "}
          <strong>draft</strong>, and drafts are not on your website. Click a document to
          open it.
        </p>
        <GuideShot
          src="/guide/course.webp"
          width={1100}
          height={700}
          alt="A course overview: the bar at the top with Go to, Needs you, Assistant and Publish; the course title and a line saying what you can do; cards for pages completed, the website and the assistant; then the chapters, each with its documents marked completed or draft."
        />
        <p>
          The bar at the top stays with you everywhere in the course:{" "}
          <strong>Go to…</strong> (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>⌘</kbd>+<kbd>K</kbd>{" "}
          on a Mac) finds any page or section by name; the bell, <strong>Needs you</strong>,
          shows what is waiting for a decision, with how many; the sparkle,{" "}
          <strong>Assistant</strong>, asks for help; <strong>Publish…</strong> puts pages on
          the website. The <strong>⋯</strong> menu holds the rest: the course overview,
          Course sharing and People; All your courses, Discover and this guide;
          Theme (light or dark); what this device keeps for working offline (with{" "}
          <strong>Keep on this device</strong> and <strong>Install as an app</strong>); and
          Sign out. The button at the left edge opens the{" "}
          <strong>Course outline</strong>, the list of every page.
        </p>
        <p>
          How the bar looks depends on the width of your screen. On a wide screen every
          button has its name. On a narrower one (a tablet, or a small window), Go to,
          Needs you and the Assistant show only their icons (a magnifier, a bell and a
          sparkle); hold the pointer over one to see its name. On a phone, the bar keeps
          only the <strong>⋯</strong> menu, which then also holds <strong>Go to…</strong>{" "}
          and <strong>Publish…</strong>, and four tabs at the bottom of the screen take
          you to the <strong>Course</strong>, the <strong>Page</strong>, the{" "}
          <strong>Assistant</strong> and <strong>Needs you</strong>; the outline button
          sits at the left of the bar.
        </p>
        {unstarted > 0 ? (
          <p>
            If you did not tick the box in step 3, each {UNIT} has only{" "}
            <LabelList labels={requiredUnitDocs.map((d) => d.label)} />. Press{" "}
            <strong>Start every document</strong> (it says how many are missing) to add the others. They appear after a
            few seconds; the page refreshes by itself.
          </p>
        ) : null}
      </GuideSection>

      {planningDocs.length ? (
        <GuideSection heading="5 · Sketch the plan (10 minutes)">
          <p>
            Your course’s type has documents that plan the others:{" "}
            <LabelList labels={planningDocs.map((d) => d.label)} />. They are public · not listed:
            once completed they are published, but the website doesn’t list them. Open them first.
            Each already has headings to fill in; a few lines under each is plenty for
            now. You can come back to them at any time. When you write a page later,{" "}
            <strong>Beside</strong> (the two-panel button at the top of the page) shows its
            plan next to it.
          </p>
        </GuideSection>
      ) : null}

      <GuideSection heading={`6 · Write the ${(firstPageDoc?.label ?? "first page").toLowerCase()} (20 minutes)`}>
        <p>
          Open the <strong>{firstPageDoc?.label ?? "first page"}</strong> of your first{" "}
          {UNIT}. The editor shows your text on the left and how students will see it on
          the right. Replace the starter text with your own for one class session.
        </p>
        <GuideShot
          src="/guide/doc-study.webp"
          width={1100}
          height={600}
          alt="A page open in the editor: the bar with the page's place in the course, its Draft or Completed badge, Beside and the Page menu; below, the editor's own bar with Editor, Split and Preview and the saving words; the text on the left and the finished page on the right."
        />
        <p>
          You never have to save by hand. Everything you type is kept on your device at
          once, and goes to the course about 30 seconds after you stop typing. The
          editor’s bar says where your words are: <em>Saved on this device</em>,
          then <em>Saving…</em>, then <em>Saved to the course</em>. Every version saved
          to the course is kept, so you can always go back (see{" "}
          <Link href="/guide/history">History, snapshots and restore</Link>). To save at
          once, press <strong>Save now</strong> or <kbd>Ctrl</kbd>+<kbd>S</kbd> (
          <kbd>⌘</kbd>+<kbd>S</kbd>).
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
            Press <strong>Go to…</strong> and type <em>{slidesDoc.label.toLowerCase()}</em>,
            or open <strong>{slidesDoc.label}</strong> from the overview. Each slide begins
            with a line <code>{"<!-- slide -->"}</code>. Change the title slide, then add
            two or three slides of your own: a line <code>{"<!-- slide -->"}</code>, a
            heading starting with <code>##</code>, and a few points starting with{" "}
            <code>-</code>.
          </p>
          <p>
            Open the <strong>Page</strong> menu at the top and choose{" "}
            <strong>Present</strong>. Your slides open in a new tab as a slideshow. The
            arrow keys move between slides, <kbd>F</kbd> fills the screen, and{" "}
            <kbd>Esc</kbd> leaves full screen. More in{" "}
            <Link href="/guide/download">Download, present and print</Link>.
          </p>
        </GuideSection>
      ) : null}

      <GuideSection heading="8 · Invite a co-author (optional)">
        <p>
          As the course’s owner, open the <strong>⋯</strong> menu and choose{" "}
          <strong>People</strong>. Under <strong>Invite a co-author</strong>, type your
          colleague’s GitHub user name and press <strong>Invite as co-author</strong>.
          A link appears; copy it and send it to them. It is shown only once and works for
          14 days. See <Link href="/guide/together">Working together</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="9 · Mark your pages completed">
        <p>
          A page goes on the website only once it is marked <strong>completed</strong>.
          On an open page, press the <strong>Draft</strong> badge at the top and choose{" "}
          <strong>Mark completed</strong>. Or mark many at once: press{" "}
          <strong>Publish…</strong>, where a table lists every {UNIT} with its pages and
          what the next Publish will do with each, and press{" "}
          <strong>Mark chapter completed</strong> in your {UNIT}’s row. A page you
          leave as a draft stays off the website, and planning pages stay off it
          completed or not.
        </p>
        <GuideNote>
          <p>
            <strong>Before you mark a page completed:</strong> a page you started but
            never changed is published as it is, starter text and all. Fill in or remove
            what you don’t want students to see.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="10 · Publish">
        <p>
          On the Publish page, press <strong>Publish</strong>. The page says{" "}
          <em>Publishing… this page updates by itself.</em> When it is done,{" "}
          <strong>The most recent Publish</strong> says <em>Published</em>, the time,
          and how many {UNITS} have pages on the website. Above it,{" "}
          <em>Website: being built…</em> turns into your website’s address after a
          short wait.
        </p>
        <GuideShot
          src="/guide/publish.webp"
          width={1100}
          height={800}
          alt="The Publish page: what Publish does, the licence and whether the course is listed on Discover, the website address, the most recent Publish, the Publish button, and a table of chapters with each page's status."
        />
        <p>
          With an open licence, publishing also lists your course on{" "}
          <Link href="/portal">Discover</Link>, where other teachers can find and adapt
          it. See <Link href="/guide/publish">Publishing and your website</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="11 · Open your course website">
        <p>
          Click the address. The front page shows your course title and your published{" "}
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
            <Link href="/guide/assistant">The assistant and AI credit</Link>: ask for
            help with a page, a chapter or the whole course.
          </li>
          <li>
            <Link href="/guide/history">History, snapshots and restore</Link>: every
            version you saved, and how to bring one back.
          </li>
          <li>
            <Link href="/guide/offline">Offline and the app</Link>: install Alembic and
            keep writing without a connection.
          </li>
          <li>
            <Link href="/guide/formats">Writing formats</Link>: math, chemistry, tables,
            boxes, tabs and slides, with examples.
          </li>
          <li>
            Stuck? <Link href="/contact">Write to us</Link>.
          </li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
