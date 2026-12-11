import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { derivedDetail, LabelList, offWebsiteDocs, UNIT, UNITS } from "../_components/course-type";

export const metadata = {
  title: "Publishing and your website — Alembic Guide",
  description:
    "What Publish does, draft and completed pages, the Publish page and its dialog (what becomes public for the first time, holding something back), taking a page off the website now, Discover and the licence, and your course website.",
};

export default function PublishPage() {
  return (
    <GuidePageShell
      slug="publish"
      title="Publishing and your website"
      lede="Publishing puts every completed page outside Private in your course's public copy and updates its website. Nothing becomes public until you publish, and only the owner or deputy can."
    >
      <GuideSection heading="What Publish does">
        <p>
          <strong>Only Private is private; everything else is public.</strong> When you
          publish, Alembic puts in the course’s <strong>public copy</strong> (in your
          GitHub account; the first Publish makes it) and on the{" "}
          <strong>course website</strong>:
        </p>
        <ul>
          <li>every page outside Private that is marked completed;</li>
          <li>
            the items of This semester that are on (see{" "}
            <Link href="/guide/semester">This semester</Link>);
          </li>
          <li>the pictures in Pictures & media.</li>
        </ul>
        <p>
          Nothing in Private is ever published. Drafts are left as they are: a page
          published before and set back to draft stays on the website as it was then; a
          draft never published isn’t there.
          {offWebsiteDocs.length ? (
            <>
              {" "}Planning pages (<LabelList labels={offWebsiteDocs.map((d) => d.label)} />)
              are <em>public, not listed</em>: published when completed, so other teachers
              can adapt the course, but kept out of the website’s menus.
            </>
          ) : null}
        </p>
      </GuideSection>

      <GuideSection heading="Draft and completed pages">
        <p>
          Every page shows its status at the top: <strong>Draft</strong>,{" "}
          <strong>Completed</strong> or <strong>Off the website</strong>. New pages start
          as drafts. Press the status and choose <strong>Mark completed</strong>, or{" "}
          <strong>Back to draft</strong>. Anyone who writes in the course can. A {UNIT}
          can go public a page at a time.
        </p>
        <p>
          The same menu has, for the owner or deputy, <strong>Take off the
          website</strong> (it leaves at the next Publish), and{" "}
          <strong>Bring back as completed</strong> or <strong>Bring back as a
          draft</strong> to undo it. An edit to a completed page goes public at the next
          Publish, unless Settings → Editing makes an edit return it to draft.
        </p>
      </GuideSection>

      <GuideSection heading="The Publish page">
        <p>
          Open it with <strong>Publish…</strong> in the bar. It shows the course’s licence
          and whether publishing lists it on Discover, the website’s address, and{" "}
          <strong>The most recent Publish</strong>. A line says what the next Publish will
          do (for example <em>Publish will put up 3 pages, take 1 off …</em>), and a table
          lists every {UNIT} with its pages: <em>goes up</em>, <em>on the website</em>,{" "}
          <em>draft: not published</em>,{" "}
          <em>draft: the website keeps the published version</em>,{" "}
          <em>comes off the website</em> or <em>public · not listed</em>. Pages for the
          whole course are in the row <em>The course</em>.
        </p>
        <p>
          <strong>Mark chapter completed</strong> in a row marks that {UNIT}’s drafts
          completed at once; the owner or deputy also sees{" "}
          <strong>Mark … website drafts completed</strong> for the whole course. A page
          still holding only its starter text is left as a draft: mark it completed from
          the page itself.
        </p>
      </GuideSection>

      <GuideSection heading="Publishing">
        <p>
          Press <strong>Publish…</strong> on the Publish page. A dialog lists, before
          anything happens:
        </p>
        <ul>
          <li>
            <strong>Becoming public for the first time</strong>, as <em>On the
            website</em> and <em>Public, not listed</em>, each with a tick. Untick anything
            to <strong>hold it back</strong>: it isn’t published this time and is listed
            again at the next Publish. Marks say what <em>came out of Private</em>, and
            what was <em>changed by the assistant</em> or <em>changed by someone else</em>.
          </li>
          <li>
            <strong>Changing</strong> and <strong>Leaving the public copy</strong>.
          </li>
          <li>
            <strong>This semester on the website</strong>, term by term, and what changed
            there since the last Publish, with who changed it.
          </li>
          {derivedDetail ? (
            <li>
              <strong>Course details</strong>: the {derivedDetail.label.toLowerCase()}{" "}
              that the {derivedDetail.page.toLowerCase()}’s “{derivedDetail.heading}” will
              give, when you use it (see Settings in{" "}
              <Link href="/guide/courses">Courses, chapters and Settings</Link>).
            </li>
          ) : null}
          <li>
            <strong>Can’t be published yet</strong>: a page that links to a private page
            or file. Remove the link to publish it.
          </li>
        </ul>
        <GuideShot
          src="/guide/publish.webp"
          width={1100}
          height={800}
          alt="The Publish page with its dialog open under the Publish button: Becoming public for the first time, with a tick beside each page, one page left unticked to hold it back; a planning page under Public, not listed; and the This semester items that go on the website."
        />
        <p>
          Press <strong>Publish</strong>. The page says{" "}
          <em>Publishing… this page updates by itself.</em> When it is done,{" "}
          <strong>The most recent Publish</strong> says <em>Published</em>, the time, and
          how many {UNITS} have pages on the website; the website’s address follows after
          about a minute. Publishing when nothing changed is harmless.
        </p>
        <GuideNote>
          <p>
            The first time a course made earlier is published under the rule above, only
            what you tick becomes public: planning pages start ticked, everything else
            unticked. Check the list, and move anything that should stay private with{" "}
            <strong>Move to Private…</strong>.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Taking something off the website now">
        <p>
          Something taken off the website, moved into Private, removed or switched off
          leaves the website at your next Publish. When it can’t wait, the owner or deputy
          presses <strong>Take it off the website now</strong> (on the page’s status, in
          the Publish dialog, or when moving a page into Private): it removes only that
          page from the public copy, at once, and publishes nothing else. Earlier published
          versions stay in your course’s public history on GitHub.
        </p>
      </GuideSection>

      <GuideSection heading="Discover and the licence">
        <p>
          With an open licence, publishing also lists the course on{" "}
          <Link href="/portal">Discover</Link>, where other teachers can find it, cite it
          and adapt it. There is no separate step. With a licence that isn’t open (such as{" "}
          <em>All rights reserved</em>), the course stays off Discover. The owner changes
          the licence in Settings → Details & licence; it takes effect at the next
          Publish. See <Link href="/guide/sharing">Discover, sharing and adapting</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Keeping the website safe">
        <p>
          Publish doesn’t judge what you wrote; what a course should contain is up to you
          and your course’s type. It only keeps the website safe: pages and pictures are
          cleaned of anything that could run harmful code on the web, and a file the
          website can’t show safely is left out, with the result saying which. A page
          that couldn’t be built is listed under the website’s address; open it to fix
          it, and publish again.
        </p>
        <p>
          If private files ever turn up in the public copy, for example by a change made
          on GitHub, Publish pauses and Needs you says how to remove them; see{" "}
          <Link href="/guide/github">Changes made on GitHub</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Your course website">
        <p>
          The website lives on GitHub’s free website service, at an address like{" "}
          <em>https://your-github-name.github.io/your-course-name/</em> (the exact
          address is on the Publish page and the course home). Its front page shows the
          course title and the {UNITS} in order, each with links to its published pages;
          slides play as a slideshow. The course’s own pages and This semester’s items are
          in its menu. To give the front page another look, use Settings → Look →{" "}
          <strong>Front page</strong>.
        </p>
        <GuideShot
          src="/guide/site.webp"
          width={1100}
          height={672}
          alt="The front page of a published course website: the course title, a description, and a numbered list of chapters with links to their pages."
        />
        <p>
          Every website made with Alembic ends its front page with a small line,{" "}
          <em>Made with Alembic</em>. The very first time, GitHub can take a few minutes
          before the address works; if the Publish page says <em>Website: not updated</em>,
          it says what went wrong, and if that isn’t clear,{" "}
          <Link href="/contact">write to us</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Who can publish">
        <p>
          The owner and the deputy; the very first Publish of a course is the owner’s.
          Co-authors can open the Publish page, see every page’s status and mark pages
          completed; instead of the button they see{" "}
          <em>Only the owner or deputy publishes.</em> The assistant never publishes.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
