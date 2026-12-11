import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";

export const metadata = {
  title: "History, snapshots and restore — Alembic Guide",
  description:
    "Every saved version of a page and who made it, comparing two versions, restoring one, choosing between two versions that met, and naming snapshots of the whole course.",
};

export default function HistoryPage() {
  return (
    <GuidePageShell
      slug="history"
      title="History, snapshots and restore"
      lede="Every time a page is saved to the course, the version is kept, with who made it and when. You can compare any two, and bring any one back. Nothing is ever thrown away."
    >
      <GuideSection heading="Open a page's History">
        <p>
          On an open page, open the <strong>Page</strong> menu and choose{" "}
          <strong>History</strong>. (It needs a connection.) The list shows every version
          of the page, newest first, 50 at a time:
        </p>
        <ul>
          <li><strong>When</strong> it was saved, in your time.</li>
          <li>
            <strong>Who</strong> saved it: a person, <em>the assistant, for</em> the
            person who asked, <em>edited on GitHub</em>, or <em>Alembic</em> itself (for
            example, when the course was created, or a page brought back from your computer).
          </li>
          <li>
            <strong>What</strong> happened: <em>Saved</em>, a restore, a suggestion
            accepted, and so on. A version marked <em>the version on the website</em> is
            the one students see now.
          </li>
        </ul>
        <GuideShot
          src="/guide/history.webp"
          width={1100}
          height={600}
          alt="A page's History: a line saying restoring brings a version back as the newest one, then a table of versions with when, who and what, from and to choices for comparing, View this version on every version, and a Restore button on each older one."
        />
        <p>
          <strong>← Back to the document</strong> returns to the page. A page with more
          than 50 versions has <strong>Older versions →</strong> under the list, and{" "}
          <strong>← Newer versions</strong> to come back.
        </p>
      </GuideSection>

      <GuideSection heading="Compare two versions">
        <p>
          Choose one version as <strong>from</strong> and another as <strong>to</strong>{" "}
          (or tick <strong>compare with the current text</strong>), then press{" "}
          <strong>Compare</strong>. The two are shown with what was taken out and what
          was added. <strong>View this version</strong> shows one version as it was.
        </p>
      </GuideSection>

      <GuideSection heading="Restore a version">
        <p>
          Press <strong>Restore</strong> beside a version. It comes back as the newest
          version of the page; every version in between stays in the list, so a restore
          can itself be undone. When it is done the page says{" "}
          <em>Done: the version is back as the newest one.</em>
        </p>
        <p>
          If someone changed the page at that very moment, both are kept: the one in the
          page stays on top, and the other waits in <strong>Needs you</strong>. Anyone who
          may edit a page may restore it.
        </p>
        <GuideNote>
          <p>
            A restored page that is <strong>completed</strong> goes to the website at the
            next Publish, like any other edit.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Two versions that met">
        <p>
          When two people change the same place in a page at the same time, Alembic keeps
          both (see <Link href="/guide/writing">Writing and saving</Link>). The other
          version shows in History as <em>The other version, kept when two changes met</em>,
          and <strong>Needs you</strong> has an item <em>Two versions of “…”</em>:
        </p>
        <ul>
          <li>
            <strong>see the two versions</strong> shows them side by side;
          </li>
          <li>
            <strong>Use the other version</strong> brings the other version in only where
            the two changes met; everything else in the page stays (when the two
            can’t be combined, it offers the whole page instead);
          </li>
          <li>
            <strong>Keep it as it is</strong> keeps the page; the other version stays in
            History.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="The whole course's History">
        <p>
          <strong>History & snapshots</strong>, in the <strong>⋯</strong> menu, lists
          every saved change to the course, newest first: who, when, and which pages and
          settings it changed. Open a page from there for its own History.
        </p>
        <ul>
          <li>
            A change you kept from the assistant has{" "}
            <strong>Undo this assistant change</strong>: every page it saved comes back as
            it was before; a later edit by someone else stays beside it.
          </li>
          <li>
            Files deleted from Private → Files, Pictures & media or This semester have{" "}
            <strong>Bring them back</strong> (<strong>Bring it back</strong> for one): each
            comes back in its folder, in one change; a name taken meanwhile gets{" "}
            <em>(2)</em>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Snapshots of the whole course">
        <p>
          A snapshot names the whole course as it is now, for example{" "}
          <em>Fall 2026</em> at the start of a term. Open <strong>History &
          snapshots</strong> in the <strong>⋯</strong> menu, type a name under{" "}
          <strong>Snapshots</strong> and press <strong>Save a snapshot</strong>. Anyone
          who writes in the course can.
        </p>
        <p>
          Opening a snapshot later lists every page <em>added since</em>,{" "}
          <em>changed since</em>, <em>removed since</em> or <em>moved since</em>. Each opens its History, where
          you can restore the version you want. A page removed with its whole chapter comes
          back with the chapter: the owner or deputy brings it back under{" "}
          <strong>Removed chapters</strong> (see{" "}
          <Link href="/guide/courses">Courses, chapters and Settings</Link>).
        </p>
        <p>
          Alembic makes a snapshot of its own when it has to put a course back (see{" "}
          <Link href="/guide/github">Changes made on GitHub</Link>). Restoring a whole
          course in one step is <Link href="/guide/coming-later">coming later</Link>.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
