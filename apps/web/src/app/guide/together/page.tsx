import Link from "next/link";
import { GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Working together — Alembic Guide",
  description:
    "Owner, deputy and co-author: what each can do. Inviting a co-author, naming a deputy, leaving a course, writing in the same page, Needs you, and its emails and notifications.",
};

const ROLES: Array<{ role: string; can: string; cannot: string }> = [
  {
    role: "Owner",
    can: "Everything: writes every page, adds, renames, moves and removes chapters, marks pages completed or back to draft, takes pages off the website and brings them back, changes Settings and the licence, moves pages out of Private, changes This semester, publishes (the first Publish is always the owner's), approves the assistant's course changes, invites and removes people, names a deputy, hands the course to their computer, archives it.",
    cannot: "—",
  },
  {
    role: "Deputy",
    can: "A co-author the owner trusts with more, until a date the owner chooses (at most six months ahead): adds, renames, moves and removes chapters, takes pages off the website and brings them back, changes Settings, moves pages out of Private, changes This semester, publishes, approves the assistant's course changes, decides suggestions and updates from other courses.",
    cannot: "Invite or remove people, name a deputy, change the licence, publish the very first time.",
  },
  {
    role: "Co-author",
    can: "Writes every page of every chapter and in Private, marks pages completed or back to draft, moves pages into Private, restores earlier versions, saves snapshots, talks with the assistant (paid from their own credit). Sees the Publish page and Settings.",
    cannot: "Add, rename, move or remove chapters, take pages off the website, change Settings or This semester, move pages out of Private, publish, or approve course changes.",
  },
];

