import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Discover, sharing and adapting — Alembic Guide",
  description:
    "Find open courses on Discover, cite them, share a figure or a section of your own, use one in your course, adapt a whole course, suggest your changes back, and take the original's updates.",
};

export default function SharingPage() {
  return (
    <GuidePageShell
      slug="sharing"
      title="Discover, sharing and adapting"
      lede="Courses published with an open licence are listed on Discover, where any teacher can find them, cite them, use a piece of one, or adapt the whole course. Credit and the licence travel with every copy, and changes can flow back."
    >
      <GuideSection heading="Find courses on Discover">
        <p>
          <Link href="/portal">Discover</Link>, at the top of every page, lists open
          courses. <strong>Courses</strong> searches titles, topics and descriptions;{" "}
          <strong>Shared files</strong> searches figures and sections shared from course
          websites. The filters, such as the licence, narrow the list.
        </p>
        <p>
          Each course shows who made it, with their title and where they teach when
          they’ve added them (yours: <strong>Settings → About you</strong>), and the
          start of its description; the course’s page has the rest.
        </p>
        <p>
          The description and the course’s other details are yours to write: the
          owner or deputy fills them in under Settings →{" "}
          <Link href="/guide/courses">Details & licence</Link>, on the course home
          (the description can come from a course page instead). Discover and the course’s
          page show them from the last
          Publish, so a change shows there after your next Publish (Publish offers one
          when only the details changed).
        </p>
        <p>
          Each course has <strong>Visit site</strong> (its website),{" "}
          <strong>Adapt →</strong> and <strong>Report</strong>. Its page on Alembic lists
          what’s inside, <strong>How to cite</strong> it, the courses it was adapted
          from or into, and the source files it was published from.
        </p>
        <p>
          Your own course appears there by itself once you publish it with an open
          licence (see <Link href="/guide/publish">Publishing and your website</Link>).
          Archiving a course takes it off Discover.
        </p>
      </GuideSection>

      <GuideSection heading="Share a figure or a section">
        <p>
          On an open page, press <strong>Share…</strong> at the top. (It shows only on a
          page with a picture or a section heading, and not on a phone.) It lists the
          page’s figures and sections. Press <strong>Share</strong> beside one: it
          gets a permanent address of its own that credits your course, and appears under{" "}
          <strong>Shared files</strong> on Discover. <strong>link</strong> copies the
          address; <strong>Stop</strong> stops sharing it.
        </p>
        <p>
          Only what is on the website can be shared (otherwise it says{" "}
          <em>publish it first</em>). A section without an address gets one with{" "}
          <strong>Give it an address</strong>; it is shareable after the next Publish.
        </p>
      </GuideSection>

      <GuideSection heading="Use a shared piece in your course">
        <p>
          A shared figure or section has its own page, with its credit, licence and how to
          cite it. With an open licence it offers{" "}
          <strong>Use this element in my course</strong>: choose your course, then the
          page, and press <strong>Add it</strong>. It is added at the end of that page,
          with its credit; move it from there. With a licence that doesn’t allow it,
          you can still link to it.
        </p>
      </GuideSection>

      <GuideSection heading="Adapt a whole course">
        <ol>
          <li>
            On Discover, press <strong>Adapt →</strong> beside the course (or on its
            page): it goes to <strong>Adapt this course</strong>, where you press{" "}
            <strong>Adapt the whole course</strong>. Or, on your Workspace, open{" "}
            <strong>Adapt a published course</strong>, paste the course’s website
            address or its Alembic link, and press <strong>Find it</strong>.
          </li>
          <li>
            Your Workspace opens with the course found. Check the title of your copy and
            press the button <strong>Adapt this course</strong> (the first time,{" "}
            <strong>Connect GitHub and adapt</strong>). It takes up to a minute.
          </li>
        </ol>
        <p>
          The published pages become your own course, every page a draft, credited to the
          original and under its licence. Nothing changes in the original. Change it for
          your students, then publish it as you would any course.
        </p>
      </GuideSection>

      <GuideSection heading="Course sharing: updates and suggestions">
        <p>
          <strong>Course sharing</strong>, in the <strong>⋯</strong> menu, shows where
          your course came from and the courses adapted from it.
        </p>
        <ul>
          <li>
            <strong>Updates from the original.</strong> When the original publishes
            changes, <em>Update available</em> appears in Needs you. For each new page or
            new text: <strong>Take the original’s text</strong> or{" "}
            <strong>Keep mine</strong>; where you both changed the same passage, choose
            passage by passage, or <strong>Let the assistant combine</strong> them (paid
            from your credit). Your own version always stays in History.
          </li>
          <li>
            <strong>Suggest back to the original.</strong> Press{" "}
            <strong>Find what you changed</strong>, tick the pages, write a note for the
            original’s owner, and press <strong>Suggest back</strong>.{" "}
            <strong>Sent to the original</strong> shows whether it is waiting, accepted or
            declined; <strong>Withdraw</strong> takes it back.
          </li>
          <li>
            <strong>Suggestions received.</strong> When someone suggests a change to your
            course, <em>Suggestion</em> appears in Needs you. <strong>Accept</strong>{" "}
            brings it in as your change, credited to them and combined with what you
            changed since; where you both changed the same passage, choose{" "}
            <strong>Keep mine</strong> or <strong>Take theirs</strong>.{" "}
            <strong>Decline…</strong> can carry a note.
          </li>
        </ul>
        <GuideNote>
          <p>
            Taking updates, suggesting back and deciding suggestions are for the owner or
            deputy.
          </p>
        </GuideNote>
      </GuideSection>
    </GuidePageShell>
  );
}
