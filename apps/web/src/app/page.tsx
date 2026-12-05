import Link from "next/link";
import { ArrowRight, BookOpen, CirclePlay, Compass } from "lucide-react";
import { v3Enabled } from "@/lib/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Signed in or not (any failure, e.g. no configuration at build time, reads as signed out). */
async function signedIn(): Promise<boolean> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.getUser();
    return Boolean(data.user);
  } catch {
    return false;
  }
}

/* Small copper stroke icons for the feature terms (16px grid, currentColor —
   same vocabulary as the publish-header icons). */
const ico = "h-5 w-5 shrink-0 text-[var(--accent)]";
function DeriveIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="6.5" y="2.5" width="9" height="11.5" rx="1.5" opacity="0.45" />
      <rect x="4" y="6" width="9" height="11.5" rx="1.5" />
      <path d="M6.5 10h4M6.5 13h4" strokeLinecap="round" />
    </svg>
  );
}
function FlaskIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path
        d="M7.75 2.5h4.5M8.5 2.5v4.4l-4.1 7.9a1.7 1.7 0 0 0 1.5 2.5h8.2a1.7 1.7 0 0 0 1.5-2.5l-4.1-7.9V2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M6.4 13h7.2" strokeLinecap="round" />
    </svg>
  );
}
function KeyIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <circle cx="6.8" cy="6.8" r="3.3" />
      <path d="M9.2 9.2l7.3 7.3M13.4 13.4l2-2M15.9 15.9l2-2" strokeLinecap="round" />
    </svg>
  );
}

function HistoryIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M4.2 7.5A6.5 6.5 0 1 1 3.5 11" strokeLinecap="round" />
      <path d="M2.8 4.5v3.3h3.3M10 6.5V10l2.6 1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function DropIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M10 2.8c3 4 4.8 6.7 4.8 9.2a4.8 4.8 0 0 1-9.6 0c0-2.5 1.8-5.2 4.8-9.2z" strokeLinejoin="round" />
    </svg>
  );
}
function PeopleIcon() {
  return (
    <svg viewBox="0 0 20 20" className={ico} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <circle cx="7.2" cy="7" r="2.6" />
      <circle cx="13.6" cy="8" r="2.1" />
      <path d="M2.8 16.5c.6-2.8 2.4-4.3 4.4-4.3s3.8 1.5 4.4 4.3M12.2 12.4c2.2-.4 4.2.8 4.9 3.6" strokeLinecap="round" />
    </svg>
  );
}

