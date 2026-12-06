import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";

export const metadata = {
  title: "Publishing and your website — Alembic Guide",
  description:
    "What Publish does, draft and completed pages, the Publish page, Discover and the licence, keeping the website safe, and your course website.",
};

export default function PublishPage() {
  return (
    <GuidePageShell
      slug="publish"
      title="Publishing and your website"
      lede="Publishing copies every page marked completed to your course's public copy and updates its website. Nothing is public until you publish, and only the owner or deputy can do it."
    >
      <GuideSection heading="What Publish does">
        <p>
          Your course itself stays private in your GitHub account. When you press{" "}
          <strong>Publish</strong>, Alembic copies every page marked{" "}
          <strong>completed</strong> to the course’s <strong>public copy</strong>,
          also in your GitHub account (the first Publish makes it), and updates the{" "}
          <strong>course website</strong>.
        </p>
        <p>
          Drafts are left as they were: a page published before and set back to draft
          stays on the website as it was then; a draft never published isn’t
          there. Its new edits wait until it is completed again. Files in the Private
          part of the course are never published.
        </p>
      </GuideSection>

      <GuideSection heading="Draft and completed pages">
        <p>
          Every page has a status, shown at the top of the page: <strong>Draft</strong>,{" "}
          <strong>Completed</strong> or <strong>Off the website</strong>. New pages start
          as drafts. When a page is done, press its status and choose{" "}
          <strong>Mark completed</strong>; <strong>Back to draft</strong> turns it back.
          Anyone who writes in the course can do this. You may publish at any stage: a {UNIT} can go public a page at
          a time.
        </p>
        <p>
          The owner or deputy can also take a published page off the website with{" "}
          <strong>Take off the website</strong> in the same menu; it leaves at the next
          Publish. <strong>Bring back as completed</strong> or{" "}
          <strong>Bring back as a draft</strong> undoes it.
        </p>
        <p>
          A course option, under <strong>Course options</strong> on the overview
          (owner or deputy), makes a saved edit to a completed page return it to draft,
          so a change goes public only after someone marks the page completed again.
          It is off unless you turn it on.
        </p>
      </GuideSection>

      <GuideSection heading="The Publish page">
        <p>
          Open it with <strong>Publish…</strong> in the bar. At the top: a short reminder
          of what Publish does, the course’s licence and whether publishing lists it
          on Discover, the website’s address once there is one, and{" "}
          <strong>The most recent Publish</strong>. Below, the{" "}
          <strong>Publish</strong> button, a line saying what it will do (for example{" "}
          <em>Publish will put up 3 pages.</em>), and a table with one row per {UNIT}.
        </p>
        <GuideShot
          src="/guide/publish.webp"
          width={1100}
          height={800}
          alt="The Publish page: what Publish does, the licence and whether the course is listed on Discover, the website address, the most recent Publish, the Publish button, and a table of chapters with each page's status."
        />
        <ul>
          <li>
            Each row lists the {UNIT}’s pages, a ✓ for each completed one, and
            what Publish will do with it: <em>goes up</em>, <em>on the website</em>,{" "}
            <em>draft: not published</em>,{" "}
            <em>draft: the website keeps the published version</em>, or{" "}
            <em>comes off the website</em>. Planning pages say <em>public · not listed</em>:
            once completed they are published (so other teachers can adapt the course) but
            the website doesn’t list them. Only Private is private; everything else is public. A {UNIT} with everything already on
            the website shows one quiet line. Pages for the whole course are in the row{" "}
            <em>The course</em>.
          </li>
          <li>
            <strong>Mark chapter completed</strong> (or <strong>Mark … more
            completed</strong>) marks that {UNIT}’s website drafts completed in one
            click. The owner or deputy also sees{" "}
            <strong>Mark … website drafts completed</strong> for the whole course.
            Planning pages are marked completed from the page itself.
          </li>
          <li>
            To set one page back to draft, or take it off the website, open the page
            itself and press its status.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Publishing">
        <ol>
          <li>
            Press <strong>Publish</strong>. (If a status change is still being saved,
            the button says <em>Saving 1 change…</em>; wait a few seconds.)
          </li>
          <li>
            The page says <em>Publishing… this page updates by itself.</em>
          </li>
          <li>
            When it is done, <strong>The most recent Publish</strong> says{" "}
            <em>Published</em>, the time, and how many {UNITS} have pages on the
            website.
          </li>
          <li>
            Above it, <em>Website: being built…</em> changes to the website’s
            address when the site has been updated.
          </li>
        </ol>
        <p>
          Pressing Publish again when nothing has changed is harmless: it says
          the website stayed as it was. When a page you edited is a draft, the
          result names it: the website keeps its published version until you
          mark it completed.
        </p>
      </GuideSection>

      <GuideSection heading="Discover and the licence">
        <p>
          The Publish page says the course’s licence. With an open licence,
          publishing also lists the course on <Link href="/portal">Discover</Link>, once
          its website is built, where other teachers can find it, cite it and adapt it.
          There is no separate step. With a licence that isn’t open (such as{" "}
          <em>All rights reserved</em>), the course stays off Discover and publishing puts
          up its website only. See{" "}
          <Link href="/guide/sharing">Discover, sharing and adapting</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Keeping the website safe">
        <p>
          Publish doesn’t judge what you wrote; what a course should contain is up
          to you and your course’s type. It only keeps the website safe: pages and
          figures are cleaned of anything that could run harmful code on the web, and a
          file the website can’t show safely is left out. The result says which
          files were left out. A page that couldn’t be built is listed under the
          website’s address; open it to fix it, and publish again.
        </p>
        <p>
          Files stay private because of where they are, never because of what they
          say: everything in the <strong>Private</strong> part of the course (and the
          Exams folder, with semester pages) stays private. If private files ever turn up
          in the public copy, for example by a change made on GitHub, Publish pauses and
          Needs you says how to remove them; see{" "}
          <Link href="/guide/github">Changes made on GitHub</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Your course website">
        <p>
          The website lives on GitHub’s free website service, at an address like{" "}
          <em>https://your-github-name.github.io/your-course-name/</em>. The exact
          address is on the Publish page. Its front page shows the course title and the
          {UNITS} in order, each with links to its published pages; slides play as a
          slideshow. With semester pages turned on (see{" "}
          <Link href="/guide/courses">Courses and chapters</Link>), your home page and
          this term’s pages come first. To give the front page a different look (a
          template with chapters, this semester, about, instructor, licence and how to
          cite), use <strong>Course options → Front page</strong>; see{" "}
          <Link href="/guide/courses">Courses and chapters</Link>.
        </p>
        <p>
          Every website made with Alembic ends its front page with a small line,{" "}
          <em>Made with Alembic</em>, linking to Alembic. If the front page you chose
          can’t be made one time, the website shows the simple list instead and the
          Publish page says so; publish again to try once more.
        </p>
        <GuideShot
          src="/guide/site.webp"
          width={1100}
          height={672}
          alt="The front page of a published course website: the course title, a description, and a numbered list of chapters with links to their pages."
        />
        <GuideNote>
          <p>
            The very first time, GitHub can take a few minutes before the address works.
            If the Publish page says <em>Website: not updated</em>, it lists what went
            wrong; if the reason isn’t clear, <Link href="/contact">write to us</Link>.
          </p>
        </GuideNote>
        <p>
          To take a page off the website, the owner or deputy opens it and presses{" "}
          <strong>Take off the website</strong>, then publishes. <strong>Back to
          draft</strong> alone only stops new changes from going out; the last
          published version stays.
        </p>
      </GuideSection>

      <GuideSection heading="Who can publish">
        <p>
          The owner and the deputy; the very first Publish of a course is the
          owner’s. Co-authors can open the Publish page, see every
          page’s status and mark pages completed; instead of the button they see{" "}
          <em>Only the owner or deputy publishes.</em>
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
