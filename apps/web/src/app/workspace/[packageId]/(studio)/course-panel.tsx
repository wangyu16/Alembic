"use client";
/**
 * The left panel, the only map of the course (course-map-v3 §2, step 2a; the agreed mock-up): the course's name (the
 * course home, with the course's Settings below its status: owner 2026-12-06), then its sections in order: Course ·
 * Chapters · This semester (while the course website is on) · Pictures & media · Private (a highlighted box with the
 * rule). A section heading opens its section page; a page opens in the editor. Chapters fold, each with its must-haves done of all; a missing must-have is listed, dashed,
 * "not started"; a chapter's extra pages from before are marked "extra". One set of marks, explained in the legend.
 */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, EyeOff, Lock, Pin, PinOff, Search, X } from "lucide-react";
import { docHref } from "@/lib/studio";
import { panelModel, rowWords, NOT_LISTED_WORDS, type PanelRow } from "@/lib/course-panel";
import { mediaHref, sectionHref, type Section } from "@/lib/course-sections";
import type { StudioOutline } from "@/lib/studio-outline";
import { MarkDot, NotListed, RULE_LINE } from "@/components/course-marks";

export function CoursePanel({ ref, outline, packageId, title, pathname, current, pinned, onPin, onClose, onGoto }: {
  ref: React.Ref<HTMLElement>; outline: StudioOutline | null; packageId: string; title: string; pathname: string; current: string | null;
  pinned: boolean; onPin: () => void; onClose: () => void; onGoto: () => void;
}) {
  const model = useMemo(() => (outline ? panelModel(outline) : null), [outline]);
  const base = `/workspace/${packageId}`;
  // The chapter where the person is: its page open, or its section page.
  const chapterHere = /^\/workspace\/[^/]+\/s\/chapters\/([^/]+)$/.exec(pathname)?.[1];
  const openSlug = useMemo(() => {
    if (chapterHere) { try { return decodeURIComponent(chapterHere); } catch { return chapterHere; } }
    return current && model ? model.chapters.find((c) => c.rows.some((r) => r.path === current))?.slug ?? null : null;
  }, [chapterHere, current, model]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(openSlug ? [openSlug] : []));
  useEffect(() => { if (openSlug) setExpanded((s) => new Set(s).add(openSlug)); }, [openSlug]);
  const toggle = (slug: string) => setExpanded((s) => { const n = new Set(s); if (n.has(slug)) n.delete(slug); else n.add(slug); return n; });
  const at = (href: string) => pathname === href;
  const sec = (s: Section, chapter?: string) => sectionHref(packageId, s, chapter);

  return (
    <section ref={ref} id="studio-outline" aria-label="Course list" className="flex h-full flex-col" data-testid="studio-outline">
      <div className="flex items-center gap-1 border-b border-edge-soft px-2 py-1.5">
        <Link prefetch={false} href={`${base}/course`} aria-current={at(`${base}/course`) ? "page" : undefined}
          className="min-w-0 flex-1 truncate rounded-md px-1.5 py-1 font-serif text-[15px] leading-5 text-ink hover:bg-elevated aria-[current=page]:text-accent" title="The course home and its settings" data-testid="panel-home">
          {title}
        </Link>
        <button type="button" onClick={onGoto} className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-elevated hover:text-ink pointer-coarse:size-11" title="Go to a page or a section (⌘K)">
          <Search aria-hidden className="size-3.5" /><span className="sr-only">Go to…</span>
        </button>
        <button type="button" onClick={onPin} className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-elevated hover:text-ink pointer-coarse:size-11" title={pinned ? "Unpin the course list" : "Keep the course list open beside the page"}>
          {pinned ? <PinOff aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />}
          <span className="sr-only">{pinned ? "Unpin" : "Pin"}</span>
        </button>
        <button type="button" onClick={onClose} className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-elevated hover:text-ink pointer-coarse:size-11" title="Close">
          <X aria-hidden className="size-3.5" /><span className="sr-only">Close</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 pb-16 text-sm sm:pb-2">
        {!model ? (
          <p className="px-2 py-3 text-muted">The course list can’t be read right now. Your page is still here; try again in a minute.</p>
        ) : (
          <>
            <Section href={sec("course")} label="Course" here={at(sec("course"))} isPublic testId="panel-course">
              {model.course.map((r) => <Row key={r.path} r={r} packageId={packageId} current={current} missingHref={sec("course")} />)}
              <AddLink href={`${sec("course")}#add`}>Add a course page</AddLink>
            </Section>

            <Section href={sec("chapters")} label={model.unitsLabel} here={at(sec("chapters"))} isPublic
              meta={model.chapters.length ? `${model.chaptersDone} of ${model.chapters.length} done` : undefined} testId="panel-chapters">
              {model.chapters.map((c, k) => {
                const open = expanded.has(c.slug);
                const href = sec("chapters", c.slug);
                const said = `${c.done} of ${c.total} completed`;
                return (
                  <div key={c.slug} data-testid={`panel-chapter-${c.slug}`}>
                    <div className={`flex items-center rounded-md ${at(href) ? "bg-[var(--accent-soft)] text-accent" : "text-ink hover:bg-elevated"}`}>
                      <button type="button" onClick={() => toggle(c.slug)} aria-expanded={open} aria-label={`${open ? "Fold" : "Unfold"} ${c.title}`}
                        className="shrink-0 rounded p-1 text-muted hover:text-ink pointer-coarse:p-2">
                        <ChevronRight aria-hidden className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
                      </button>
                      <Link prefetch={false} href={href} aria-current={at(href) ? "page" : undefined} className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2">
                        <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted">{k + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{c.title}</span>
                        {c.total ? (
                          <span className={`shrink-0 text-[11px] tabular-nums ${c.done === c.total ? "text-ok" : "text-faint"}`} title={said}>
                            <span aria-hidden>{c.done}/{c.total}</span><span className="sr-only">, {said}</span>
                          </span>
                        ) : null}
                      </Link>
                    </div>
                    {open ? (
                      <div className="ml-5 border-l border-edge-soft pl-1">
                        {c.rows.map((r) => <Row key={r.path} r={r} packageId={packageId} current={current} missingHref={href} />)}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <AddLink href={`${sec("chapters")}#add-chapters`}>Add {model.unitsLabel.toLowerCase()}</AddLink>
            </Section>

            {model.semester ? (
              <Section href={sec("semester")} label="This semester" here={at(sec("semester"))} isPublic meta={model.semester.title ?? undefined} testId="panel-semester">
                {model.semester.rows.length ? model.semester.rows.map((r) => <Row key={r.path} r={r} packageId={packageId} current={current} />)
                  : <p className="px-2 py-1 text-xs text-muted">Nothing yet.</p>}
                <AddLink href={`${sec("semester")}#catalogue`}>Add or switch on an item</AddLink>
                {model.semester.earlier.length ? (
                  // Earlier semesters (course-map-v3 §5, owner 2026-12-06): a public archive, folded; each opens on This semester.
                  <details className="mt-1" open={model.semester.earlier.some((t) => t.rows.some((r) => r.path === current))} data-testid="panel-earlier-semesters">
                    <summary className="cursor-pointer rounded-md px-2 py-1 text-[13px] text-muted hover:bg-elevated hover:text-ink">Earlier semesters <span className="text-[11px]">({model.semester.earlier.length})</span></summary>
                    <div className="ml-3 border-l border-edge-soft pl-1">
                      {model.semester.earlier.map((t) => (
                        <div key={t.slug} data-testid={`panel-term-${t.slug}`}>
                          <Link prefetch={false} href={`${sec("semester")}?term=${encodeURIComponent(t.slug)}`} className="flex items-center gap-2 rounded-md px-2 py-1 text-[13px] text-ink hover:bg-elevated">
                            <span className="min-w-0 flex-1 truncate">{t.title}</span>
                          </Link>
                          {t.rows.map((r) => <Row key={r.path} r={r} packageId={packageId} current={current} />)}
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}
                {model.semester.upcoming.length ? (
                  // Upcoming semesters (closed-loop round 1, P-M1): started after the current one, not public until current.
                  <details className="mt-1" open={model.semester.upcoming.some((t) => t.rows.some((r) => r.path === current))} data-testid="panel-upcoming-semesters">
                    <summary className="cursor-pointer rounded-md px-2 py-1 text-[13px] text-muted hover:bg-elevated hover:text-ink">Upcoming semesters <span className="text-[11px]">({model.semester.upcoming.length}, not public yet)</span></summary>
                    <div className="ml-3 border-l border-edge-soft pl-1">
                      {model.semester.upcoming.map((t) => (
                        <div key={t.slug} data-testid={`panel-term-${t.slug}`}>
                          <Link prefetch={false} href={`${sec("semester")}?term=${encodeURIComponent(t.slug)}`} className="flex items-center gap-2 rounded-md px-2 py-1 text-[13px] text-ink hover:bg-elevated">
                            <span className="min-w-0 flex-1 truncate">{t.title}</span>
                          </Link>
                          {t.rows.map((r) => <Row key={r.path} r={r} packageId={packageId} current={current} />)}
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}
              </Section>
            ) : null}

            <Section href={mediaHref(packageId)} label="Pictures & media" here={at(mediaHref(packageId))} isPublic meta={String(model.media)} testId="panel-media" />

            <div className="mx-0.5 mt-3 rounded-lg border-[1.5px] border-accent bg-[var(--accent-soft)] pb-1.5" data-testid="panel-private">
              <Section href={sec("private")} label="Private" here={at(sec("private"))} icon={<Lock aria-label="private" className="size-3.5" />}>
                <p className="px-2 pb-1 text-[11.5px] leading-snug text-ink" data-testid="outline-only-private">{RULE_LINE}</p>
                <PlaceLink href={sec("private/pages")} here={at(sec("private/pages"))} label="Pages" n={model.private.pages} />
                <PlaceLink href={sec("private/exams")} here={at(sec("private/exams"))} label="Exams" n={model.private.exams} />
                <PlaceLink href={sec("private/files")} here={at(sec("private/files"))} label="Files" n={model.private.files} />
              </Section>
            </div>

            <Legend />
          </>
        )}
      </div>
    </section>
  );
}

function Section({ href, label, here, meta, isPublic, icon, testId, children }: {
  href: string; label: string; here: boolean; meta?: string; isPublic?: boolean; icon?: React.ReactNode; testId?: string; children?: React.ReactNode;
}) {
  return (
    <div className="mt-2 first:mt-0" data-testid={testId}>
      <Link prefetch={false} href={href} aria-current={here ? "page" : undefined}
        className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide ${here ? "bg-[var(--accent-soft)] text-accent" : "text-muted hover:bg-elevated hover:text-ink"}`}>
        <span className="shrink-0 whitespace-nowrap">{label}</span>
        {isPublic ? <span className="shrink-0 rounded border border-edge px-1 text-[9.5px] leading-4 tracking-wide" title="Public: published when completed">Public</span> : null}
        {icon}
        {meta ? <span className="ml-auto min-w-0 truncate text-[11px] font-normal normal-case tracking-normal" title={meta}>{meta}</span> : null}
      </Link>
      {children}
    </div>
  );
}

function Row({ r, packageId, current, missingHref }: { r: PanelRow; packageId: string; current: string | null; missingHref?: string }) {
  const here = r.path === current;
  const words = rowWords(r);
  // A term item: on (public at the next Publish) or off (muted, not published); it has no draft/completed (§5).
  if (r.termOn !== undefined) {
    return (
      <a href={docHref(packageId, r.path)} aria-current={here ? "page" : undefined} title={words} data-term-on={r.termOn ? "on" : "off"}
        className={`flex items-center gap-2 rounded-md px-2 py-1 ${here ? "bg-[var(--accent-soft)] text-accent" : r.termOn ? "text-ink hover:bg-elevated" : "text-muted hover:bg-elevated"}`}>
        <span className={`min-w-0 flex-1 truncate ${r.termOn ? "" : "opacity-70"}`}>{r.label}</span>
        <span className="shrink-0 text-[10.5px] text-muted">{r.termOn ? (r.termLater ? "later" : "Public") : "off"}</span>
        <span className="sr-only">: {words}</span>
      </a>
    );
  }
  const inner = (
    <>
      <MarkDot mark={r.mark} said={false} />
      <span className={`min-w-0 flex-1 truncate ${r.mark === "missing" ? "italic text-muted" : ""}`}>{r.label}{r.mark === "missing" ? <span className="text-xs"> · not started</span> : null}</span>
      {r.extra ? <span className="shrink-0 text-[10.5px] text-muted">extra</span> : null}
      {r.planning ? <NotListed compact /> : null}
      {r.private ? <Lock aria-hidden className="size-3 shrink-0 text-muted" /> : null}
      <span className="sr-only">: {words}</span>
    </>
  );
  const cls = `flex items-center gap-2 rounded-md px-2 py-1 ${here ? "bg-[var(--accent-soft)] text-accent" : "text-ink hover:bg-elevated"}`;
  // A missing page opens the section page where it can be started; a page opens on its own (a plain link: each
  // document page loads with its own script policy, which a client-side move from another page would not carry).
  if (r.mark === "missing") return <Link prefetch={false} href={missingHref ?? "#"} className={cls} title={words}>{inner}</Link>;
  return <a href={docHref(packageId, r.path)} aria-current={here ? "page" : undefined} className={cls} title={words}>{inner}</a>;
}

function AddLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link prefetch={false} href={href} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-accent hover:bg-[var(--accent-soft)]">
      <span aria-hidden>✎</span>{children}
    </Link>
  );
}

function PlaceLink({ href, here, label, n }: { href: string; here: boolean; label: string; n: number }) {
  return (
    <Link prefetch={false} href={href} aria-current={here ? "page" : undefined}
      className={`flex items-center gap-2 rounded-md px-2 py-1 ${here ? "bg-[var(--accent-soft)] text-accent" : "text-ink hover:bg-elevated"}`}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-[11px] tabular-nums text-muted">{n}</span>
    </Link>
  );
}

/** The marks in words (§2), so the eye-off mark is never without "public, not listed" (V7). */
function Legend() {
  return (
    <details className="mx-1 mt-4 rounded-md border border-dashed border-edge px-2 py-1.5 text-xs text-muted" data-testid="panel-legend">
      <summary className="cursor-pointer">Marks</summary>
      <ul className="mt-1.5 space-y-1">
        <li className="flex items-center gap-2"><MarkDot mark="completed" said={false} />completed</li>
        <li className="flex items-center gap-2"><MarkDot mark="draft" said={false} />draft</li>
        <li className="flex items-center gap-2"><MarkDot mark="missing" said={false} />not started (expected by the course type)</li>
        <li className="flex items-center gap-2"><EyeOff aria-hidden className="size-3.5" />{NOT_LISTED_WORDS}: published, kept out of the website’s menus</li>
        <li className="flex items-center gap-2"><Lock aria-hidden className="size-3.5" />private: only in the Private box</li>
        <li className="flex items-center gap-2 text-accent"><span aria-hidden>✎</span>where you add your own</li>
      </ul>
    </details>
  );
}
