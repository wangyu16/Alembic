import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Private, files and pictures — Alembic Guide",
  description:
    "The Private box (pages, exams and files), moving a page into or out of Private, keeping files in folders like a small drive, and the course's pictures and media.",
};

export default function FilesPage() {
  return (
    <GuidePageShell
      slug="files"
      title="Private, files and pictures"
      lede="Only Private is private; everything else is public. This page shows what Private holds, how a page moves in or out of it, and how files and pictures are kept, in folders, like a small drive."
    >
      <GuideSection heading="What Private holds">
        <p>
          <strong>Private</strong>, the highlighted box with a lock in the course list,
          is for the people working on the course only. Nothing in it is ever published,
          put on the website, listed on Discover or copied when someone adapts your
          course. It has three places:
        </p>
        <ul>
          <li>
            <strong>Pages</strong>: private pages Alembic edits, such as notes, plans and
            drafts. Choose the kind, type a title (for example <em>Grading notes</em>) and
            press <strong>✎ New private page</strong>.
          </li>
          <li>
            <strong>Exams</strong>: exams and quizzes, with their answer keys, while you prepare them.
            Type a title and press <strong>✎ New exam page</strong>. To give students a
            past exam to review, add it under This semester → Past exams (public).
          </li>
          <li>
            <strong>Files</strong>: any other file, in folders: textbooks, articles, your
            own documents. They are only downloaded, never shown in the browser, and the
            assistant can read them (see below).
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Moving a page into Private">
        <p>
          On an open page, press its status (<strong>Draft</strong> or{" "}
          <strong>Completed</strong>) and choose <strong>Move to Private…</strong>. Anyone
          who may edit the page can. A page then shows:
        </p>
        <ul>
          <li>
            If it is on the website now: <strong>Take it off the website now</strong>{" "}
            (owner or deputy; ticked for you) removes only this page from the public copy
            at once. Otherwise it leaves at the next Publish.
          </li>
          <li>
            Which pages link to it, and <strong>Pictures only this page uses</strong>, to
            move into Private with it.
          </li>
        </ul>
        <p>
          Press <strong>Move to Private</strong>. Links to it from other private pages
          follow it. The pages your course type expects in every course can’t move into
          Private: keep such a page a draft while you work on it, as drafts are never
          published.
        </p>
      </GuideSection>

      <GuideSection heading="Moving a page out of Private">
        <p>
          Only the owner or deputy can, because it becomes public. On a private page,
          press <strong>Move out of Private…</strong> and choose{" "}
          <strong>Where it goes</strong>: back where it was, a course page (listed under
          Course), or This semester (switched off until you switch it on). It arrives as a
          draft: it is published only once someone marks it completed, and the Publish
          dialog marks it <em>came out of Private</em>. Press{" "}
          <strong>Move out of Private</strong>.
        </p>
      </GuideSection>

      <GuideSection heading="Files: a small drive">
        <p>
          <strong>Private → Files</strong>, <strong>Pictures & media</strong> and the
          files of <strong>This semester</strong> all work the same way. Each says{" "}
          <strong>Public</strong> or <strong>Private</strong> beside its folder path, every
          time.
        </p>
        <ul>
          <li>
            <strong>Add files</strong>, or drop files from your computer on the list or on
            a folder; several at once. The size limit is shown; a file too large or of the
            wrong kind is refused with the reason.
          </li>
          <li>
            <strong>New folder</strong>, and folders inside folders. Click a folder to open
            it; the path at the top goes back up. A new folder stays on this device until
            you put a file in it.
          </li>
          <li>
            Tick files or folders (or <strong>Select all</strong>) for the bar of actions:{" "}
            <strong>Move to…</strong>, <strong>Rename</strong>,{" "}
            <strong>Download</strong> (several: <strong>Download as zip</strong>) and{" "}
            <strong>Delete</strong>. With a mouse you can also drag them onto a folder.
          </li>
          <li>
            Pages that link to a moved or renamed file are updated in the same change. A
            file a page uses can’t be deleted until it is taken out of the page.
          </li>
          <li>
            <strong>Delete</strong> asks first. Every version is kept: History’s line for
            it has <strong>Bring them back</strong> (see{" "}
            <Link href="/guide/history">History, snapshots and restore</Link>).
          </li>
          <li>
            Sort by name, date or size; the filter box finds names (and pictures’
            descriptions) in every folder.
          </li>
        </ul>
        <GuideNote>
          <p>
            <strong>Between Private and a public place</strong>, a file moves only with{" "}
            <strong>Move to…</strong>, never by dragging, and Alembic asks first, naming
            what <em>will become public</em> or <em>will become private</em>. A file a
            public page uses can’t move into Private.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="More on private files">
        <ul>
          <li>
            Each file has <strong>Versions</strong> (its earlier versions) and{" "}
            <strong>Replace</strong> (a new version under the same name).{" "}
            <strong>Deleted files</strong> lists what was deleted; open one and{" "}
            <strong>Restore</strong> it.
          </li>
          <li>
            The <strong>Assistant…</strong> menu on a file or folder offers your course
            type’s tasks, such as <strong>Use as a source</strong>: the assistant then
            checks facts against it, and it shows a <strong>Source</strong> mark (a folder
            counts for every file in it).
          </li>
          <li>
            Each file may be up to 25 MB unless the box says otherwise. Private files are
            not handed to your computer with the course, and not kept on your device for
            working offline.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Pictures & media">
        <p>
          <strong>Pictures & media</strong> in the course list holds the pictures your
          pages show (PNG, JPEG, GIF, WebP, SVG; up to 4 MB each), in folders. It is{" "}
          <strong>Public</strong>: anyone can download them once the course is published.
          Moving or renaming a picture updates the pages that show it.
        </p>
        <ul>
          <li>
            <strong>Describe it</strong>: what it shows, its subject and topic, source,
            credit and licence, so it can be found by what it is about.
          </li>
          <li>
            <strong>Where it is used</strong> lists its pages. A picture no page shows can
            be removed.
          </li>
          <li>
            A picture added to a private page is kept with Private instead, under{" "}
            <strong>Pictures of private pages</strong>, and is never published.
          </li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
