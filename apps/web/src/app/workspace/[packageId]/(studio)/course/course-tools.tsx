"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { History, Laptop, Settings2, SquarePen, X } from "lucide-react";

/**
 * The course overview's course-wide tools (owner 2026-11-27): icon buttons beside the course title (Course options,
 * Work on it on your computer, Snapshots) and beside the Chapters heading (Edit chapters: add, rename, move, remove;
 * owner 2026-11-27). Each opens its panel in the page, right under its buttons, one at a time; every panel stays in the
 * page while closed (a hand-out in progress, a half-typed form keep their state). The address opens one: #options,
 * #course-details, #on-my-computer, #snapshots, #chapters (#add-chapters, #removed-chapters).
 */
export type ToolId = "options" | "computer" | "snapshots" | "chapters";

const ICON = { options: Settings2, computer: Laptop, snapshots: History, chapters: SquarePen } as const;
/** The address part each panel answers to; the first is what the address shows while it is open. */
const HASHES: Record<ToolId, string[]> = {
  options: ["options", "course-options", "course-details", "page-themes", "front-page"],
  computer: ["on-my-computer", "computer"],
  snapshots: ["snapshots"],
  chapters: ["chapters", "add-chapters", "removed-chapters"],
};
const toolOfHash = (hash: string, ids: ToolId[]): ToolId | null => {
  const h = decodeURIComponent(hash.replace(/^#/, ""));
  return ids.find((id) => HASHES[id].includes(h)) ?? null;
};

export type Tool = {
  id: ToolId;
  /** Its name: the button's accessible name and its tooltip. */
  label: string;
  /** The panel is named by this element (e.g. the page heading right above it) instead of by `label`. */
  labelledBy?: string;
  /** Said after the name, in the tooltip and to a screen reader (e.g. "on your computer now"); a dot marks the button. */
  state?: string;
  panel: ReactNode;
};

/** The tooltip under an icon button: on hover and keyboard focus, kept inside the screen, Esc hides it. */
function IconToggle({ tool, open, onToggle, buttonRef, controls }: { tool: Tool; open: boolean; onToggle: () => void; buttonRef: (el: HTMLButtonElement | null) => void; controls: string }) {
  const Icon = ICON[tool.id];
  const [tip, setTip] = useState(false);
  const [shift, setShift] = useState(0);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const text = tool.state ? `${tool.label}: ${tool.state}` : tool.label;
  useLayoutEffect(() => {
    if (!tip || !tipRef.current) { setShift(0); return; }
    const r = tipRef.current.getBoundingClientRect();
    const room = document.documentElement.clientWidth - 8;
    const base = r.left - shift;
    setShift(base < 8 ? 8 - base : base + r.width > room ? room - (base + r.width) : 0);
  }, [tip]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        aria-label={text}
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setTip(true); }}
        onPointerLeave={() => setTip(false)}
        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setTip(true); }}
        onBlur={() => setTip(false)}
        onKeyDown={(e) => { if (e.key === "Escape" && tip) { e.stopPropagation(); setTip(false); } }}
        className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-transparent text-muted transition-colors hover:bg-elevated hover:text-ink aria-expanded:border-edge aria-expanded:bg-elevated aria-expanded:text-accent sm:size-9 pointer-coarse:size-11"
        data-testid={`tool-${tool.id}`}
      >
        <Icon aria-hidden className="size-5" strokeWidth={1.75} />
        {tool.state ? <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-accent ring-2 ring-canvas" /> : null}
      </button>
      {tip ? (
        <span
          ref={tipRef}
          aria-hidden
          role="presentation"
          style={{ transform: `translateX(calc(-50% + ${shift}px))` }}
          className="pointer-events-none absolute left-1/2 top-full z-30 mt-1.5 w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-md border border-edge bg-surface px-2 py-1 text-xs text-ink shadow-md"
        >
          {text}
        </span>
      ) : null}
    </span>
  );
}

