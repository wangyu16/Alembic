import Link from "next/link";
import { COMMON_TERM_ITEMS } from "@alembic/package-contract";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "This semester — Alembic Guide",
  description:
    "This semester's items for students (announcements, syllabus, schedule, assignments, office hours, links, past exams and your own pages), switching them on and off, files for students, and terms: upcoming, current and the earlier semesters' public archive.",
};

/** The common items, as the course-website add-on names them (Past exams is public, so it says so). */
const ITEMS = COMMON_TERM_ITEMS.map((c) => ({ name: c.kind === "past-exams" ? `${c.label} (public)` : c.label, what: c.what.replace(/ \(.*\)$/, "") }));

export default function SemesterPage() {
  return (
    <GuidePageShell
      slug="semester"
      title="This semester"
      lede="What students see for this term, next to your chapters on the website: announcements, the syllabus, the schedule and more. Switch each item on or off; nothing is deleted when you switch it off."
    >
      <GuideSection heading="Turning it on">
        <p>
          On the course home, open <strong>Settings → Website</strong> and press{" "}
          <strong>Turn on semester pages</strong> (owner or deputy).{" "}
          <strong>This semester</strong> then appears in the course list. Start your first
          term there: type its name (for example <em>Spring 2027</em>) and press{" "}
          <strong>Start term</strong>.
        </p>
        <p>
          Everything on This semester is <strong>Public</strong>: an item that is on, its
          pages and its files are on the website from your next Publish. Only the owner or
          deputy changes This semester.
        </p>
      </GuideSection>

      <GuideSection heading="The items">
        <p>
          Click <strong>This semester</strong> in the course list. It lists the common
          items, each with what it is for:
        </p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[0.95rem]">
            <tbody>
              {ITEMS.map((i) => (
                <tr key={i.name} className="border-b border-edge-soft align-top">
                  <th scope="row" className="py-2 pr-4 font-medium whitespace-nowrap text-ink">{i.name}</th>
                  <td className="py-2">{i.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul>
          <li>
            <strong>Switch on</strong> puts an item on the website at your next Publish;{" "}
            <strong>Switch off</strong> takes it off then, and keeps it in the course.
          </li>
          <li>
            <strong>Open</strong> opens its page in the editor. The arrows put the items in
            order: the website shows them in this order. <strong>Rename</strong> changes
            its title; <strong>Remove…</strong> takes it out (its versions stay in History;
            to keep it but hide it, switch it off).
          </li>
          <li>
            <strong>✎ Your own page</strong>: any page you want students to have this term
            (for example <em>Field trip</em>). Type a title and press{" "}
            <strong>Add page</strong>; it starts on.
          </li>
          <li>
            A page of an item can be a draft, for example one you set back to draft. Then
            the website keeps its last published version (or it stays off) until you press{" "}
            <strong>Mark completed</strong>.
          </li>
        </ul>
      </GuideSection>

      <GuideSection heading="Files for students">
        <p>
          Each item has its own folder of files (PDF, Word, Excel, PowerPoint, text,
          pictures, sound, video and more; up to 10 MB each), on the website while the item
          is on. It works like the other file places: see{" "}
          <Link href="/guide/files">Private, files and pictures</Link>.
        </p>
        <GuideNote>
          <p>
            Exams you are preparing, and their answer keys, belong in{" "}
            <strong>Private → Exams</strong>, never here: This semester is public.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection heading="Terms">
        <p>Under <strong>Terms</strong> on This semester:</p>
        <ul>
          <li>
            <strong>Start term</strong> with a new name. <strong>start from</strong> another
            term copies its items’ titles, order and pages (not uploaded files), all
            switched off until you switch each on. Leave{" "}
            <strong>make it the current term</strong> ticked, or untick it to prepare the
            term ahead.
          </li>
          <li>
            Only one term is <strong>current</strong>. <strong>Make current</strong>{" "}
            switches the term the website shows, from your next Publish.
          </li>
          <li>
            A term started after the current one is <strong>upcoming</strong>: never public
            until you make it current. Prepare its items meanwhile.
          </li>
          <li>
            Earlier terms are a <strong>public archive</strong>: their items that are on
            stay on the website under an <strong>Earlier semesters</strong> link at the
            bottom of its menu. In the course list they are in a folded{" "}
            <strong>Earlier semesters</strong> group.
          </li>
          <li>
            An earlier or upcoming term you don’t want public:{" "}
            <strong>Move to Private…</strong>. Its pages go
            to Private → Pages and its files to Private → Files, and it leaves the website
            at your next Publish. <strong>Move back out of Private…</strong>, under{" "}
            <strong>In Private (never published)</strong>, brings it back as an earlier
            term with every item switched off.
          </li>
        </ul>
        <p>
          Anything taken off the website leaves it at your next Publish. Earlier published
          versions stay in your course’s public history on GitHub.
        </p>
      </GuideSection>
    </GuidePageShell>
  );
}
