import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { listText } from "../_components/course-type";
import { PARTS, UNIT_WORD } from "@/lib/try/guides";

export const metadata = {
  title: "Try it without an account — Alembic Guide",
  description:
    "Try Alembic with no account: name any topic and watch a short sample chapter being written, then open each part in the real editor. Nothing is kept.",
};

export default function TryGuidePage() {
  return (
    <GuidePageShell
      slug="try"
      title="Try it without an account"
      lede="Before you sign in, you can watch a sample chapter on any topic being written, and open each part in the same editor courses use. It takes about a minute. Nothing is kept."
    >
      <GuideSection heading="Make a sample chapter">
        <ol>
          <li>
            Open <Link href="/try">Try it</Link> (also on Alembic’s front page:{" "}
            <em>Try it</em>, no account needed). Read the short introduction and
            press <strong>Try it</strong>.
          </li>
          <li>
            Type a <strong>Topic</strong>, for example <em>Photosynthesis</em> or{" "}
            <em>Buffers in blood</em>. Add a <strong>Level</strong> if you like, such as{" "}
            <em>first-year university</em>. Leave <strong>Workshop code</strong> empty
            unless a workshop leader gave you one: with a code, a whole room can make
            samples at once, paid by the workshop.
          </li>
          <li>
            Press <strong>Make a sample {UNIT_WORD}</strong>. Its documents appear one
            after another, the planning documents first:{" "}
            {listText(PARTS.map((p) => p.title.toLowerCase()))}. Each says{" "}
            <em>Writing…</em> and then <em>Done</em>.
          </li>
          <li>
            Press <strong>Open in the editor</strong> under any document to read it and try
            the editor. You can type in it.
          </li>
        </ol>
        <GuideShot
          src="/guide/try.webp"
          width={1100}
          height={620}
          alt="The Try it page: a note says this is a demo and nothing is saved; a short introduction lists the documents of a sample chapter in order; a Try it button."
        />
      </GuideSection>

      <GuideSection heading="What to expect">
        <ul>
          <li>
            The sample is written by a fast, low-cost AI model from its own knowledge
            and Wikipedia; the Wikipedia articles it used are listed at the end, with
            Wikipedia’s own licence. It is a demonstration: no one has checked what
            it wrote.
          </li>
          <li>
            Nothing is kept. When you leave the page the sample is gone. In the editor,{" "}
            <strong>Save</strong> downloads your own copy to your computer, as a file
            that opens and edits itself in a web browser.
          </li>
          <li>
            The number of samples per day is limited. Past the limit, or when the
            service is resting, you get a ready-made sample chapter instead.
          </li>
        </ul>
        <GuideNote>
          <p>
            In your own course, the same kind of help is the course assistant: it works
            on your real pages, with the files you give it, and you keep only the changes
            you want, each in History. See <Link href="/guide/assistant">The assistant and AI credit</Link>.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Then">
        <p>
          When the sample is done, the page offers the next steps: the{" "}
          <Link href="/guide/start">Quick start</Link>, a way to{" "}
          <Link href="/contact">write to us</Link>, and{" "}
          <Link href="/signin">Sign in with GitHub</Link> to make your first course.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
