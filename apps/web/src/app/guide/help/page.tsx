import Link from "next/link";
import { GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Help and contact — Alembic Guide",
  description:
    "How to reach the people who run Alembic, what to include when something isn't working, workshops, and answers to common questions.",
};

const FAQ: Array<{ q: string; a: React.ReactNode }> = [
  {
    q: "Where is my course kept, and who can see it?",
    a: (
      <>
        In your own GitHub account, privately, with every version you saved. Your
        co-authors work on it through Alembic. Only what you publish becomes public: the
        public copy and the course website. Only Private is private; everything else is
        public once completed and published. See{" "}
        <Link href="/guide/files">Private, files and pictures</Link>.
      </>
    ),
  },
  {
    q: "Do I need a GitHub account?",
    a: (
      <>
        Yes, to make a course: you sign in with it, and your course lives in it. To look
        around first, <Link href="/try">Try it</Link> needs no account.
      </>
    ),
  },
  {
    q: "I closed the window before it said “Saved to the course”. Is my work lost?",
    a: (
      <>
        No. It is kept on that device, and goes to the course the next time Alembic is
        open there with a connection. See{" "}
        <Link href="/guide/writing">Writing and saving</Link>.
      </>
    ),
  },
  {
    q: "My page isn’t on the website.",
    a: (
      <>
        Open the Publish page (<strong>Publish…</strong> in the bar). Only pages marked
        completed (and outside Private) go up: the badge beside each page says what Publish will do with it. Mark the page completed, then
        press Publish again. If the page couldn’t be built, it is listed under
        the website’s address; open it to fix it. See{" "}
        <Link href="/guide/publish">Publishing and your website</Link>.
      </>
    ),
  },
  {
    q: "My co-author can’t publish.",
    a: (
      <>
        Only the owner or a deputy publishes. The owner can make a co-author a deputy
        until a chosen date. See <Link href="/guide/together">Working together</Link>.
      </>
    ),
  },
  {
    q: "A page says GitHub is limiting how often Alembic may read this course.",
    a: <>Nothing was changed and nothing is lost. Wait a few minutes and try again.</>,
  },
  {
    q: "Can the AI write my chapters?",
    a: (
      <>
        The course assistant drafts, revises and checks pages when you ask, paid from your
        AI credit. Nothing it changes is saved until you choose Keep changes; what you keep
        is in History, and nothing is published until someone publishes. See <Link href="/guide/assistant">The assistant and AI credit</Link>.
      </>
    ),
  },
  {
    q: "I made a mistake. Can I go back?",
    a: (
      <>
        Yes. Every saved version of a page is kept: open its History from the Page menu
        and press Restore. See <Link href="/guide/history">History, snapshots and restore</Link>.
      </>
    ),
  },
  {
    q: "Can I work without an internet connection?",
    a: (
      <>
        Yes, in the courses kept on your device: read, write and preview, and your changes
        go to the course when you are back online. See{" "}
        <Link href="/guide/offline">Offline and the app</Link>.
      </>
    ),
  },
  {
    q: "Does Alembic check what my course says?",
    a: (
      <>
        No. Alembic saves, keeps and publishes your course; it has no opinion about its
        content. What a course of its type should contain, and the checks the assistant
        runs, come from your course’s type. Publish only keeps the website safe (see{" "}
        <Link href="/guide/publish">Publishing and your website</Link>).
      </>
    ),
  },
];

export default function HelpPage() {
  return (
    <GuidePageShell
      slug="help"
      title="Help and contact"
      lede="Questions, something that isn't working, or interest in a workshop: write to us. The people who run Alembic read every message and reply by email."
    >
      <GuideSection heading="Write to us">
        <p>
          Use the <Link href="/contact">contact form</Link>. Give your name and email,
          choose what it is about (<em>Using Alembic</em>,{" "}
          <em>Something isn’t working</em>, <em>Workshops</em>,{" "}
          <em>Using Alembic at my institution</em> or <em>Something else</em>), write
          your message, and press <strong>Send message</strong>. You see{" "}
          <em>Thank you, your message is on its way.</em> We reply to the email address
          you gave. You don’t need to be signed in.
        </p>
        <p>
          An automated assistant reads each message first, only to sort it and summarise
          it in one line for us; it doesn’t reply or act on what you write. People
          read and answer every message.
        </p>
        <p>
          <Link href="/contact">Write to us →</Link>
        </p>
      </GuideSection>

      <GuideSection heading="When something isn’t working">
        <p>It helps us most if you include:</p>
        <ul>
          <li>the course name, and which page;</li>
          <li>what you pressed, and what you expected;</li>
          <li>the exact words of any message on the page (copy them, or take a picture of the screen).</li>
        </ul>
      </GuideSection>

      <GuideSection heading="Workshops">
        <p>
          Workshops are planned but not yet scheduled. To hear about them,{" "}
          <Link href="/contact">write to us</Link> and choose <em>Workshops</em>.
        </p>
      </GuideSection>

      <GuideSection heading="Common questions">
        <dl className="flex flex-col gap-5">
          {FAQ.map((f) => (
            <div key={f.q} className="flex flex-col gap-1">
              <dt className="font-medium text-ink">{f.q}</dt>
              <dd>{f.a}</dd>
            </div>
          ))}
        </dl>
      </GuideSection>
    </GuidePageShell>
  );
}
