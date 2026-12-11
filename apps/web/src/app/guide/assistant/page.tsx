import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";
import { CONVERSATION_DEFAULT_BUDGET, DEFAULT_JOB_CEILING, DEFAULT_JOB_MINUTES, MIN_JOB_CREDITS } from "@alembic/package-ops";
import { WHOLE_COURSE_REMINDER } from "../../workspace/[packageId]/(studio)/assistant/reminder";

export const metadata = {
  title: "The assistant and AI credit — Alembic Guide",
  description:
    "Talk with the course assistant: watch its steps, follow up, stop it, keep or discard its changes, undo them in History; ready-made tasks and long tasks in the background; your private files as its sources; and how AI credit is paid.",
};

export default function AssistantPage() {
  return (
    <GuidePageShell
      slug="assistant"
      title="The assistant and AI credit"
      lede="The course assistant works with you in a conversation: you ask, it shows each step as it works, and nothing it changes is saved until you choose Keep changes. Only you see your conversations."
    >
      <GuideSection heading="Start a conversation">
        <ol>
          <li>
            Press <strong>Assistant</strong>, the sparkle in the bar (<kbd>Ctrl</kbd>+<kbd>J</kbd>,{" "}
            <kbd>⌘</kbd>+<kbd>J</kbd>). It opens beside the page; <strong>Pin beside</strong>{" "}
            keeps it there. While it gets ready it says so; nothing is charged until you
            send a message.
          </li>
          <li>
            Write what you want in your own words, as you would to a colleague. Selected
            text in the page goes with it (<strong>Leave out</strong> drops it).
          </li>
          <li>
            <strong>Working on</strong> says what you are looking at:{" "}
            <strong>This page</strong> or <strong>Whole course</strong>; click it to
            switch. The assistant can always work on the whole course; this only tells it
            where you are.
          </li>
          <li>Press <strong>Send</strong> (the arrow).</li>
        </ol>
      </GuideSection>

      <GuideSection heading="While it works">
        <ul>
          <li>
            Its reply appears as it is written, with a line for each step (for example{" "}
            <em>Reading</em> or <em>Editing</em> a page, or{" "}
            <em>Running the course type’s check</em>).
          </li>
          <li>
            <strong>Stop</strong> (the square) stops the reply; the conversation stays
            open, and what it changed so far stays in the list, not saved.
          </li>
          <li>
            Write a follow-up at any time: it is sent when the reply ends, in the same
            conversation, so the assistant remembers what you said.
          </li>
          <li>
            When it needs a decision it asks you right there: choose an answer (a
            suggested one is marked) or answer in your own words.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Keep changes, Leave out, Discard">
        <p>
          What the assistant changes collects in a list under the conversation:{" "}
          <em>3 files changed · not saved yet</em>. Open a file to see{" "}
          <strong>Changes</strong>, <strong>Before</strong> and <strong>After</strong>;
          private files are marked <em>Instructors only</em>.
        </p>
        <ul>
          <li>
            <strong>Keep changes</strong> saves them all to the course, as one entry in
            History, checked like anyone’s edit. Nothing is published until someone
            publishes.
          </li>
          <li>
            <strong>Leave this file out</strong> drops one file; the assistant is told, so
            it doesn’t do it again.
          </li>
          <li>
            <strong>Discard</strong> drops them all (it asks first); the conversation goes
            on.
          </li>
          <li>
            Changed your mind after keeping? <strong>Undo in History</strong> (or{" "}
            <strong>Undo this assistant change</strong> in History) puts every page it
            saved back as it was before; a later edit by someone else stays beside it.
          </li>
        </ul>
        <p>
          The assistant never changes the shape of the course by itself. Adding,
          renaming, moving or removing {UNITS}, a new licence, or marking pages completed
          are <strong>proposed course changes</strong>: Keep sends them to the owner or
          deputy, who answers in Needs you with <strong>Approve</strong> or{" "}
          <strong>Decline</strong>. It never publishes and never moves anything out of
          Private.
        </p>
      </GuideSection>

      <GuideSection heading="Ending and going on later">
        <ul>
          <li>
            A conversation stays ready while the panel is open, and 10 minutes after your
            last message; <strong>End conversation</strong> ends it at once.
          </li>
          <li>
            Changes not kept when it ends wait in <strong>Needs you</strong> for 7 days as{" "}
            <em>Unsaved changes from the assistant</em>, with <strong>Keep changes</strong>,{" "}
            <strong>Look at them</strong> and <strong>Discard</strong>.
          </li>
          <li>
            <strong>Your earlier conversations (only you see them)</strong>:{" "}
            <strong>Read</strong> one, or <strong>Continue</strong> it: a new conversation
            starts from a summary of it.
          </li>
          <li>
            Only you see your conversations, never the owner or your co-authors. They see
            the changes you kept, in History, as <em>the assistant, for</em> you.
          </li>
          <li>
            The assistant works on one conversation at a time. If it is busy, the panel
            says so; write your request now and it is sent when it is free, with nothing
            charged while you wait.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Ready-made tasks and long tasks">
        <p>
          Under <strong>Ready-made tasks and earlier work</strong> in the panel:
        </p>
        <ul>
          <li>
            <strong>Ready-made tasks</strong> are requests your course’s type prepares:
            press its <strong>Start</strong>. Some run on one {UNIT} or on the whole
            course; on the whole course it first says: <em>{WHOLE_COURSE_REMINDER}</em>
          </li>
          <li>
            <strong>A long task in the background instead</strong>: write the request
            under <strong>What should the assistant do?</strong> and press{" "}
            <strong>Start</strong>. It works on its own and saves as it goes (no Keep); you
            see what it did there and in each page’s History. <strong>Stop</strong> ends
            it, and what it already saved stays.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="What it may read: your private files">
        <p>
          The files you work from (PDFs, notes, data) go in{" "}
          <strong>Private → Files</strong>, in folders you choose. They are never
          published; the assistant reads them as references and never changes them. When
          your course type offers it, a file or folder’s <strong>Assistant…</strong> menu
          has <strong>Use as a source</strong>, and it shows a <strong>Source</strong>{" "}
          mark. See <Link href="/guide/files">Private, files and pictures</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="AI credit">
        <p>
          The assistant runs on credit, and <strong>whoever asks pays</strong>, from their
          own credit. <strong>You pay only for what it uses.</strong>
        </p>
        <ul>
          <li>
            Each reply shows what it used: <em>This reply: 4.6 credits · this
            conversation: 9.1 of {CONVERSATION_DEFAULT_BUDGET} credits</em>.
          </li>
          <li>
            A conversation has a budget, {CONVERSATION_DEFAULT_BUDGET} credits at first
            (less when you have less free). That much of your balance is{" "}
            <strong>set aside</strong> while it runs, and what it doesn’t use comes back
            when it ends. When the budget is reached, <strong>Raise to …</strong> gives it
            more, or <strong>End</strong>.
          </li>
          <li>
            <strong>More careful</strong> switches to a stronger AI model from your next
            message on: slower, and each reply costs more.
          </li>
          <li>
            A stopped reply costs only what was written before the Stop.
          </li>
          <li>
            A ready-made task or a background task sets aside up to the largest single job
            the Alembic team allows ({DEFAULT_JOB_CEILING} credits unless it sets another),
            runs at most {DEFAULT_JOB_MINUTES} minutes unless it sets another, and also
            costs only what it uses.
          </li>
        </ul>
        <p>
          <strong>AI credit</strong>, on your Workspace, shows your balance and every
          recent use and return. The assistant uses AI, which costs real money each time
          it runs; that is what credit pays for. For now, the Alembic team grants credit to
          collaborators, for example through grant support, awards or workshops; buying
          credit is planned for later. Everything else in Alembic is free. With less than{" "}
          {MIN_JOB_CREDITS} credits free, nothing starts until you have more.
        </p>
        <GuideNote>
          <p>
            What a good {UNIT} contains, and how the assistant checks it, comes from your
            course’s type, not from Alembic. When the type has a new release,{" "}
            <em>Course checks can be brought up to date</em> appears in Needs you. It’s
            optional and uses credits; with <strong>Not now</strong> the assistant keeps
            helping as it does today.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="When it can't start">
        <ul>
          <li>Only people who write in the course can ask the assistant.</li>
          <li>
            While the course is on its owner’s computer (see{" "}
            <Link href="/guide/computer">Working on your computer</Link>), the assistant
            waits; nothing is started or charged.
          </li>
          <li>The assistant, like Needs you and Publish, needs a connection.</li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
