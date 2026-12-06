"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * The course's files in one box with tabs (owner 2026-12-03): Course-wide files (first, selected at the start),
 * Private, and This semester (only while semester pages are on). WAI-ARIA tabs: the selected tab is the one in the
 * Tab order; Left/Right move between tabs (and select them), Home/End go to the first/last. Every panel stays in the
 * page while another is shown (a half-typed form keeps its text). The address selects one: #course-wide, #private,
 * #this-semester (also #course-wide-files, #instructor-only, #semester); choosing a tab puts its name in the address
 * unless the address names something else (an open course tool).
 */
export type FilesTabId = "course-wide" | "private" | "this-semester";

/** The address parts each tab answers to; the first is what the address shows while it is selected. */
const HASHES: Record<FilesTabId, string[]> = {
  "course-wide": ["course-wide", "course-wide-files"],
  private: ["private", "instructor-only"],
  "this-semester": ["this-semester", "semester"],
};
const ALL = Object.values(HASHES).flat();
const hashName = () => {
  try { return decodeURIComponent(window.location.hash.replace(/^#/, "")); } catch { return ""; }
};

export type FilesTab = {
  id: FilesTabId;
  /** Its name, without the count. */
  label: string;
  count: number;
  /** The panel's test id kept from when each was a section of its own (tests rely on them). */
  testId: string;
  panel: ReactNode;
};

export function FilesTabs({ tabs }: { tabs: FilesTab[] }) {
  const ids = tabs.map((t) => t.id);
  const [selected, setSelected] = useState<FilesTabId>(ids[0] ?? "course-wide");
  const box = useRef<HTMLElement | null>(null);
  const buttons = useRef(new Map<FilesTabId, HTMLButtonElement | null>());
  const base = useId();
  const tabId = (id: FilesTabId) => `${base}-tab-${id}`;
  const panelId = (id: FilesTabId) => `${base}-panel-${id}`;

  // The address selects a tab: at load, and when a link in the page points at one.
  useEffect(() => {
    const fromHash = () => {
      const name = hashName();
      const id = ids.find((x) => HASHES[x].includes(name));
      if (!id) return;
      setSelected(id);
      requestAnimationFrame(() => box.current?.scrollIntoView({ block: "start" }));
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = useCallback((id: FilesTabId, focus: boolean) => {
    setSelected(id);
    if (focus) buttons.current.get(id)?.focus();
    // The address follows (a reload or a shared link shows the same tab), never over another part of the page's address.
    const name = hashName();
    if (name && !ALL.includes(name)) return;
    const url = window.location.pathname + window.location.search;
    history.replaceState(history.state, "", id === ids[0] ? url : `${url}#${HASHES[id][0]}`);
  }, [ids]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = ids.indexOf(selected);
    const to = e.key === "ArrowRight" ? (at + 1) % ids.length
      : e.key === "ArrowLeft" ? (at - 1 + ids.length) % ids.length
      : e.key === "Home" ? 0
      : e.key === "End" ? ids.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    choose(ids[to]!, true);
  };

  return (
    <section ref={box} className="panel mt-6 scroll-mt-20" aria-labelledby={`${base}-h`} data-testid="course-files">
      <h2 id={`${base}-h`} className="sr-only">Course files</h2>
      <div role="tablist" aria-labelledby={`${base}-h`} onKeyDown={onKeyDown} className="flex border-b border-edge-soft px-1 sm:gap-1 sm:px-3">
        {tabs.map((t) => {
          const on = t.id === selected;
          return (
            <button
              key={t.id}
              ref={(el) => { buttons.current.set(t.id, el); }}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={on}
              aria-controls={panelId(t.id)}
              tabIndex={on ? 0 : -1}
              onClick={() => choose(t.id, false)}
              className={`-mb-px inline-flex min-h-11 min-w-0 flex-auto items-center justify-center rounded-t-md border-b-2 px-1 py-1.5 text-center text-sm leading-snug transition-colors sm:min-h-10 sm:flex-none sm:px-3 pointer-coarse:min-h-11 ${on ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:bg-elevated hover:text-ink"}`}
              data-testid={`tab-${t.id}`}
            >
              {/* On a phone the count sits under the name and the tabs share the width (each by its name), so the names fit. */}
              <span className="flex flex-col items-center sm:block">
                <span>{t.label}</span>{" "}
                <span className={`whitespace-nowrap text-xs tabular-nums sm:text-sm ${on ? "text-muted" : ""}`}>({t.count})</span>
              </span>
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tabpanel"
          id={panelId(t.id)}
          aria-labelledby={tabId(t.id)}
          tabIndex={0}
          hidden={t.id !== selected}
          className="rounded-b-[inherit] p-4"
          data-testid={`tabpanel-${t.id}`}
        >
          <div data-testid={t.testId}>{t.panel}</div>
        </div>
      ))}
    </section>
  );
}