/** One group of tools: its buttons (where `buttons` puts them) and their panels (where `panels` puts them). */
function useTools(tools: Tool[], initial: ToolId | null) {
  const ids = tools.map((t) => t.id);
  const [open, setOpen] = useState<ToolId | null>(initial && ids.includes(initial) ? initial : null);
  const buttons = useRef(new Map<ToolId, HTMLButtonElement | null>());
  const base = useId();
  const panelId = (id: ToolId) => `${base}-${id}`;
  // The address opens a panel: at load, and when a link in the page points at one.
  useEffect(() => {
    const fromHash = () => {
      const id = toolOfHash(window.location.hash, ids);
      if (!id) return;
      setOpen(id);
      // Once it shows, bring what the address names (or the panel) into view.
      requestAnimationFrame(() => {
        const name = decodeURIComponent(window.location.hash.slice(1));
        (document.getElementById(name) ?? document.getElementById(panelId(id)))?.scrollIntoView({ block: "start" });
      });
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback((id: ToolId | null, focusBack?: ToolId) => {
    setOpen(id);
    // The address says which panel is open, so a reload or a shared link opens it again.
    const here = toolOfHash(window.location.hash, ids);
    const url = window.location.pathname + window.location.search;
    if (id) history.replaceState(history.state, "", `${url}#${HASHES[id][0]}`);
    else if (here) history.replaceState(history.state, "", url);
    if (focusBack) buttons.current.get(focusBack)?.focus();
  }, [ids]);
  const bar = (
    <>
      {tools.map((t) => (
        <IconToggle key={t.id} tool={t} open={open === t.id} controls={panelId(t.id)}
          onToggle={() => set(open === t.id ? null : t.id)}
          buttonRef={(el) => { buttons.current.set(t.id, el); }} />
      ))}
    </>
  );
  const panels = tools.map((t) => (
    <section
      key={t.id}
      id={panelId(t.id)}
      hidden={open !== t.id}
      {...(t.labelledBy ? { "aria-labelledby": t.labelledBy } : { "aria-label": t.label })}
      // Esc closes it, except while typing or choosing (a half-typed field stays as it is either way).
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)) set(null, t.id); }}
      className="panel relative mt-4 min-w-0 p-4 pr-12"
      data-testid={`tool-panel-${t.id}`}
    >
      <button type="button" onClick={() => set(null, t.id)} aria-label={`Close ${t.label.toLowerCase()}`} title="Close"
        className="absolute right-1.5 top-1.5 inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-ink sm:size-9 pointer-coarse:size-11">
        <X aria-hidden className="size-4" />
      </button>
      {t.panel}
    </section>
  ));
  return { bar, panels };
}

/** The overview's head: the title with the course-wide tools beside it, what sits under it, then the open panel. */
export function CourseHead({ title, aside, below, tools, initial }: { title: ReactNode; aside?: ReactNode; below?: ReactNode; tools: Tool[]; initial: ToolId | null }) {
  const { bar, panels } = useTools(tools, initial);
  return (
    <>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {/* The buttons stay beside the title, centred on its first line; a long title wraps its own words. */}
          <div className="flex items-start gap-x-1 pb-1.5 sm:gap-x-3 sm:pb-0 pointer-coarse:pb-1.5">
            {title}
            {tools.length ? <div className="flex h-[2.1rem] shrink-0 items-center" role="group" aria-label="Course-wide" data-testid="course-tools">{bar}</div> : null}
          </div>
          {below}
        </div>
        {aside}
      </div>
      {panels}
    </>
  );
}

/** The Chapters heading, its Edit chapters button beside it and that panel under it. */
export function ChaptersHead({ tool, initial, children }: { tool: Tool | null; initial: boolean; children?: ReactNode }) {
  // The panel has no title of its own: the heading right above names it (owner 2026-11-27).
  const heading = useId();
  const { bar, panels } = useTools(tool ? [{ ...tool, labelledBy: heading }] : [], initial ? "chapters" : null);
  return (
    <div className="mt-8" data-testid="chapters-head">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 id={heading} className="text-lg font-medium text-ink">Chapters</h2>
        {tool ? <div className="-my-2 flex items-center">{bar}</div> : null}
        {children}
      </div>
      {panels}
    </div>
  );
}