export default function TogetherPage() {
  return (
    <GuidePageShell
      slug="together"
      title="Working together"
      lede="A course can have several people. The owner decides who works on it; everyone writes and marks pages completed; the owner, or a deputy, publishes. Needs you gathers what is waiting for someone’s decision."
    >
      <GuideSection heading="Who can do what">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[0.95rem]">
            <thead>
              <tr className="border-b border-edge text-ink">
                <th scope="col" className="py-2 pr-4 font-medium">Role</th>
                <th scope="col" className="py-2 pr-4 font-medium">Can</th>
                <th scope="col" className="py-2 font-medium">Can’t</th>
              </tr>
            </thead>
            <tbody>
              {ROLES.map((r) => (
                <tr key={r.role} className="border-b border-edge-soft align-top">
                  <th scope="row" className="py-2 pr-4 font-medium text-ink">{r.role}</th>
                  <td className="py-2 pr-4">{r.can}</td>
                  <td className="py-2">{r.cannot}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The person who creates a course is its owner. The line under the course title
          on the course home always says which role you have there.
        </p>
      </GuideSection>

      <GuideSection heading="Inviting a co-author">
        <p>Only the owner invites. Open the <strong>⋯</strong> menu and choose <strong>People</strong> (it is also beside the course on your Workspace), then:</p>
        <ol>
          <li>
            Under <strong>Invite a co-author</strong>, type their{" "}
            <strong>GitHub user name</strong> (the short name on their GitHub profile,
            for example <em>octocat</em>).
          </li>
          <li>
            Press <strong>Invite as co-author</strong>. A box shows an invitation link.
            Press <strong>Copy</strong> and send the link to them by email or chat. The
            link is shown only once. Sometimes the box says <em>We emailed it to them
            too.</em>
          </li>
        </ol>
        <p>
          The link works for 14 days. Until it is used, the invitation is listed under{" "}
          <strong>Waiting to be accepted</strong>, where <strong>Cancel</strong>{" "}
          withdraws it.
        </p>
      </GuideSection>

      <GuideSection heading="Accepting an invitation">
        <p>
          Open the link (it also arrives by email when Alembic knows their address). It
          says <em>You’re invited to work on a course</em>. Sign in with the GitHub
          account the invitation was made for, then press{" "}
          <strong>Join the course</strong>. The course is now in your Workspace. If the
          page says the invitation can’t be used, it has expired, been used, been
          cancelled, or was made for another GitHub account: ask the owner for a new one.
        </p>
      </GuideSection>

      <GuideSection heading="Naming a deputy, removing, leaving">
        <ul>
          <li>
            <strong>Make deputy</strong>: on the People page, next to a co-author, choose
            the last day and press <strong>Make deputy</strong>. Useful while you are
            away. <strong>End deputy</strong> stops it early.
          </li>
          <li>
            <strong>Remove</strong>: the owner takes someone off the course.
          </li>
          <li>
            <strong>Leave this course</strong>: a co-author or deputy takes themselves off.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Writing in the same document">
        <p>
          When someone else has the same page open, a line at the top says{" "}
          <em>Also here:</em> with their name. Their saved changes appear in your editor
          as you work, with a brief highlight. Changes to different paragraphs are
          combined; if you both change the same paragraph, both versions are kept and you
          choose in Needs you. Details are in{" "}
          <Link href="/guide/writing">Writing and saving</Link>.
        </p>
        <p>
          When anyone edits a completed page, the change goes public at the next
          Publish, unless the owner or deputy has turned on Settings → Editing, which
          returns an edited completed page to draft. Your conversations with the
          assistant are yours alone: the others see only the changes you keep.
        </p>
      </GuideSection>

      <GuideSection heading="Needs you">
        <p>
          <strong>Needs you</strong>, the bell in the bar, opens what is waiting for a person’s
          decision in this course; the number beside it says how many. It opens beside the
          page (pin it to keep it there), or as a page of its own from your Workspace.
          Items are grouped by chapter, each with its buttons, so most take one click:
        </p>
        <ul>
          <li>
            <strong>Two versions of a page</strong> that met: choose one (see{" "}
            <Link href="/guide/history">History, snapshots and restore</Link>).
          </li>
          <li>
            <strong>Questions from the assistant</strong>, course changes it proposes
            (<strong>Approve</strong> or <strong>Decline</strong>), and{" "}
            <strong>Unsaved changes from the assistant</strong> left when a conversation
            ended (<strong>Keep changes</strong> or <strong>Discard</strong>; only for
            the person who had the conversation); see{" "}
            <Link href="/guide/assistant">The assistant and AI credit</Link>.
          </li>
          <li>
            <strong>Changed outside Alembic</strong>: a page changed on GitHub (see{" "}
            <Link href="/guide/github">Changes made on GitHub</Link>).
          </li>
          <li>
            Pages back from your computer, ready for your review (see{" "}
            <Link href="/guide/computer">Working on your computer</Link>).
          </li>
          <li>
            <strong>Suggestion</strong> and <strong>Update available</strong>: changes
            from courses adapted from yours, or from the course you adapted (see{" "}
            <Link href="/guide/sharing">Discover, sharing and adapting</Link>).
          </li>
          <li>
            <strong>Course checks can be brought up to date</strong>: the assistant has a
            newer version of its course checks; updating brings its records about the
            course to that version and leaves your text as it is. Optional, and it uses
            credits (the assistant does the work): <strong>Start the update</strong> or{" "}
            <strong>Not now</strong>.
          </li>
        </ul>
        <p>
          Items only the owner or deputy can decide show{" "}
          <em>Waiting for the course owner</em> to everyone else. Most of the time it says{" "}
          <em>Nothing needs you right now.</em>
        </p>
      </GuideSection>

      <GuideSection heading="Emails and notifications">
        <p>
          You don’t have to check. On your Workspace, <strong>Settings</strong>{" "}
          chooses the <strong>Needs-you email</strong>: <strong>Weekly (Mondays)</strong>,{" "}
          <strong>Daily</strong> (only on days when something needs you) or{" "}
          <strong>Off</strong>. A <em>Please confirm</em> item can be answered from the
          email in one click.
        </p>
        <p>
          <strong>Tell me on this device when something needs me</strong> adds a short
          notification on that computer or phone: at most one a course each hour, none
          between 9 pm and 7 am, and it says only which course and what kind of thing,
          never what it says. On an iPhone or iPad, first install Alembic as an app (see{" "}
          <Link href="/guide/offline">Offline and the app</Link>) and turn it on there.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
