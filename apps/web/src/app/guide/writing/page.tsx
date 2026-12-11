import Link from "next/link";
import { GuidePageShell, GuideSection, GuideShot } from "../_components/guide-page-shell";
import { LabelList, sectionDocs, unitDocs } from "../_components/course-type";

export const metadata = {
  title: "Writing and saving — Alembic Guide",
  description:
    "The document editor and its views, the words that tell you where your text is, when it is saved to the course with every version kept, and what you see when someone else is in the same page.",
};

const STATUS: Array<{ says: string; means: string }> = [
  { says: "Saved on this device", means: "You are typing. Every change is already kept on this device; it goes to the course shortly." },
  { says: "Saving…", means: "Your text is on its way to the course." },
  { says: "Saved to the course", means: "The course has your text, kept as a new version. Everyone else who opens the page sees it. The Page menu says at what time." },
  { says: "Offline: kept on this device", means: "There is no connection. Keep working; your text goes to the course when you are back online." },
  { says: "Not saved yet: kept on this device, trying again", means: "The course couldn't be reached just now. Keep working; Alembic tries again every 30 seconds." },
  { says: "Not saved to the course", means: "The course refused the change; the Page menu gives the reason (for example, a file only the owner or deputy may change). Your text stays on this device; nothing is lost." },
];

