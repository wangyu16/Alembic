import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";
import { UNIT, UNITS } from "../_components/course-type";
import { JOB_SIZES } from "@/app/workspace/[packageId]/(studio)/assistant/sizes";

export const metadata = {
  title: "The assistant and AI credit — Alembic Guide",
  description:
    "Ask the course assistant for work on a selection, a page or the whole course; follow it as it works; answer its questions; choose the sources it may read; and how AI credit is paid.",
};

/** The sizes, their words and their holds, as the Assistant panel shows them. */
const SIZES = JOB_SIZES.map((z) => ({ size: z.label, for: z.hint, cost: `${z.usually}; at most ${z.hold}` }));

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
            Check <strong>How big is it?</strong> (it follows your choice of what it works
            on), then press <strong>Start</strong>.
          </li>
        </ol>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[0.95rem]">
            <thead>
              <tr className="border-b border-edge text-ink">
                <th scope="col" className="py-2 pr-4 font-medium">Size</th>
                <th scope="col" className="py-2 pr-4 font-medium">For</th>
                <th scope="col" className="py-2 font-medium">Credit</th>
              </tr>
            </thead>
            <tbody>
              {SIZES.map((s) => (
                <tr key={s.size} className="border-b border-edge-soft align-top">
                  <th scope="row" className="py-2 pr-4 font-medium text-ink">{s.size}</th>
                  <td className="py-2 pr-4">{s.for}</td>
                  <td className="py-2">{s.cost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          <strong>Ready-made tasks</strong>, under the form, are requests your
          course’s type prepares for you, each with what it usually costs: press its{" "}
          <strong>Start</strong>.
        </p>
      </GuideSection>

      <GuideSection heading="While it works">
        <p>
          The panel shows <em>Getting ready…</em>, then <em>Working…</em>, with the credit
          set aside and a line for each step. You can keep writing meanwhile, or close the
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

      <GuideSection heading="What it may read: Sources">
        <p>
          <strong>Sources</strong>, in the <strong>⋯</strong> menu, holds the files, links
          and books you work from: <strong>Add a file</strong>, <strong>Add a link</strong>{" "}
          or <strong>Describe a book</strong>. Sources are never part of the website.
        </p>
        <ul>
          <li>
            A file you add is yours alone until you tick{" "}
            <strong>Share with the course</strong> (after confirming its licence or the
            publisher’s permission allows it).
          </li>
          <li>
            The assistant reads a source only if you tick{" "}
            <strong>The assistant may read it</strong>.
          </li>
          <li>
            <strong>Open</strong> opens it; <strong>Remove</strong> deletes a file for good.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="AI credit">
        <p>
          The assistant runs on credit, and <strong>whoever asks pays</strong>, from their
          own credit. Starting a request sets aside at most the amount its size shows;
          what it doesn’t use comes back when it finishes. The panel always shows how
          much you have.
        </p>
        <p>
          <strong>AI credit</strong>, on your Workspace, shows your balance and every
          recent use and return. The assistant uses AI, which costs real money each time
          it runs; that is what credit pays for. For now, the Alembic team grants credit
          to collaborators, for example through grant support, awards or workshops;
          buying credit is planned for later. Everything else in Alembic is free, with
          or without credit. If a size needs
          more than you have, <strong>Start</strong> waits until you choose a smaller size
          or have more credit.
        </p>
        <GuideNote>
          <p>
            What a good {UNIT} contains, and how the assistant checks it, comes from your
            course’s type, not from Alembic. When the type has a new release,{" "}
            <em>Course checks can be brought up to date</em> appears in Needs you, with
            what the update usually costs. Updating brings the assistant’s records about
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
