"use client";
/**
 * The course studio's frame (workspace UI v3 §2–§4): a compact bar, a thin rail whose outline slides over the page
 * (pinnable), and the page area, which takes everything else. The page owns the screen; the rest comes when called.
 */
import { can, type Role } from "@alembic/package-contract";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, ChevronRight, Lock, MoreHorizontal, PanelLeft, Pin, PinOff, Sparkles, X } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { docHref } from "@/lib/studio";
import type { OutlineItem, StudioOutline } from "@/lib/studio-outline";

const PIN_KEY = "alembic.studio.outlinePinned";

export function StudioShell(p: {
  packageId: string; title: string; role: string; needsYou: number; outline: StudioOutline | null; handle: string | null;
  theme: "light" | "dark"; children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const base = `/workspace/${p.packageId}`;
  // Only the owner or deputy publishes: for others Publish… is a quiet way to see the website's state, not a call to act.
  const canPublish = can(p.role as Role, "publish.later");
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { setPinned(localStorage.getItem(PIN_KEY) === "1"); }, []);
  // Unpinning from the outline leaves it open over the page; the rail button closes it.
  const pin = (v: boolean) => { setPinned(v); localStorage.setItem(PIN_KEY, v ? "1" : "0"); setOpen(!v); };
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeOutline = () => { setOpen(false); toggleRef.current?.focus(); };

  // Where the person is: the open document (or its History), found in the outline.
  const [docPath, inHistory] = useMemo(() => {
    const m = /^\/workspace\/[^/]+\/(doc|history)\/(.+)$/.exec(pathname);
    return m ? [m[2]!.split("/").map(decodeURIComponent).join("/"), m[1] === "history"] as const : [null, false] as const;
  }, [pathname]);
  const here = useMemo(() => (docPath && p.outline ? locate(p.outline, docPath) : null), [docPath, p.outline]);
  const section = SECTION_LABEL[/^\/workspace\/[^/]+\/([^/]+)/.exec(pathname)?.[1] ?? ""];

  // A new page closes the sliding outline; Esc closes it too (not while typing: the editor keeps Esc).
  useEffect(() => { setOpen(false); }, [pathname]);
  const onKey = useCallback((e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest("[data-testid=orz-editor-host]"))) return;
    closeOutline();
  }, [open]);
  useEffect(() => { window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onKey]);
  useEffect(() => { if (open) panel.current?.querySelector<HTMLElement>("a[aria-current=page], a")?.focus(); }, [open]);

  // Menus and panels that drop down (<details data-popover>: the More menu, Share…) behave like menus: a click
  // elsewhere (also into the editor, which takes the focus away from this window), Esc, choosing an item, or a new
  // page closes them; opening one closes the other.
  useEffect(() => { closePopovers(); }, [pathname]);
  useEffect(() => {
    const down = (e: PointerEvent) => closePopovers(e.target as Node);
    const blur = () => closePopovers();
    const click = (e: MouseEvent) => { if ((e.target as HTMLElement | null)?.closest?.("details[data-popover] a, details[data-popover] [data-close]")) closePopovers(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const d = document.querySelector<HTMLDetailsElement>("details[data-popover][open]");
      if (!d) return;
      e.stopPropagation();
      closePopovers();
      d.querySelector<HTMLElement>("summary")?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("click", click);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("click", click);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  const outline = (
    <OutlinePanel
      ref={panel} outline={p.outline} base={base} current={docPath} pinned={pinned}
      onPin={() => pin(!pinned)} onClose={() => (pinned ? pin(false) : setOpen(false))}
    />
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas" data-testid="studio">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-edge bg-surface px-2 text-sm sm:gap-3 sm:px-3">
        <Link href="/workspace" className="hidden shrink-0 items-center rounded-md p-1 hover:bg-elevated sm:flex" title="All your courses">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/orz.svg" alt="Alembic" className="h-5 w-auto" />
        </Link>
        <nav aria-label="Where you are" className="flex min-w-0 flex-1 items-center gap-1 text-muted">
          {/* On a phone only the page you're on shows; the course is one tap away in the outline. */}
          <Link href={`${base}/course`} prefetch={false} className={`${here || section ? "hidden sm:block" : ""} truncate font-serif text-[15px] text-ink hover:text-accent`}>{p.title}</Link>
          {here ? (
            <>
              {here.unit ? <><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 md:block" /><span className="hidden truncate md:inline">{here.unit}</span></> : null}
              <ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" />
              {inHistory ? (
                <><a href={docHref(p.packageId, docPath!)} className="hidden truncate hover:text-accent sm:inline">{here.label}</a><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" /><span className="truncate text-ink">History</span></>
              ) : <span className="truncate text-ink">{here.label}</span>}
            </>
          ) : section ? (
            <><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" /><span className="truncate text-ink">{section}</span></>
          ) : null}
        </nav>
        {/* A page's own controls (a document: status, Share…, its page menu) come up here, so nothing sits between this bar and the page. */}
        <div id="studio-page-bar" className="flex min-w-0 shrink items-center gap-1.5" />
        <Link href={`${base}/needs-you`} className="btn btn-ghost btn-sm shrink-0 gap-1.5" data-testid="studio-needs-you" title="Questions and decisions waiting for you">
          <Bell aria-hidden className="size-4" />
          <span className="hidden md:inline">Needs you</span>
          {p.needsYou ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-[var(--accent-ink)]">{p.needsYou}</span> : null}
        </Link>
        <Link href={`${base}/assistant`} className="btn btn-ghost btn-sm shrink-0 gap-1.5" data-testid="studio-assistant" title="Ask the course assistant">
          <Sparkles aria-hidden className="size-4" />
          <span className="hidden md:inline">Assistant</span>
        </Link>
        <Link href={`${base}/publish`} prefetch={false} className={`btn ${canPublish ? "btn-primary" : "btn-ghost"} btn-sm hidden shrink-0 sm:inline-flex`} data-testid="studio-publish" title={canPublish ? undefined : "See what is on the website; the owner or deputy publishes"}>Publish…</Link>
        <MoreMenu base={base} handle={p.handle} theme={p.theme} />
      </header>

      <div className="relative flex min-h-0 flex-1">
        <nav aria-label="Course" className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-edge bg-surface py-2">
          <button
            type="button" className="rounded-md p-2 text-muted hover:bg-elevated hover:text-ink aria-pressed:text-accent"
            aria-pressed={open || pinned} aria-controls="studio-outline" title="Course outline" data-testid="studio-outline-toggle"
            ref={toggleRef} onClick={() => { if (pinned) { pin(false); setOpen(false); } else setOpen((v) => !v); }}
          >
            <PanelLeft aria-hidden className="size-[18px]" />
            <span className="sr-only">Course outline</span>
          </button>
        </nav>
        {pinned ? <div className="w-72 shrink-0 border-r border-edge bg-surface">{outline}</div> : null}
        {open && !pinned ? (
          <>
            <button type="button" aria-label="Close the outline" className="absolute inset-0 left-11 z-20 cursor-default bg-canvas/40" onClick={closeOutline} />
            <div className="absolute inset-y-0 left-11 z-30 w-72 max-w-[calc(100vw-3.5rem)] border-r border-edge bg-surface shadow-[4px_0_24px_-8px_rgb(0_0_0/0.35)] motion-safe:animate-[studio-slide_180ms_cubic-bezier(0.16,1,0.3,1)]">{outline}</div>
          </>
        ) : null}
        <div className="min-w-0 flex-1 overflow-auto" id="studio-page">{p.children}</div>
      </div>
    </div>
  );
}

const SECTION_LABEL: Record<string, string> = {
  course: "Overview", publish: "Publish", "needs-you": "Needs you", history: "History", people: "People", assistant: "Assistant",
};

function locate(o: StudioOutline, path: string): { unit: string | null; label: string } | null {
  for (const u of o.units) { const i = u.items.find((x) => x.path === path); if (i) return { unit: u.title, label: i.label }; }
  for (const i of [...o.course, ...(o.semester?.items ?? []), ...o.private]) if (i.path === path) return { unit: null, label: i.label };
  return { unit: null, label: path.split("/").pop() ?? path };
}

const OutlinePanel = ({ ref, outline, base, current, pinned, onPin, onClose }: {
  ref: React.Ref<HTMLElement>; outline: StudioOutline | null; base: string; current: string | null; pinned: boolean; onPin: () => void; onClose: () => void;
}) => {
  const unitOf = current && outline ? outline.units.find((u) => u.items.some((i) => i.path === current))?.slug ?? null : null;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(unitOf ? [unitOf] : []));
  useEffect(() => { if (unitOf) setExpanded((s) => new Set(s).add(unitOf)); }, [unitOf]);
  const toggle = (slug: string) => setExpanded((s) => { const n = new Set(s); if (n.has(slug)) n.delete(slug); else n.add(slug); return n; });
  return (
    <section ref={ref} id="studio-outline" aria-label="Course outline" className="flex h-full flex-col" data-testid="studio-outline">
      <div className="flex items-center gap-1 border-b border-edge-soft px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">
        <span className="flex-1">Outline</span>
        <button type="button" onClick={onPin} className="rounded p-1 hover:bg-elevated hover:text-ink" title={pinned ? "Unpin the outline" : "Keep the outline open beside the page"}>
          {pinned ? <PinOff aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />}
          <span className="sr-only">{pinned ? "Unpin" : "Pin"}</span>
        </button>
        <button type="button" onClick={onClose} className="rounded p-1 hover:bg-elevated hover:text-ink" title="Close">
          <X aria-hidden className="size-3.5" /><span className="sr-only">Close</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 text-sm">
        {!outline ? (
          <p className="px-2 py-3 text-muted">The outline can't be read right now. Your page is still here; try again in a minute.</p>
        ) : (
          <>
            <Group label="Course">{outline.course.map((i) => <Item key={i.path} i={i} base={base} current={current} />)}</Group>
            <Group label={outline.unitsLabel}>
              {outline.units.map((u, k) => (
                <div key={u.slug}>
                  <button
                    type="button" onClick={() => toggle(u.slug)} aria-expanded={expanded.has(u.slug)}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-ink hover:bg-elevated"
                  >
                    <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted transition-transform ${expanded.has(u.slug) ? "rotate-90" : ""}`} />
                    <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted">{k + 1}</span>
                    <span className="truncate">{u.title}</span>
                  </button>
                  {expanded.has(u.slug) ? <div className="ml-6 border-l border-edge-soft pl-1">{u.items.map((i) => <Item key={i.path} i={i} base={base} current={current} />)}</div> : null}
                </div>
              ))}
            </Group>
            {/* Always the five places (brief §4); an empty one says how it fills. */}
            <Group label={outline.semester?.title ? `This semester · ${outline.semester.title}` : "This semester"}>
              {!outline.semester ? <p className="px-2 py-1 text-muted">Pages for one semester (syllabus, schedule, exams) go here when the course is used as a course website: turn it on in the <Link prefetch={false} href={`${base}/course`} className="underline">course options</Link>.</p>
                : outline.semester.items.length ? outline.semester.items.map((i) => <Item key={i.path} i={i} base={base} current={current} />) : <p className="px-2 py-1 text-muted">Nothing yet.</p>}
            </Group>
            <Group label="Assets"><p className="px-2 py-1 text-muted">{outline.assets === 1 ? "1 asset" : `${outline.assets} assets`} <span className="text-faint">· their own view is coming</span></p></Group>
            <Group label="Private">
              {outline.private.length ? outline.private.map((i) => <Item key={i.path} i={i} base={base} current={current} />) : <p className="px-2 py-1 text-muted">Nothing yet. Instructor-only pages (answer keys, notes) go here and are never published.</p>}
            </Group>
          </>
        )}
      </div>
    </section>
  );
};

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</h2>
      {children}
    </div>
  );
}

function Item({ i, base, current }: { i: OutlineItem; base: string; current: string | null }) {
  const here = i.path === current;
  const href = docHref(base.split("/").pop()!, i.path);
  return (
    // A plain link, not a client-side one: each document page loads with its own script policy (its nonce), which a
    // client-side move from another page would not carry.
    <a
      href={href} aria-current={here ? "page" : undefined}
      className={`flex items-center gap-2 rounded-md px-2 py-1 ${here ? "bg-[var(--accent-soft)] text-accent" : "text-ink hover:bg-elevated"}`}
    >
      <StateDot state={i.state} />
      <span className="min-w-0 flex-1 truncate">{i.label}</span>
      {i.private ? <Lock aria-label="private" className="size-3 shrink-0 text-muted" /> : null}
    </a>
  );
}

function StateDot({ state }: { state: OutlineItem["state"] }) {
  if (!state) return <span aria-hidden className="size-1.5 shrink-0" />;
  const label = state === "completed" ? "completed" : state === "withdrawn" ? "taken off the website" : "draft";
  return (
    <span
      title={label} aria-label={label}
      className={`size-1.5 shrink-0 rounded-full ${state === "completed" ? "bg-ok" : state === "withdrawn" ? "bg-warn" : "border border-muted"}`}
    />
  );
}

/** Close every open drop-down except the one holding `inside`. */
function closePopovers(inside?: Node | null) {
  document.querySelectorAll<HTMLDetailsElement>("details[data-popover][open]").forEach((d) => { if (!inside || !d.contains(inside)) d.open = false; });
}

function MoreMenu({ base, handle, theme }: { base: string; handle: string | null; theme: "light" | "dark" }) {
  return (
    <details className="relative shrink-0" data-popover data-testid="studio-more">
      <summary className="btn btn-ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden" title="More">
        <MoreHorizontal aria-hidden className="size-4" /><span className="sr-only">More</span>
      </summary>
      <div className="panel absolute right-0 z-40 mt-1 flex w-56 flex-col gap-0.5 p-1.5 text-sm shadow-lg">
        <span className="flex flex-col sm:hidden"><MenuLink href={`${base}/publish`}>Publish…</MenuLink></span>
        <MenuLink href={`${base}/course`}>Course overview</MenuLink>
        <MenuLink href={`${base}/people`}>People</MenuLink>
        <div className="my-1 border-t border-edge-soft" />
        <MenuLink href="/workspace">All your courses</MenuLink>
        <MenuLink href="/portal">Discover</MenuLink>
        <MenuLink href="/guide">Guide</MenuLink>
        <div className="flex items-center justify-between px-2 py-1.5 text-ink">Theme <ThemeToggle initial={theme} /></div>
        <form action="/auth/signout" method="post" className="border-t border-edge-soft pt-1">
          <button type="submit" className="w-full rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated">Sign out{handle ? ` (${handle})` : ""}</button>
        </form>
      </div>
    </details>
  );
}

function MenuLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link prefetch={false} href={href} className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated">{children}</Link>;
}
