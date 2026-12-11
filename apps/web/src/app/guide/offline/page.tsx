import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Offline and the app — Alembic Guide",
  description:
    "Install Alembic as an app with its own icon, keep courses on this device, write without a connection, and what happens to your changes when you are back online or sign out.",
};

export default function OfflinePage() {
  return (
    <GuidePageShell
      slug="offline"
      title="Offline and the app"
      lede="Alembic keeps the courses you open on your device, so you can read and write them on a train or in a classroom with no connection. Installed as an app, it opens from its own icon, a copper drop, like any other app."
    >
      <GuideSection heading="Install Alembic as an app">
        <p>
          Installing is optional, and works in most browsers. Open the <strong>⋯</strong>{" "}
          menu in a course, or look under the title of your Workspace, and choose{" "}
          <strong>Install as an app</strong>. Some browsers (Firefox on a computer, for
          example) have no way to install a website as an app; there, the same place
          says so instead, and Alembic works the same in the browser. Alembic shows the
          steps for your device:
        </p>
        <ul>
          <li>
            <strong>Chrome or Edge:</strong> the browser asks
            whether to install; agree. If no window opens, open the browser’s menu
            and choose <strong>Install Alembic</strong>.
          </li>
          <li>
            <strong>iPhone or iPad (Safari):</strong> tap the Share button (the square
            with an arrow), choose <strong>Add to Home Screen</strong>, then{" "}
            <strong>Add</strong>. Open Alembic from your Home Screen and sign in.
          </li>
          <li>
            <strong>Mac (Safari):</strong> in Safari’s File menu, choose{" "}
            <strong>Add to Dock</strong>, then <strong>Add</strong>.
          </li>
          <li>
            <strong>Inside another app</strong> (a link opened from email or chat): open
            it in Safari or your browser first; the page says how.
          </li>
        </ul>
        <p>
          After a few days of use, your Workspace offers to install it once; choose{" "}
          <strong>Not now</strong> and it won’t ask again.
        </p>
      </GuideSection>

      <GuideSection heading="Courses kept on this device">
        <p>
          The last five courses you opened are kept on your device by themselves, ready to
          open offline. The <strong>⋯</strong> menu in a course says how much is kept (for
          example <em>On this device: 2 courses, 12 MB of 100 MB</em>) and whether this
          course is <em>Ready to open offline</em>.
        </p>
        <ul>
          <li>
            <strong>Keep on this device</strong> keeps a course for good, even when you
            haven’t opened it lately.
          </li>
          <li>
            <strong>Also keep instructor-only pages</strong> keeps the Private part too
            (it is left out unless you ask).
          </li>
          <li>
            When the space is nearly full, Alembic asks whether to allow more.
          </li>
        </ul>
        <GuideNote>
          <p>
            Some browsers may clear what a website keeps when the device runs short of
            room; a note says so when that applies. Changes not yet in the course are sent
            as soon as you are online.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Working without a connection">
        <p>
          With no connection, the bar shows <strong>Offline</strong>. A kept course opens
          as it was when you last opened it online: you can read, write and preview its
          pages, and download or print them. The editor says{" "}
          <em>Offline: kept on this device</em>.
        </p>
        <p>
          What needs a connection says <em>offline</em>: Needs you, the assistant,
          Publish, Share, History, People, and adding pictures or files. A course not kept
          on the device opens again when you are back online.
        </p>
      </GuideSection>

      <GuideSection heading="Back online">
        <p>
          As soon as you are online, your changes go to the course by themselves, each
          kept as a version as usual. A line says how many pages were saved. If someone
          else changed the same place meanwhile, both versions are kept and you choose in
          Needs you (see <Link href="/guide/history">History, snapshots and restore</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Signing out">
        <p>
          <strong>Sign out</strong> removes the kept courses from this device. If a change
          hasn’t reached the course yet, Alembic first tries to send it, then asks;
          an unsent change stays on the device for you alone, and goes to the course the
          next time you sign in there. Signing out in one window signs you out in all of
          them.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
