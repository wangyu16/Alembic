import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Working on your computer — Alembic Guide",
  description:
    "Bring in a course you made on your computer as a new course, or hand your course to your computer to work on it there and bring it back, with every change checked and both versions kept where they meet.",
};

export default function ComputerPage() {
  return (
    <GuidePageShell
      slug="computer"
      title="Working on your computer"
      lede="Some work is easier on your own computer, in your own editor or with your course type's own tools. A course made there can come into Alembic in one step, and a course in Alembic can go to your computer and come back."
    >
      <GuideSection heading="Bring in a course from my computer">
        <p>For a course you made on your computer, as one zipped folder:</p>
        <ol>
          <li>
            On your Workspace, under <strong>New course</strong>, open{" "}
            <strong>Bring in a course from my computer</strong>.
          </li>
          <li>
            Choose the zipped course folder. Give it a <strong>Course title</strong> if
            you like, and press <strong>Bring in</strong>.
          </li>
          <li>
            Every file is checked, and every page starts as a draft. When it is done,
            press <strong>Open the course</strong>.
          </li>
        </ol>
        <p>
          At most 100 MB in all; a single file over 4 MB is left out, and the result lists
          anything left out and why. If the folder said which pages were ready, the
          overview offers <strong>Mark them completed</strong>.
        </p>
      </GuideSection>

      <GuideSection heading="Hand the course to your computer">
        <p>
          The owner can work on the whole course on their computer for a while. On the
          overview, press <strong>Work on it on your computer</strong> (the laptop button
          beside the course title), then{" "}
          <strong>Hand to my computer</strong>. One zipped folder downloads, with the
          sources you uploaded beside it. Unzip it and work there.
        </p>
        <p>
          While it is out, everyone in the course sees that it is on the owner’s
          computer, and since when. Everyone can keep editing in Alembic as usual, and you can still
          publish; only the assistant waits until the course comes back.
        </p>
      </GuideSection>

      <GuideSection heading="Bring it back">
        <ol>
          <li>
            Zip the course folder again (the folder itself; the sources folder beside it
            isn’t needed).
          </li>
          <li>
            On the overview, choose the zip. Nothing changes yet: Alembic first says what
            bringing it back would bring.
          </li>
          <li>
            Press <strong>Bring it back</strong>. What changed only on your computer comes
            in; a page changed in both places keeps both versions, for you to choose in
            Needs you.
          </li>
        </ol>
        <p>
          The pages that came back appear in Needs you as{" "}
          <em>Ready for your review</em>: <strong>I checked them</strong>, or let the
          assistant check them (paid from your credit). Changes to the course’s
          chapters or title made on the computer aren’t brought back: make those in
          Alembic.
        </p>
        <GuideNote>
          <p>
            Lost the folder, or changed your mind? <strong>Download the folder
            again</strong>, or <strong>Take it back without the computer</strong>: the
            course stays as it is in Alembic. If the folder turns up later, the overview
            offers <strong>Took the course back here while it was on your computer? Bring in
            that folder’s page changes</strong>, which brings in its page changes.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="One page at a time">
        <p>
          To take a single page with you, use <strong>Download</strong> in its Page menu
          (see <Link href="/guide/download">Download, present and print</Link>). Changes
          you make in a downloaded file stay in that file: copy them back into the page in
          Alembic.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
