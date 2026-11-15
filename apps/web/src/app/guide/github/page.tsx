import Link from "next/link";
import { GuideNote, GuidePageShell, GuideSection } from "../_components/guide-page-shell";

export const metadata = {
  title: "Changes made on GitHub — Alembic Guide",
  description:
    "Your course lives in your GitHub account, so it can also be changed there. What Alembic does with such changes, how it puts a course back when its latest versions are replaced, and how it keeps private files off the website.",
};

export default function GithubPage() {
  return (
    <GuidePageShell
      slug="github"
      title="Changes made on GitHub"
      lede="Your course lives in your GitHub account, so you, or someone you allowed there, can also change it on GitHub itself. You never need to; but if it happens, Alembic brings the change in, keeps every version, and protects the course and its website."
    >
      <GuideSection heading="A page changed on GitHub">
        <p>
          A change made to the course on GitHub comes into Alembic by itself, usually
          within a minute: anyone with the page open sees it arrive, and its History shows{" "}
          <em>edited on GitHub</em> with the name of the person who made it.{" "}
          <strong>Needs you</strong> says <em>Changed outside Alembic</em>, with{" "}
          <strong>See what changed</strong> and <strong>Keep it as it is</strong>.
        </p>
        <p>
          A change Alembic can&rsquo;t accept, such as one only the owner may make, is
          undone, and Needs you says which pages and why. Nothing is lost: the change stays
          in the pages&rsquo; History.
        </p>
        <p>
          About every 15 minutes Alembic also looks at each course on its own, so a change
          is caught even if GitHub&rsquo;s notice of it went astray.
        </p>
      </GuideSection>

      <GuideSection heading="When the latest versions are replaced">
        <p>
          Some tools on GitHub can replace a course&rsquo;s latest versions with older or
          different ones. If that happens, Alembic first keeps the course as it was, as a
          snapshot called <em>Before changes made on GitHub</em> with the date, then puts
          the latest versions back. Needs you says so, as an urgent item; what the other
          person changed stays in History.
        </p>
        <p>
          If too much changed to put back by itself, Alembic says so in Needs you instead:
          open the snapshot (on the overview, under <strong>Snapshots</strong>) to see what
          changed since, and restore pages from their History (see{" "}
          <Link href="/guide/history">History, snapshots and restore</Link>).
        </p>
      </GuideSection>

      <GuideSection heading="Private files in the public copy">
        <p>
          Alembic never publishes a private file. But someone with access on GitHub could
          put one into the course&rsquo;s public copy by hand. Alembic watches for that.
          If it finds private files there:
        </p>
        <ul>
          <li>
            Needs you says so at once, names the files and who put them there, and gives
            the steps to remove them and their earlier versions on GitHub;
          </li>
          <li>
            Publish and website updates pause until they are gone, so the website
            doesn&rsquo;t spread them further;
          </li>
          <li>
            when they are gone, Needs you says Publish works again.
          </li>
        </ul>
        <p>
          Other changes made by hand to the public copy are noted in Needs you. They come
          into the course the next time you publish; if a page was also changed in
          Alembic, you are asked which version to keep.
        </p>
      </GuideSection>

      <GuideNote>
        <p>
          The simplest way to stay safe is to make all changes in Alembic, and to give
          others access through <strong>People</strong>, not on GitHub. If something here
          is unclear, <Link href="/contact">write to us</Link>.
        </p>
      </GuideNote>
    </GuidePageShell>
  );
}
