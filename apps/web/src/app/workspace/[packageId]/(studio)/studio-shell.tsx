"use client";
/**
 * The course studio's frame (workspace UI v3 §2–§4): a compact bar, a thin rail whose outline slides over the page
 * (pinnable), and the page area, which takes everything else. The page owns the screen; the rest comes when called.
 */
import { can, type Role } from "@alembic/package-contract";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, BookOpen, ChevronRight, FileText, Lock, Maximize2, Minimize2, MoreHorizontal, PanelLeft, Pin, PinOff, Search, Sparkles, X } from "lucide-react";
import { relatedDocs } from "@/lib/related-docs";
import { GotoPalette, loadGotoIndex, recentKey, rememberRecent } from "./goto-palette";
import { StudioPanel } from "./studio-panel";
import { ThemeToggle } from "@/components/theme-toggle";
import { docHref } from "@/lib/studio";
import type { OutlineItem, StudioOutline } from "@/lib/studio-outline";
import { SignOutForm } from "@/components/sign-out-form";
import { InstallAppButton } from "@/components/app-install";
import { OfflineKeeping, OfflineMenuSection, useOnline } from "./offline-line";

const PIN_KEY = "alembic.studio.outlinePinned";

export function StudioShell(p: {
  packageId: string; userId: string; title: string; role: string; needsYou: number; outline: StudioOutline | null; handle: string | null;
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
  // On a phone the outline button sits in the bar (the rail is hidden there): focus goes back to the one on screen.
  const phoneToggleRef = useRef<HTMLButtonElement>(null);
  const closeOutline = () => { setOpen(false); (toggleRef.current?.offsetParent ? toggleRef.current : phoneToggleRef.current)?.focus(); };

  // Where the person is: the open document (or its History), found in the outline.
  // With the side panel open (Assistant, Needs you) the address is the panel's; the page beneath is in `from`.
  const search = useSearchParams();
  const from = search?.get("from") ?? null;
  const at = search?.get("at") ?? null;
  const [docPath, inHistory] = useMemo(() => {
    const m = /^\/workspace\/[^/]+\/(doc|history)\/(.+)$/.exec(pathname);
    if (m) return [m[2]!.split("/").map(decodeURIComponent).join("/"), m[1] === "history"] as const;
    if (from && /\/(assistant|needs-you|beside)$/.test(pathname)) return [from, false] as const;
    return [null, false] as const;
  }, [pathname, from]);
  const here = useMemo(() => (docPath && p.outline ? locate(p.outline, docPath) : null), [docPath, p.outline]);
  const onPanelPath = /\/(assistant|needs-you|beside)$/.test(pathname);
  const section = from && onPanelPath ? undefined : at && onPanelPath ? SECTION_LABEL[at] : SECTION_LABEL[/^\/workspace\/[^/]+\/([^/]+)/.exec(pathname)?.[1] ?? ""];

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

  // Go to… (⌘K, Ctrl+K elsewhere): from anywhere in the course, also while typing in the editor. The editor's own
  // shortcuts use ⌘⇧K, never ⌘K (brief §11).
  const [goto, setGoto] = useState(false);
  const [modKey, setModKey] = useState("⌘");
  useEffect(() => { if (!/Mac|iPhone|iPad/.test(navigator.platform)) setModKey("Ctrl "); }, []);
  const openGoto = useCallback(() => { closePopovers(); setOpen(false); setGoto(true); }, []);
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const onK = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || e.shiftKey || e.altKey || !(mac ? e.metaKey : e.ctrlKey)) return;
      e.preventDefault(); e.stopPropagation();
      setGoto((g) => { if (!g) { closePopovers(); setOpen(false); } return !g; });
    };
    const seen = new WeakSet<Window>();
    // The editor's preview is a frame: listen there too when it is of this site.
    const frames = () => document.querySelectorAll("iframe").forEach((f) => {
      try { const w = f.contentWindow; if (w && !seen.has(w) && w.document) { w.addEventListener("keydown", onK, true); seen.add(w); } } catch { /* another site's frame */ }
    });
    window.addEventListener("keydown", onK, true);
    const mo = new MutationObserver(frames);
    mo.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("load", frames, true);
    frames();
    return () => { window.removeEventListener("keydown", onK, true); document.removeEventListener("load", frames, true); mo.disconnect(); };
  }, []);
  // Go to…'s sections are fetched quietly once the page has settled, so the first search rarely waits.
  useEffect(() => { const t = setTimeout(() => { void loadGotoIndex(p.packageId, p.userId); }, 4000); return () => clearTimeout(t); }, [p.packageId, p.userId]);
  // ⌘J (Ctrl+J elsewhere): the assistant beside the page, and away again.
  const router = useRouter();
  const panelOpen = /\/(assistant|needs-you|beside)$/.test(pathname) && Boolean(from || at);
  const here_ = /^\/workspace\/[^/]+\/(course|publish|people|history|assets|sources)$/.exec(pathname)?.[1] ?? (at && /\/(assistant|needs-you)$/.test(pathname) ? at : null);
  const withFrom = (seg: string) => `${base}/${seg}${docPath ? `?from=${encodeURIComponent(docPath)}` : here_ ? `?at=${here_}` : ""}`;
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const onJ = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "j" || e.shiftKey || e.altKey || !(mac ? e.metaKey : e.ctrlKey)) return;
      e.preventDefault(); e.stopPropagation();
      if (panelOpen) router.back(); else if (navigator.onLine) { setOpening("assistant"); router.push(withFrom("assistant")); }
    };
    window.addEventListener("keydown", onJ, true);
    return () => window.removeEventListener("keydown", onJ, true);
  });
  // The panel shows the moment it is asked for; its content follows from the server.
  const [opening, setOpening] = useState<"assistant" | "needs-you" | null>(null);
  useEffect(() => { setOpening(null); }, [pathname]);
  useEffect(() => { if (!opening) return; const t = setTimeout(() => setOpening(null), 10_000); return () => clearTimeout(t); }, [opening]);
  // A course section page asked for with a panel beside it (a notification's address: /course#panel=needs-you).
  useEffect(() => {
    if (docPath || panelOpen || !here_) return;
    const m = /^#panel=(assistant|needs-you)$/.exec(window.location.hash);
    if (!m) return;
    history.replaceState(history.state, "", window.location.pathname + window.location.search);
    router.push(withFrom(m[1]!));
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  // The panel comes back beside a page: asked for by the address (#panel=…, after a reload), or kept pinned while
  // moving between pages.
  useEffect(() => {
    if (!docPath || panelOpen || inHistory) return;
    const besideHref = (show: string) => `${base}/beside?from=${encodeURIComponent(docPath)}&show=${encodeURIComponent(show)}`;
    const m = /^#panel=(assistant|needs-you|beside:(.+))$/.exec(window.location.hash);
    if (m) {
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
      router.push(m[2] ? besideHref(decodeURIComponent(m[2])) : withFrom(m[1]!));
      return;
    }
    const tab = localStorage.getItem("alembic.studio.panelOpen");
    if (localStorage.getItem("alembic.studio.panelPinned") !== "1" || !tab) return;
    if (tab === "assistant" || tab === "needs-you") { router.push(withFrom(tab)); return; }
    // A pinned "beside" opens the same relation for this page (its plan, its pair), when it has one.
    const want = tab.startsWith("beside:") ? tab.slice(7) : null;
    const known = new Set(p.outline ? [...p.outline.course, ...p.outline.units.flatMap((u) => u.items), ...p.outline.private].map((i) => i.path) : []);
    const rel = want ? relatedDocs(docPath, (x) => known.has(x), p.outline?.typeKey).find((r) => r.relation === want) : null;
    if (rel) router.push(besideHref(rel.path));
  }, [docPath]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page's name as shown here, for the assistant's scope ("The Periodic Table · Slides").
  useEffect(() => {
    if (!docPath || !here) return;
    try { sessionStorage.setItem(`alembic.here.${p.packageId}`, JSON.stringify({ path: docPath, label: here.unit ? `${here.unit} · ${here.label}` : here.label })); } catch { /* storage off */ }
  }, [docPath, here, p.packageId]);
  // Focus (⌘. or the bar's Focus button): every bar steps aside; ⌘. or the corner button brings them back. Esc stays
  // the editor's.
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    const onDot = (e: KeyboardEvent) => {
      if (e.key !== "." || e.shiftKey || e.altKey || !(/Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey)) return;
      e.preventDefault(); e.stopPropagation();
      setFocus((f) => !f);
    };
    window.addEventListener("keydown", onDot, true);
    return () => window.removeEventListener("keydown", onDot, true);
  }, []);
  // On a phone the bar has no room for "beside" or Focus: the More menu offers them.
  const knownPaths = useMemo(() => new Set(p.outline ? [...p.outline.course, ...p.outline.units.flatMap((u) => u.items), ...p.outline.private].map((i) => i.path) : []), [p.outline]);
  const phoneExtras = docPath && !inHistory ? (
    <>
      {relatedDocs(docPath, (x) => knownPaths.has(x), p.outline?.typeKey).map((r) => (
        <Link key={r.path} prefetch={false} href={`${base}/beside?from=${encodeURIComponent(docPath)}&show=${encodeURIComponent(r.path)}`} className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated">
          {r.label} beside
        </Link>
      ))}
      <button type="button" data-close onClick={() => setFocus(true)} className="rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated">Focus: only the page</button>
    </>
  ) : null;
  // Without a connection (Door F stage 2) what needs one says "offline" instead of failing.
  const online = useOnline();
  // Recent: each page opened, on this device.
  useEffect(() => { if (docPath && !inHistory) rememberRecent(p.packageId, docPath); }, [docPath, inHistory, p.packageId]);

  const outline = (
    <OutlinePanel
      ref={panel} outline={p.outline} base={base} current={docPath} pinned={pinned}
      onPin={() => pin(!pinned)} onClose={() => (pinned ? pin(false) : setOpen(false))} onGoto={openGoto}
    />
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas" data-testid="studio" data-focus={focus ? "on" : undefined}>
      {focus ? (
        <button type="button" onClick={() => setFocus(false)} className="fixed bottom-3 right-3 z-50 flex items-center gap-1.5 rounded-md border border-edge bg-surface px-2 py-1 text-xs text-muted opacity-60 shadow-sm transition-opacity hover:opacity-100 focus-visible:opacity-100" title={`Show the bars again (${modKey}.)`} data-testid="studio-unfocus">
          <Minimize2 aria-hidden className="size-3.5" />Show bars
        </button>
      ) : null}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-edge bg-surface px-2 text-sm sm:gap-3 sm:px-3">
        {/* A phone has no room for the rail (blind read 2026-11-15): its outline button leads the bar instead. */}
        <button
          type="button" className="rounded-md p-2 text-muted hover:bg-elevated hover:text-ink aria-pressed:text-accent sm:hidden"
          aria-pressed={open || pinned} aria-controls="studio-outline" title="Course outline" data-testid="studio-outline-toggle-phone"
          ref={phoneToggleRef} onClick={() => { if (pinned) { pin(false); setOpen(false); } else setOpen((v) => !v); }}
        >
          <PanelLeft aria-hidden className="size-[18px]" />
          <span className="sr-only">Course outline</span>
        </button>
        <Link href="/workspace" className="hidden shrink-0 items-center rounded-md p-1 hover:bg-elevated sm:flex" title="All your courses">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/orz.svg" alt="Alembic" className="h-5 w-auto" />
        </Link>
        <nav aria-label="Where you are" className="flex min-w-0 flex-1 items-center gap-1 text-muted">
          {/* On a phone only the page you're on shows; the course is one tap away in the outline. */}
          <Link href={`${base}/course`} prefetch={false} className={`${here ? "hidden xl:block" : section ? "hidden sm:block" : ""} min-w-[4rem] truncate py-0.5 font-serif text-[15px] leading-5 text-ink hover:text-accent`} title={p.title}>{p.title}</Link>
          {here ? (
            <>
              {here.unit ? <><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 xl:block" /><a href={`${base}/course`} className="hidden min-w-[3rem] truncate py-0.5 leading-5 hover:text-accent md:inline-block" title={here.unit}>{here.unit}</a></> : null}
              <ChevronRight aria-hidden className={`hidden size-3.5 shrink-0 ${here.unit ? "md:block" : "xl:block"}`} />
              {inHistory ? (
                <><a href={docHref(p.packageId, docPath!)} className="hidden truncate py-0.5 leading-5 hover:text-accent sm:inline-block">{here.label}</a><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" /><span className="truncate text-ink">History</span></>
              ) : <span className="shrink-0 whitespace-nowrap text-ink">{here.label}</span>}
            </>
          ) : section ? (
            <><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" /><span className="truncate text-ink">{section}</span></>
          ) : null}
        </nav>
        <button type="button" onClick={openGoto} className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 sm:inline-flex" title={`Go to a page or a section (${modKey}K)`} data-testid="studio-goto">
          <Search aria-hidden className="size-4" /><span className="hidden lg:inline">Go to…</span>
          <kbd className="hidden rounded border border-edge px-1 text-[10px] leading-4 text-muted lg:inline">{modKey}K</kbd>
        </button>
        {/* A page's own controls (a document: status, Share…, its page menu) come up here, so nothing sits between this bar and the page. */}
        <div id="studio-page-bar" className="flex min-w-0 shrink items-center gap-1.5" />
        {/* Offline: one short notice (the page's own changes are said by the editor's save words), and the buttons stay
            where they are, greyed: they need a connection (2026-11-12: they vanished and a second, long line came). */}
        {!online ? (
          <span className="shrink-0 rounded-full border border-warn px-2 text-xs leading-5 text-warn" data-testid="studio-offline" title="Offline. Pages you change are kept on this device and go to the course when you're back online. Needs you, the assistant, Publish, Share, History, Sources and People need a connection.">
            Offline
          </span>
        ) : null}
        {online ? (
        <Link href={withFrom("needs-you")} prefetch={false} replace={panelOpen} onClick={() => { if (!panelOpen && (docPath || here_)) setOpening("needs-you"); }} aria-current={panelOpen && pathname.endsWith("/needs-you") ? "page" : undefined} className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 aria-[current=page]:border-accent aria-[current=page]:text-accent sm:inline-flex" data-testid="studio-needs-you" title="Questions and decisions waiting for you">
          <Bell aria-hidden className="size-4" />
          <span className="hidden xl:inline">Needs you</span>
          {p.needsYou ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-[var(--accent-ink)]">{p.needsYou}</span> : null}
        </Link>
        ) : (
          <button type="button" disabled className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 sm:inline-flex" data-testid="studio-needs-you" title="Needs you needs a connection: you're offline">
            <Bell aria-hidden className="size-4" />
            <span className="hidden xl:inline">Needs you</span>
            {p.needsYou ? <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-[var(--accent-ink)]">{p.needsYou}</span> : null}
          </button>
        )}
        {online ? (
        <Link href={withFrom("assistant")} prefetch={false} replace={panelOpen} onClick={() => { if (!panelOpen && (docPath || here_)) setOpening("assistant"); }} aria-current={panelOpen && pathname.endsWith("/assistant") ? "page" : undefined} className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 aria-[current=page]:border-accent aria-[current=page]:text-accent sm:inline-flex" data-testid="studio-assistant" title="Ask the course assistant (⌘J)">
          <Sparkles aria-hidden className="size-4" />
          <span className="hidden xl:inline">Assistant</span>
        </Link>
        ) : (
          <button type="button" disabled className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 disabled:cursor-not-allowed disabled:opacity-50 sm:inline-flex" data-testid="studio-assistant" title="The assistant needs a connection: you're offline">
            <Sparkles aria-hidden className="size-4" />
            <span className="hidden xl:inline">Assistant</span>
          </button>
        )}
        {online ? <Link href={`${base}/publish`} prefetch={false} className={`btn ${canPublish ? "btn-primary" : "btn-ghost"} btn-sm hidden shrink-0 sm:inline-flex`} data-testid="studio-publish" title={canPublish ? undefined : "See what is on the website; the owner or deputy publishes"}>Publish…</Link>
          : <button type="button" disabled className={`btn ${canPublish ? "btn-primary" : "btn-ghost"} btn-sm hidden shrink-0 disabled:cursor-not-allowed disabled:opacity-50 sm:inline-flex`} data-testid="studio-publish" title="Publish needs a connection: you're offline">Publish…</button>}
        {docPath ? (
          <button type="button" onClick={() => setFocus(true)} className="btn btn-ghost btn-sm hidden shrink-0 lg:inline-flex" title={`Focus: only the page (${modKey}.)`} data-testid="studio-focus">
            <Maximize2 aria-hidden className="size-4" /><span className="sr-only">Focus</span>
          </button>
        ) : null}
        <MoreMenu base={base} packageId={p.packageId} online={online} hasPrivate={knownPaths.size > 0 && [...knownPaths].some((x) => x.startsWith("private/"))} handle={p.handle} theme={p.theme} onGoto={openGoto} phoneExtras={phoneExtras} />
      </header>

      <div className="relative flex min-h-0 flex-1">
        <nav aria-label="Course" className="hidden w-11 shrink-0 flex-col items-center gap-1 border-r border-edge bg-surface py-2 sm:flex">
          <button
            type="button" className="rounded-md p-2 text-muted hover:bg-elevated hover:text-ink aria-pressed:text-accent"
            aria-pressed={open || pinned} aria-controls="studio-outline" title="Course outline" data-testid="studio-outline-toggle"
            ref={toggleRef} onClick={() => { if (pinned) { pin(false); setOpen(false); } else setOpen((v) => !v); }}
          >
            <PanelLeft aria-hidden className="size-[18px]" />
            <span className="sr-only">Course outline</span>
          </button>
        </nav>
        {pinned ? <div className="absolute inset-y-0 left-0 z-30 w-72 max-w-[calc(100vw-1rem)] shrink-0 border-r border-edge bg-surface sm:static sm:max-w-none">{outline}</div> : null}
        {open && !pinned ? (
          <>
            <button type="button" aria-label="Close the outline" className="absolute inset-0 left-0 z-20 cursor-default bg-canvas/40 sm:left-11" onClick={closeOutline} />
            <div className="absolute inset-y-0 left-0 z-30 w-72 max-w-[calc(100vw-1rem)] sm:left-11 sm:max-w-[calc(100vw-3.5rem)] border-r border-edge bg-surface shadow-[4px_0_24px_-8px_rgb(0_0_0/0.35)] motion-safe:animate-[studio-slide_180ms_cubic-bezier(0.16,1,0.3,1)]">{outline}</div>
          </>
        ) : null}
        <div className="min-w-0 flex-1 overflow-auto pb-14 sm:pb-0" id="studio-page">{p.children}</div>
        {/* The phone's tabs (workspace UI v3 §9): the course, the page, the assistant, Needs you. */}
        <PhoneTabs base={base} pathname={pathname} docPath={docPath} panelOpen={panelOpen} needsYou={p.needsYou} packageId={p.packageId} online={online}
          onPanel={(tab) => { if (panelOpen) { router.replace(withFrom(tab)); return; } setOpening(tab); router.push(withFrom(tab)); }} />
        {opening && !panelOpen ? <StudioPanel packageId={p.packageId} tab={opening} from={null} placeholder><p className="px-4 py-4 text-sm text-muted">Opening…</p></StudioPanel> : null}
        <GotoPalette packageId={p.packageId} person={p.userId} outline={p.outline} open={goto} onClose={() => setGoto(false)} />
        <OfflineKeeping packageId={p.packageId} title={p.title} outline={p.outline} docPath={inHistory ? null : docPath} />
      </div>
    </div>
  );
}

const SECTION_LABEL: Record<string, string> = {
  course: "Overview", publish: "Publish", "needs-you": "Needs you", history: "History", people: "People", assistant: "Assistant", assets: "Assets", sources: "Sources",
  sharing: "Course sharing", suggestions: "Suggestions received",
};

function locate(o: StudioOutline, path: string): { unit: string | null; label: string } | null {
  for (const u of o.units) { const i = u.items.find((x) => x.path === path); if (i) return { unit: u.title, label: i.label }; }
  for (const i of [...o.course, ...(o.semester?.items ?? []), ...o.private]) if (i.path === path) return { unit: null, label: i.label };
  return { unit: null, label: path.split("/").pop() ?? path };
}

const OutlinePanel = ({ ref, outline, base, current, pinned, onPin, onClose, onGoto }: {
  ref: React.Ref<HTMLElement>; outline: StudioOutline | null; base: string; current: string | null; pinned: boolean; onPin: () => void; onClose: () => void; onGoto: () => void;
}) => {
  const unitOf = current && outline ? outline.units.find((u) => u.items.some((i) => i.path === current))?.slug ?? null : null;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(unitOf ? [unitOf] : []));
  useEffect(() => { if (unitOf) setExpanded((s) => new Set(s).add(unitOf)); }, [unitOf]);
  const toggle = (slug: string) => setExpanded((s) => { const n = new Set(s); if (n.has(slug)) n.delete(slug); else n.add(slug); return n; });
  return (
    <section ref={ref} id="studio-outline" aria-label="Course outline" className="flex h-full flex-col" data-testid="studio-outline">
      <div className="flex items-center gap-1 border-b border-edge-soft px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">
        <span className="flex-1">Outline</span>
        <button type="button" onClick={onGoto} className="rounded p-1 hover:bg-elevated hover:text-ink" title="Go to a page or a section (⌘K)">
          <Search aria-hidden className="size-3.5" /><span className="sr-only">Go to…</span>
        </button>
        <button type="button" onClick={onPin} className="rounded p-1 hover:bg-elevated hover:text-ink" title={pinned ? "Unpin the outline" : "Keep the outline open beside the page"}>
          {pinned ? <PinOff aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />}
          <span className="sr-only">{pinned ? "Unpin" : "Pin"}</span>
        </button>
        <button type="button" onClick={onClose} className="rounded p-1 hover:bg-elevated hover:text-ink" title="Close">
          <X aria-hidden className="size-3.5" /><span className="sr-only">Close</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 pb-16 text-sm sm:pb-2">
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
                    <span className="min-w-0 flex-1 truncate">{u.title}</span>
                    <UnitProgress items={u.items} />
                  </button>
                  {expanded.has(u.slug) ? <div className="ml-6 border-l border-edge-soft pl-1">{u.items.map((i) => <Item key={i.path} i={i} base={base} current={current} />)}</div> : null}
                </div>
              ))}
            </Group>
            {/* Always the five places (brief §4); an empty one says how it fills. */}
            <Group label={outline.semester?.title ? `This semester · ${outline.semester.title}` : "This semester"}>
              {!outline.semester ? <p className="px-2 py-1 text-muted">Pages for one semester (syllabus, schedule, exams) go here when semester pages are on: turn them on in the <Link prefetch={false} href={`${base}/course`} className="underline">course options</Link>.</p>
                : outline.semester.items.length ? outline.semester.items.map((i) => <Item key={i.path} i={i} base={base} current={current} />) : <p className="px-2 py-1 text-muted">Nothing yet.</p>}
            </Group>
            <Group label="Assets">
              <Link prefetch={false} href={`${base}/assets`} className="flex items-center gap-2 rounded-md px-2 py-1 text-ink hover:bg-elevated" data-testid="outline-assets">
                <span aria-hidden className="size-1.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{outline.assets === 1 ? "1 asset" : `${outline.assets} assets`}</span>
                <span className="text-xs text-faint">pictures and files</span>
              </Link>
            </Group>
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

function PhoneTabs({ base, pathname, docPath, panelOpen, needsYou, packageId, online, onPanel }: {
  base: string; pathname: string; docPath: string | null; panelOpen: boolean; needsYou: number; packageId: string; online: boolean; onPanel: (tab: "assistant" | "needs-you") => void;
}) {
  const [lastPage, setLastPage] = useState<string | null>(null);
  useEffect(() => { try { setLastPage((JSON.parse(localStorage.getItem(recentKey(packageId)) ?? "[]") as string[])[0] ?? null); } catch { setLastPage(null); } }, [packageId, pathname]);
  const page = docPath ?? lastPage;
  const on = (k: "course" | "page" | "assistant" | "needs-you") =>
    k === "assistant" ? panelOpen && pathname.endsWith("/assistant") : k === "needs-you" ? panelOpen && pathname.endsWith("/needs-you")
    : k === "course" ? pathname.endsWith("/course") && !panelOpen : Boolean(docPath) && !panelOpen;
  const cls = (k: Parameters<typeof on>[0]) => `flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[11px] ${on(k) ? "text-accent" : "text-muted"}`;
  return (
    <nav aria-label="Course tabs" className="fixed inset-x-0 bottom-0 z-50 flex border-t border-edge bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden" data-testid="phone-tabs">
      <a href={`${base}/course`} className={cls("course")} aria-current={on("course") ? "page" : undefined}><BookOpen aria-hidden className="size-5" />Course</a>
      {page ? <a href={docHref(packageId, page)} className={cls("page")} aria-current={on("page") ? "page" : undefined}><FileText aria-hidden className="size-5" />Page</a>
        : <span className={`${cls("page")} opacity-40`}><FileText aria-hidden className="size-5" />Page</span>}
      <button type="button" disabled={!online} onClick={() => onPanel("assistant")} className={`${cls("assistant")} disabled:opacity-50`} aria-pressed={on("assistant")}><Sparkles aria-hidden className="size-5" />{online ? "Assistant" : "Offline"}</button>
      <button type="button" disabled={!online} onClick={() => onPanel("needs-you")} className={`${cls("needs-you")} relative disabled:opacity-50`} aria-pressed={on("needs-you")}>
        <Bell aria-hidden className="size-5" />{online ? "Needs you" : "Offline"}
        {needsYou ? <span className="absolute right-[calc(50%-1.25rem)] top-0.5 rounded-full bg-accent px-1 text-[10px] font-semibold leading-4 text-[var(--accent-ink)]">{needsYou}</span> : null}
      </button>
    </nav>
  );
}

/**
 * A unit's progress in the outline: its website pages completed ("2/3"; all done in green), the same count as the
 * course overview's chapter cards (G9 blind run: the outline said 0/5 where the overview said 0 of 3). Planning pages,
 * kept off the website, aren't counted; the tooltip says so.
 */
function UnitProgress({ items }: { items: OutlineItem[] }) {
  const pages = items.filter((i) => i.state !== null && !i.planning);
  if (!pages.length) return null;
  const done = pages.filter((i) => i.state === "completed").length;
  const planning = items.filter((i) => i.state !== null && i.planning).length;
  const said = `${done} of ${pages.length} website page${pages.length === 1 ? "" : "s"} completed${planning ? ` (${planning} planning page${planning === 1 ? "" : "s"} not counted)` : ""}`;
  return <span className={`shrink-0 text-[11px] tabular-nums ${done === pages.length ? "text-ok" : "text-faint"}`} title={said}><span aria-hidden>{done}/{pages.length}</span><span className="sr-only">{said}</span></span>;
}

function MoreMenu({ base, packageId, online, hasPrivate, handle, theme, onGoto, phoneExtras }: { base: string; packageId: string; online: boolean; hasPrivate: boolean; handle: string | null; theme: "light" | "dark"; onGoto: () => void; phoneExtras?: React.ReactNode }) {
  const off = (label: string) => <span className="flex justify-between rounded-md px-2 py-1.5 text-muted" aria-disabled="true">{label}<span className="text-xs">offline</span></span>;
  return (
    <details className="relative shrink-0" data-popover data-testid="studio-more">
      <summary className="btn btn-ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden" title="More">
        <MoreHorizontal aria-hidden className="size-4" /><span className="sr-only">More</span>
      </summary>
      <div className="panel absolute right-0 z-50 mt-1 flex max-h-[calc(100dvh-4rem)] w-64 flex-col gap-0.5 overflow-y-auto p-1.5 text-sm shadow-lg">
        <span className="flex flex-col sm:hidden">
          <button type="button" data-close onClick={onGoto} className="rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated">Go to…</button>
          {phoneExtras}
          {online ? <MenuLink href={`${base}/publish`}>Publish…</MenuLink> : off("Publish…")}
        </span>
        <MenuLink href={`${base}/course`}>Course overview</MenuLink>
        {online ? <MenuLink href={`${base}/sharing`}>Course sharing</MenuLink> : off("Course sharing")}
        {online ? <MenuLink href={`${base}/people`}>People</MenuLink> : off("People")}
        {online ? <MenuLink href={`${base}/sources`}>Sources</MenuLink> : off("Sources")}
        <div className="my-1 border-t border-edge-soft" />
        <MenuLink href="/workspace">All your courses</MenuLink>
        <MenuLink href="/portal">Discover</MenuLink>
        <MenuLink href="/guide">Guide</MenuLink>
        {/* Switching the theme is a menu choice: the menu closes after it (G9 blind run). */}
        <div className="flex items-center justify-between px-2 py-1.5 text-ink">Theme <span data-close className="contents"><ThemeToggle initial={theme} /></span></div>
        <OfflineMenuSection packageId={packageId} hasPrivate={hasPrivate} />
        {/* Door F: the installed app (shown only where this browser can install it). */}
        <InstallAppButton look="menu" />
        <SignOutForm className="border-t border-edge-soft pt-1">
          <button type="submit" className="w-full rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated">Sign out{handle ? ` (${handle})` : ""}</button>
        </SignOutForm>
      </div>
    </details>
  );
}

function MenuLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link prefetch={false} href={href} className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated">{children}</Link>;
}
