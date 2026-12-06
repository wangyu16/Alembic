import Link from "next/link";
import { GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Coming later — Alembic Guide",
  description:
    "What is planned for Alembic but not available yet — changing a course's shape from the overview, converting your existing files, restoring a whole course at once, buying credit, workshops — and what to do meanwhile.",
};

export default function ComingLaterPage() {
  return (
    <GuidePageShell
      slug="coming-later"
      title="Coming later"
      lede="These are planned but not in Alembic yet. Nothing on this page works today; the rest of the guide describes only what does. If one of them matters to you, write to us: it helps us decide what comes first."
    >
      <GuideSection heading="Changing the licence from the overview">
        <p>
          Changing the course’s licence with a button on the overview. (Renaming, moving
          and removing chapters is there now: see{" "}
          <Link href="/guide/courses">Courses and chapters</Link>.)
        </p>
        <p>
          <strong>Meanwhile:</strong> ask the assistant (for example{" "}
          <em>Change the licence to CC BY-SA</em>). It proposes the change in Needs you,
          and the owner approves it. See{" "}
          <Link href="/guide/assistant">The assistant and AI credit</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Your own private pages">
        <p>
          Starting instructor-only pages of your own, anywhere in the course.
        </p>
        <p>
          <strong>Meanwhile:</strong> with semester pages turned on, the private{" "}
          <strong>Exams</strong> folder takes exam pages (see{" "}
          <Link href="/guide/courses">Courses and chapters</Link>). Pages your course’s
          type keeps private are listed under <strong>Private</strong>, a tab of the
          course overview’s files.
        </p>
      </GuideSection>

      <GuideSection heading="Turning your existing files into pages">
        <p>
          Converting the slides, Word documents and PDFs you already have into pages of
          your course in one step.
        </p>
        <p>
          <strong>Meanwhile:</strong> add them under <strong>Private → Files</strong> in the course
          overview, and ask the assistant to draft from them; or copy the text across
          and format it (see <Link href="/guide/formats">Writing formats</Link>). A whole
          course made on your computer can be brought in at once (see{" "}
          <Link href="/guide/computer">Working on your computer</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Restoring a whole course at once">
        <p>Bringing the whole course back to a snapshot in one step.</p>
        <p>
          <strong>Meanwhile:</strong> open the snapshot to see every page changed since,
          and restore the ones you need from their History (see{" "}
          <Link href="/guide/history">History, snapshots and restore</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Sending a downloaded file back">
        <p>
          Bringing the changes you made in one downloaded file back into the course in one
          step.
        </p>
        <p>
          <strong>Meanwhile:</strong> copy the changed text into the page in Alembic. For
          the whole course, the owner can hand it to their computer and bring it back (see{" "}
          <Link href="/guide/computer">Working on your computer</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Buying AI credit">
        <p>Buying credit for the assistant yourself.</p>
        <p>
          <strong>Meanwhile:</strong> the Alembic team grants credit to collaborators, for
          example through grant support, awards or workshops. Everything else in Alembic
          is free, with or without credit. <Link href="/contact">Write to us</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Workshops">
        <p>
          Hands-on sessions where you build part of your own course with us. They are
          planned but not yet scheduled.
        </p>
        <p>
          <strong>Meanwhile:</strong> to hear when they are, <Link href="/contact">write
          to us</Link> and choose <em>Workshops</em> as the topic.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
