/**
 * What every section page shares (course-map-v3 §2, step 2a): its heading, the persistent Public label of a public
 * section (V7), the rule banner where Private is, the outcome line of the last action (`?m=`), and a page's row with
 * its mark. No state: server-rendered.
 */
import Link from "next/link";
import { Lock } from "lucide-react";
import { MarkDot, NotListed, PrivateMark, RULE_LINE } from "@/components/course-marks";
import { markWords, type PanelRow } from "@/lib/course-panel";
import { docLink } from "@/lib/course-section-data";

export function SectionHead({ title, lead, children }: { title: React.ReactNode; lead?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="mb-4">
      <h1 className="page-title">{title}</h1>
      {lead ? <p className="mt-1 max-w-prose text-sm text-muted">{lead}</p> : null}
      {children}
    </header>
  );
}

/** A public section says so, every time (V7): a persistent label, not a one-time notice. */
export function PublicNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-4 flex flex-wrap items-baseline gap-2 rounded-lg border border-edge px-3 py-2 text-sm text-muted" data-testid="public-note">
      <span className="rounded border border-edge px-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink">Public</span>
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}

/** The rule (course-map-v3 §1), with a link to Private where it isn't Private's own page. */
export function RuleBanner({ privateHref, children }: { privateHref?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-xl border-[1.5px] border-accent bg-[var(--accent-soft)] px-4 py-3 text-sm" data-testid="rule-banner">
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      <div className="min-w-0">
        <p className="font-medium text-ink">
          {privateHref ? <>Only <Link prefetch={false} className="underline" href={privateHref}>Private</Link> is private; everything else is public.</> : RULE_LINE}
        </p>
        {children ? <p className="mt-0.5 text-muted">{children}</p> : null}
      </div>
    </div>
  );
}

/** How the last action went (its redirect's `?m=`), near the controls (`className`: its margins there; default below it). */
export function Outcome({ message, className = "mb-4" }: { message?: string; className?: string }) {
  return message ? <p className={`notice text-sm ${className}`} role="status" data-testid="section-message">{message}</p> : null;
}

/** One page in a section's list: its mark in words, what it is, and Open (or what starts it, when it is missing). */
export function PageRow({ packageId, row, what, start, extra }: { packageId: string; row: PanelRow; what?: string; start?: React.ReactNode; extra?: React.ReactNode }) {
  const missing = row.mark === "missing";
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-edge-soft px-4 py-2.5 first:border-t-0" data-testid="section-row" data-mark={row.mark}>
      <span className="min-w-0 flex-1 basis-56">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          {/* The mark stays beside the title (never alone on a line above it); a long title wraps by itself. */}
          <span className="flex min-w-0 items-center gap-2" data-testid="row-title">
            <MarkDot mark={row.mark} said={false} />
            {missing ? <span className="min-w-0 font-medium italic text-muted [overflow-wrap:anywhere]">{row.label}</span>
              : <a className="min-w-0 font-medium text-ink [overflow-wrap:anywhere] hover:text-accent" href={docLink(packageId, row.path)}>{row.label}</a>}
          </span>
          {row.planning ? <NotListed /> : null}
          {row.private ? <PrivateMark /> : null}
          {row.extra ? <span className="rounded-full border border-edge px-1.5 text-[11px] text-muted" title="A page added inside this chapter before; it is published as before">extra</span> : null}
        </span>
        <span className="block text-xs text-muted">{markWords(row.mark)}{what ? ` · ${what}` : ""}</span>
      </span>
      {extra}
      {missing ? start ?? null : <a className="btn btn-ghost btn-sm pointer-coarse:min-h-11" href={docLink(packageId, row.path)} aria-label={`Open ${row.label}`}>Open</a>}
    </li>
  );
}

export function RowList({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return <ul className="panel overflow-hidden p-0" data-testid={testId}>{children}</ul>;
}

/** The page's frame: the width the section pages share, and their place for the course-wide notices. */
export function SectionMain({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return <main className={`mx-auto ${wide ? "max-w-5xl" : "max-w-3xl"} px-4 py-6 sm:px-6`}>{children}</main>;
}

export function Unreachable() {
  return <main className="mx-auto max-w-2xl p-6"><p>GitHub, where this course is kept, can’t be reached right now. Please try again in a few minutes.</p></main>;
}
