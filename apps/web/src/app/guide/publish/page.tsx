import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";

export const metadata = {
  title: "Publishing and your website — Alembic Guide",
  description:
    "What Publish does, draft and completed pages, the Publish page, taking a page off the website, keeping the website safe, and your course website.",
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
          <strong>completed</strong> to the course&rsquo;s <strong>public copy</strong>,
          also in your GitHub account (the first Publish makes it), and updates the{" "}
          <strong>course website</strong>.
        </p>
        <p>
          Drafts are left as they were: a page published before and set back to draft
          stays on the website as it was then; a draft never published isn&rsquo;t
          there. Its new edits wait until it is completed again. Files in the private
          instructor folder are never published.
        </p>
      </GuideSection>

      <GuideSection heading="Draft and completed pages">
        <p>
          Every page has a status. New pages start as <strong>drafts</strong>. When a
          page is done, press <strong>Mark completed</strong> at its top;{" "}
          <strong>Back to draft</strong> turns it back. Anyone who writes in the course
          can do this. You may publish at any stage: a {UNIT} can go public a page at
          a time.
        </p>
        <p>
          The owner or deputy can also take a published page off the website with{" "}
          <strong>Take off the website</strong> at its top; it leaves at the next
          Publish. <strong>Bring back</strong> undoes it.
        </p>
        <p>
          A course option, under <strong>Course options</strong> on the course page
          (owner or deputy), makes a saved edit to a completed page return it to draft,
          so a change goes public only after someone marks the page completed again.
          It is off unless you turn it on.
        </p>
      </GuideSection>

      <GuideSection heading="The Publish page">
        <p>
          Open it with <strong>Publish</strong> on the course page. At the top: a short
          reminder of what Publish does, the website&rsquo;s address once there is one,
          and <strong>The most recent Publish</strong>. Below, the{" "}
          <strong>Publish</strong> button, a line saying what it will do (for example{" "}
          <em>Publish will put up 3 pages.</em>), and a table with one row per {UNIT}.
        </p>
        <GuideShot
          src="/guide/publish.webp"
          width={1100}
          height={899}
          alt="The Publish page with the website address, the most recent Publish, the Publish button, and a table of chapters, each listing its pages with what Publish will do with each."
          caption="This picture leaves out most rows of a longer course."
        />
        <ul>
          <li>
            Each row lists the {UNIT}&rsquo;s pages, a ✓ for each completed one, and
            what Publish will do with it: <em>goes up</em>, <em>on the website</em>,{" "}
            <em>draft: not on the website</em>,{" "}
            <em>draft: the website keeps the published version</em>, or{" "}
            <em>comes off the website</em>. A {UNIT} with everything already on the
            website shows one quiet line.
          </li>
          <li>
            <strong>Mark chapter completed</strong> (or <strong>Mark … more
            completed</strong>) marks that {UNIT}&rsquo;s drafts completed in one click.
            The owner or deputy also sees <strong>Mark all … drafts completed</strong>{" "}
            for the whole course.
          </li>
          <li>
            To set one page back to draft, or take it off the website, open the page
            itself.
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
            Above it, <em>Website: being built…</em> changes to the website&rsquo;s
            address when the site has been updated.
          </li>
        </ol>
        <p>
          Pressing Publish again when nothing has changed is harmless: it says{" "}
          <em>nothing had changed</em>.
        </p>
      </GuideSection>

      <GuideSection heading="Keeping the website safe">
        <p>
          Publish doesn&rsquo;t judge what you wrote; what a course should contain is up
          to you and your course&rsquo;s type. It only keeps the website safe: pages and
          figures are cleaned of anything that could run harmful code on the web, and a
          file the website can&rsquo;t show safely is left out. The result says which
          files were left out. A page that couldn&rsquo;t be built is listed under the
          website&rsquo;s address; open it to fix it, and publish again.
        </p>
        <p>
          Files stay private because of where they are, never because of what they
          say: everything in the private instructor folder stays private.
        </p>
      </GuideSection>

      <GuideSection heading="Your course website">
        <p>
          The website lives on GitHub&rsquo;s free website service, at an address like{" "}
          <em>https://your-github-name.github.io/your-course-name/</em>. The exact
          address is on the Publish page. Its front page shows the course title and the
          {UNITS} in order, each with links to its published pages; slides play as a
          slideshow.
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
            wrong; if the reason isn&rsquo;t clear, <Link href="/contact">write to us</Link>.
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
          The owner and the deputy. Co-authors can open the Publish page, see every
          page&rsquo;s status and mark pages completed; instead of the button they see{" "}
          <em>Only the owner or deputy publishes.</em>
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