export default async function Home() {
  const member = await signedIn();
  const tryOn = v3Enabled();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-10 px-6 py-16 sm:py-24">
      <div className="flex flex-col gap-6">
        <h1 className="font-serif text-4xl leading-[1.05] tracking-tight text-ink text-balance sm:text-5xl">
          Turn your teaching materials into{" "}
          <mark className="rounded-[0.18em] bg-[var(--accent-soft)] px-[0.12em] text-inherit">
            open and reusable
          </mark>{" "}
          resources.
          <span className="caret-blink" aria-hidden />
        </h1>
        <p className="max-w-2xl text-lg leading-relaxed text-ink text-pretty">
          Every version of your course is kept, where each piece came from is
          recorded, and it’s published as a website{" "}
          <em className="font-serif">you own</em>.{" "}
          <span className="text-muted">
            You write in Markdown, plain text with a few simple marks, and Alembic takes care of
            saving, versions and publishing. There’s a little to learn at first;{" "}
            {tryOn ? "the guide and the try-it page get you going" : "the guide gets you going"} in an afternoon.
          </span>
        </p>
        <p className="max-w-2xl text-lg leading-relaxed text-ink text-pretty">
          You stay on the high ground —{" "}
          <em className="font-serif">structure, concepts, and pedagogy</em> —
          while a course assistant takes on the work you hand it:{" "}
          <span className="text-muted">
            drafting, revising, and formatting, every change kept.
          </span>
        </p>
      </div>

      {/* One primary action (G9 blind run; owner 2026-11-28): signing in for a visitor, the workspace for someone signed
          in. Browsing, trying and the guide sit below it as one quiet row, each with what it is for. */}
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div>
            <Link href={member ? "/workspace" : "/signin"} className="btn btn-primary w-full px-5 py-3 text-base sm:w-auto" data-testid="home-primary">
              {member ? "Open your workspace" : "Sign in with GitHub"}
              <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
            </Link>
          </div>
          {member ? null : (
            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              You sign in with a free GitHub account: that is where your course is kept. No account yet? You can make
              one, free, on GitHub’s sign-in page.
            </p>
          )}
        </div>
        <nav
          aria-label="More ways in"
          className="panel grid overflow-hidden divide-y divide-[var(--edge-soft)] sm:grid-flow-col sm:auto-cols-fr sm:divide-x sm:divide-y-0"
          data-testid="home-secondary"
        >
          {[
            { href: "/portal", label: "Browse courses", desc: "See what others publish", Icon: Compass, on: true },
            { href: "/try", label: "Try it", desc: "No account needed", Icon: CirclePlay, on: tryOn },
            { href: "/guide", label: "Read the guide", desc: "How everything works", Icon: BookOpen, on: true },
          ]
            .filter((a) => a.on)
            .map(({ href, label, desc, Icon }) => (
              <Link
                key={href}
                href={href}
                className="group flex min-h-11 items-start gap-3 px-4 py-3.5 transition-colors duration-150 hover:bg-[var(--elevated)] focus-visible:rounded-none focus-visible:outline-offset-[-2px]"
              >
                <Icon className="mt-px h-5 w-5 shrink-0 text-[var(--accent)]" strokeWidth={1.5} aria-hidden />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium text-ink group-hover:text-[var(--accent)]">{label}</span>
                  <span className="text-sm text-muted">{desc}</span>
                </span>
              </Link>
            ))}
        </nav>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-muted" data-testid="home-openness">
        <span className="font-medium text-ink">Alembic is open:</span> using the platform is free, and courses
        published with it can be shared openly for anyone to read, cite and adapt. The optional course assistant
        uses AI, which costs real money each time it runs, so it needs AI credit. For now, the Alembic team grants
        credit to collaborators, for example through grant support, awards or workshops. Buying credit is planned
        for later. Everything else stays free, with or without credit.
      </p>

      <dl className="grid gap-x-8 gap-y-5 border-t border-edge-soft pt-8 sm:grid-cols-3">
        {[
          {
            term: "Every version kept",
            def: "Your work saves itself as you write. History shows every version, and any one comes back in a click.",
            icon: <HistoryIcon />,
          },
          {
            term: "Works offline",
            def: "Install it as an app where your browser offers it. Courses kept on your device open and edit without a connection, and catch up when you're back.",
            icon: <DropIcon />,
          },
          {
            term: "Write together",
            def: "Invite co-authors, see who else is in the page, and watch their changes arrive as they save.",
            icon: <PeopleIcon />,
          },
          {
            term: "Every STEM field",
            def: "Equations, chemical formulas, and structures render natively as you type.",
            icon: <FlaskIcon />,
          },
          {
            term: "Publish, share, adapt",
            def: "One Publish makes your course website. With an open licence it's on Discover, for others to adapt and suggest changes back.",
            icon: <DeriveIcon />,
          },
          {
            term: "Yours to keep",
            def: "Kept in your own GitHub account, usable with or without Alembic.",
            icon: <KeyIcon />,
          },
        ].map(({ term, def, icon }) => (
          <div key={term} className="flex flex-col gap-1.5">
            <dt className="flex items-center gap-2 text-sm font-medium text-ink">
              {icon}
              {term}
            </dt>
            <dd className="text-sm leading-relaxed text-muted">{def}</dd>
          </div>
        ))}
      </dl>

      {/* The package-schema and renderer version strings that used to sit here
          were removed: they mean nothing to an educator, and the renderer
          version is already recorded durably in every published site's
          build-info.json, which is where it is actually useful. */}
      <footer className="text-xs text-faint">
        <a
          href="https://github.com/wangyu16/Alembic"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 py-1 hover:text-muted"
        >
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden
            className="shrink-0"
          >
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
          </svg>
          Alembic is open source
        </a>
      </footer>
    </main>
  );
}
