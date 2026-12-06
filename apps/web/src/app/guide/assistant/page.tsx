import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";
import { DEFAULT_JOB_CEILING, DEFAULT_JOB_MINUTES, MIN_JOB_CREDITS } from "@alembic/package-ops";
import { WHOLE_COURSE_REMINDER } from "../../workspace/[packageId]/(studio)/assistant/reminder";

export const metadata = {
  title: "The assistant and AI credit — Alembic Guide",
  description:
    "Ask the course assistant for work on a selection, a page or the whole course; follow it as it works; answer its questions; choose the sources it may read; and how AI credit is paid.",
};

export default function AssistantPage() {
  return (
    <GuidePageShell
      slug="assistant"
      title="The assistant and AI credit"
      lede="The course assistant does work you ask for in your course: drafting, revising, checking, filling gaps. Everything it changes is saved like anyone's edit, kept in History, and nothing is published until someone publishes."
    >
      <GuideSection heading="Ask for work">
        <ol>
          <li>
            Press <strong>Assistant</strong>, the sparkle in the bar (<kbd>Ctrl</kbd>+<kbd>J</kbd>,{" "}
            <kbd>⌘</kbd>+<kbd>J</kbd>). It opens beside the page. On the overview,{" "}
            <strong>Ask about the whole course</strong> opens it for the whole course.
          </li>
          <li>
            Under <strong>What should the assistant do?</strong>, write the request in
            your own words, as you would to a colleague.
          </li>
          <li>
            Check <strong>Works on</strong>: <strong>This selection</strong> (when you
            selected text first), <strong>This page</strong>, or{" "}
            <strong>Whole course</strong>. If your request sounds bigger than the choice,
            it says so and offers to widen it; it never widens on its own.
          </li>
          <li>
            Read the line above <strong>Start</strong>:{" "}
            <em>You pay only for what it uses, up to N credits; you can stop it at any
            time.</em> Then press <strong>Start</strong>.
          </li>
        </ol>
        <p>
          <strong>Ready-made tasks</strong>, under the form, are requests your
          course’s type prepares for you: press its <strong>Start</strong>. They are paid
          the same way as anything you ask.
        </p>
        <p>
          Some tasks can run on <strong>one {UNIT}</strong> or on{" "}
          <strong>the whole course</strong>: pick which under the task, and choose the{" "}
          {UNIT} from the list. Opened from a {UNIT}’s page, that {UNIT} is already
          picked. When you start such a task on the whole course, it first tells you:{" "}
          <em>{WHOLE_COURSE_REMINDER}</em> Press <strong>Start</strong> to go on, or{" "}
          <strong>Cancel</strong> to pick one {UNIT} instead.
        </p>
      </GuideSection>

      <GuideSection heading="While it works">
        <p>
          The panel shows <em>Getting ready…</em>, then <em>Working…</em>, with the credit
          used so far, the most it may use and how long it may run, and a line for each step.
          A longer task adds to its <strong>Progress</strong> list as it goes (for example{" "}
          <em>{UNIT.charAt(0).toUpperCase() + UNIT.slice(1)} 5 Gases: checked</em>); the list grows while you watch, and stays
          with the finished task. You can keep writing meanwhile, or close the
          panel: the work goes on. If the assistant is busy, it says{" "}
          <em>Waiting its turn…</em>; nothing is spent while it waits.
        </p>
        <p>
          <strong>Stop</strong> ends it: what it already saved stays, and nothing else is
          changed. When it finishes you see <em>Finished</em> (or <em>Didn’t
          finish</em>), the credit used, how many changes it saved, and its report. Earlier
          requests are listed under <strong>Earlier</strong>.
        </p>
        <p>
          Its changes arrive in the open page like a co-author’s. Each page’s
          History shows them as <em>the assistant, for</em> you, so you can compare or
          restore (see <Link href="/guide/history">History, snapshots and restore</Link>).
          A completed page it changed goes to the website only at the next Publish.
        </p>
      </GuideSection>

      <GuideSection heading="Its questions and proposals">
        <p>
          When the assistant needs a decision, it asks in <strong>Needs you</strong>:
          choose an answer (a suggested one is marked), add your own words if you like,
          and press <strong>Send answers</strong>. Questions you leave empty stay open;
          it reads your answers the next time it works on the course.
        </p>
        <p>
          It never changes the shape of the course by itself. Adding, renaming, moving or
          removing {UNITS}, changing the licence, or marking pages completed come as
          proposals in Needs you, which the owner or deputy answers with{" "}
          <strong>Approve</strong> or <strong>Decline</strong> (a licence change only the owner).
        </p>
      </GuideSection>

      <GuideSection heading="What it may read: your private files">
        <p>
          The files you work from (PDFs, pictures, notes, data) go in the course overview’s{" "}
          <strong>Private</strong> tab, under <strong>Files</strong>, in folders you choose. They
          are kept with the course for the people working on it and are never part of the
          website; the assistant reads them as references and never changes them.
        </p>
        <ul>
          <li>
            When the course type offers it, a file or a whole folder has a button such as{" "}
            <strong>Use as a source</strong>: the course type then checks facts against it, and
            it shows a <strong>Source</strong> mark (a folder counts for every file in it, now
            and later).
          </li>
          <li>
            The old <strong>Sources</strong> page is gone: if you still had files, links or books
            there, it offers <strong>Move my sources to Private → Files</strong>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="AI credit">
        <p>
          The assistant runs on credit, and <strong>whoever asks pays</strong>, from their
          own credit. One rule covers everything the assistant does for you (a request, a
          ready-made task, combining updates, a conversation):
        </p>
        <ul>
          <li>
            <strong>You pay only for what it uses.</strong> Starting sets aside up to N
            credits; what it doesn’t use comes back when it finishes.
          </li>
          <li>
            <strong>N is the same for every request:</strong> the largest single job the
            Alembic team allows ({DEFAULT_JOB_CEILING} credits unless it sets another), or the credit
            you have free when that is less. The line above <strong>Start</strong> always
            says what N is for you.
          </li>
          <li>
            <strong>You can stop it at any time:</strong> <strong>Stop</strong> ends it,
            what it already saved stays, and you pay only for the work done until then.
          </li>
          <li>
            <strong>One job runs at most a set time:</strong> the longest single job the
            Alembic team allows ({DEFAULT_JOB_MINUTES} minutes unless it sets another). A job still
            working then is stopped, and what it already saved stays. A conversation keeps
            its own limits, never longer than that.
          </li>
          <li>
            <strong>What a finished job shows is what it used:</strong> the credit the
            assistant’s AI calls were measured at, however the job ended (finished,
            stopped, or past its time).
          </li>
        </ul>
        <p>
          <strong>AI credit</strong>, on your Workspace, shows your balance and every
          recent use and return. The assistant uses AI, which costs real money each time
          it runs; that is what credit pays for. For now, the Alembic team grants credit
          to collaborators, for example through grant support, awards or workshops;
          buying credit is planned for later. Everything else in Alembic is free, with
          or without credit. With less than {MIN_JOB_CREDITS} credits free,{" "}
          <strong>Start</strong> waits until you have more.
        </p>
        <GuideNote>
          <p>
            What a good {UNIT} contains, and how the assistant checks it, comes from your
            course’s type, not from Alembic. When the type has a new release,{" "}
            <em>Course checks can be brought up to date</em> appears in Needs you, with
            the same line about its cost. Updating brings the assistant’s records about
            your course, and its plans, to the new version, so its checks read the course
            the way the new version expects; your pages’ text stays as it is. It’s
            optional: it uses credits because the assistant does the work, and with{" "}
            <strong>Not now</strong> the assistant keeps helping as it does today.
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