export default function WritingPage() {
  return (
    <GuidePageShell
      slug="writing"
      title="Writing and saving"
      lede="Every document of a chapter opens in the same editor. You type; Alembic keeps every change on your device at once and saves it to the course shortly after, keeping every version. This page explains the editor, and exactly when your words reach the course."
    >
      <GuideSection heading="Opening a page">
        <p>
          Click one of a chapter’s documents in the course list, for example{" "}
          <strong>{unitDocs[0]?.label}</strong>, or find it with <strong>Go to…</strong>{" "}
          (<kbd>Ctrl</kbd>+<kbd>K</kbd>, <kbd>⌘</kbd>+<kbd>K</kbd>). The bar at the top
          shows where the page is in the course, then the page’s own controls:
        </p>
        <ul>
          <li>
            its status, <strong>Draft</strong> or <strong>Completed</strong> (see{" "}
            <Link href="/guide/publish">Publishing and your website</Link>);
          </li>
          <li>
            <strong>Beside</strong> (the two-panel button): a related page, such as its
            plan, shown next to it;
          </li>
          <li>
            <strong>Share…</strong>: an address for a figure or a section (see{" "}
            <Link href="/guide/sharing">Discover, sharing and adapting</Link>). It shows
            only on a page that has a picture or a section heading (a line starting with{" "}
            <code>##</code>), and not on a phone;
          </li>
          <li>
            the <strong>Page</strong> menu: when the page was last saved,{" "}
            <strong>History</strong>, <strong>Present</strong> (slides),{" "}
            <strong>Print</strong> (printable documents) and <strong>Download</strong>.
          </li>
        </ul>
        <GuideShot
          src="/guide/doc-study.webp"
          width={1100}
          height={600}
          alt="A page open in the editor, in Split view: the bar with the page's place in the course, its status, Beside and the Page menu; the editor's own bar with Editor, Split and Preview and the saving words; the text on the left and the finished page on the right."
        />
      </GuideSection>

      <GuideSection heading="The three views">
        <ul>
          <li>
            <strong>Editor</strong>: only your text, at full width.
          </li>
          <li>
            <strong>Split</strong>: your text on the left, the finished page on the
            right. <strong>Sync scroll</strong> keeps the two sides together as you move.
          </li>
          <li>
            <strong>Preview</strong>: only the finished page, as students will see it.
          </li>
        </ul>
        <p>
          <kbd>Ctrl</kbd>+<kbd>\</kbd> (<kbd>⌘</kbd>+<kbd>\</kbd> on a Mac) switches
          between them; Alembic remembers your choice. <strong>Theme</strong> and{" "}
          <strong>Width</strong> change how this document looks. Slides have their own
          settings in the same place: <strong>Theme</strong>, <strong>Ratio</strong>,{" "}
          <strong>Slide numbers</strong>, <strong>Progress bar</strong>,{" "}
          <strong>Section numbers</strong>, and <strong>Issues</strong>, which lists
          problems found in the deck, such as a slide with too much on it.
        </p>
        <p>
          <strong>Document settings</strong>, the folded line at the top of the text,
          holds the document’s settings: its title, and for slides the theme and
          shape. Open it to change the <code>title:</code> if you like; leave the other
          lines as they are. What to write below them is on{" "}
          <Link href="/guide/formats">Writing formats</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="Where your words are">
        <p>
          The editor’s bar, beside <strong>Save now</strong>, always says where your
          latest words are:
        </p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[0.95rem]">
            <thead>
              <tr className="border-b border-edge text-ink">
                <th scope="col" className="py-2 pr-4 font-medium">It says</th>
                <th scope="col" className="py-2 font-medium">What it means</th>
              </tr>
            </thead>
            <tbody>
              {STATUS.map((s) => (
                <tr key={s.says} className="border-b border-edge-soft align-top">
                  <td className="py-2 pr-4 italic text-ink">{s.says}</td>
                  <td className="py-2">{s.means}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </GuideSection>

      <GuideSection heading="When your words are saved to the course">
        <ul>
          <li>30 seconds after you stop typing.</li>
          <li>
            At most 2 minutes after you start, if you keep typing without a pause.
          </li>
          <li>
            At once when you press <strong>Save now</strong> or <kbd>Ctrl</kbd>+
            <kbd>S</kbd> (<kbd>⌘</kbd>+<kbd>S</kbd>).
          </li>
          <li>
            At once when you leave the page: opening another page, switching to another
            tab, or closing the window; and as soon as you are back online.
          </li>
        </ul>
        <p>
          Each save to the course is kept as a version of the page, with your name and
          the time, in your GitHub account. Nothing you saved is ever overwritten; see{" "}
          <Link href="/guide/history">History, snapshots and restore</Link>.
        </p>
        <p>
          If you try to close the tab before your words are in the course, the browser
          asks whether you really want to leave. Choose to stay, wait for{" "}
          <em>Saved to the course</em>, then close.
        </p>
      </GuideSection>

      <GuideSection heading="Nothing you type is lost">
        <p>
          Every change is kept on your device the moment you make it. If the connection
          drops, or you close the window before your words reach the course, they wait
          on this device, and go to the course the next time Alembic is open there with
          a connection. With courses kept on this device you can even open and edit
          pages with no connection at all; see{" "}
          <Link href="/guide/offline">Offline and the app</Link>.
        </p>
      </GuideSection>

      <GuideSection heading="When someone else is in the same page">
        <p>
          When a co-author has the same page open, a line at the top says{" "}
          <em>Also here:</em> and their name. When they save, their changes appear in
          your editor as you work, with a brief highlight; your cursor and your own
          unsaved typing stay where they are. The same happens with assistant changes you
          keep, and with changes made on GitHub.
        </p>
        <p>
          If you both changed the part you are editing, a note says so:{" "}
          <em>
            Someone else also changed the part you are editing. Your text stays here; when
            it is saved, the two are combined, or both are kept and Needs you asks which to
            keep.
          </em>{" "}
          Alembic never throws either away. When both are kept, one version is what the
          page shows; the other waits in <strong>Needs you</strong> as{" "}
          <em>Two versions of “…”</em>, where you can see the two side by side and choose{" "}
          <strong>Use the other version</strong> or <strong>Keep it as it is</strong>.
        </p>
        <p>
          {sectionDocs.length ? (
            <>
              In the <LabelList labels={sectionDocs.map((d) => d.label.toLowerCase())} />,
              changes to different sections (each starts with a <code>##</code> heading),
              and to different paragraphs of one section, are combined. Only when two
              people change the same paragraph, list or table are both versions kept, for
              you to choose in Needs you. In the other documents the whole document is one
              place, so agree who is writing which.
            </>
          ) : (
            <>The whole document is one place, so agree who is writing which.</>
          )}
        </p>
      </GuideSection>

      <GuideSection heading="Pictures">
        <p>
          Add a picture of your own from the editor (up to 4 MB; adding one needs a
          connection). It is kept with the course in{" "}
          <strong>Pictures & media</strong>, where you can describe it (see{" "}
          <Link href="/guide/files">Private, files and pictures</Link>). A picture added
          to a private page is kept in Private too, so it is never published. A
          picture already on the web can be shown by its address:{" "}
          <code>![A short description](https://…/picture.png)</code>. Always write the
          description; it is read aloud to students who can’t see the picture.
        </p>
      </GuideSection>

      <GuideSection heading="Keys worth knowing">
        <ul>
          <li><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>: Go to a page or a section.</li>
          <li><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>J</kbd>: open or close the assistant.</li>
          <li><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>.</kbd>: Focus, only the page.</li>
          <li><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>S</kbd>: save now.</li>
          <li><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>\</kbd>: Editor, Split or Preview.</li>
          <li><kbd>Esc</kbd>: close a menu, the course list or the side panel.</li>
        </ul>
      </GuideSection>
    </GuidePageShell>
  );
}
