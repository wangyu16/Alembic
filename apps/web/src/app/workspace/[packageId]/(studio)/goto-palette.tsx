"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, FileText, Hash, LayoutList, Search } from "lucide-react";
import { docHref } from "@/lib/studio";
import type { StudioOutline } from "@/lib/studio-outline";
import { gotoIndexKey, withNewest, type GotoIndex } from "@/lib/goto-live";
import { gotoPlaces, matchPlaces, score } from "@/lib/goto-places";

/**
 * Go to… (workspace UI v3 §4, ⌘K): every page of the course by its name, every section by its heading, and the course
 * home and section pages (course-map-v3 §2: Course, Chapters, This semester while the website is on, Pictures & media,
 * Private, Settings, History & snapshots; `lib/goto-places`); with nothing typed, the pages opened last (Recent). A
 * chosen page opens on its own (a full load: each document page has its own script policy).
 */
type Entry = { kind: "page" | "section" | "recent" | "place"; path: string; label: string; where: string; section?: string; href?: string };

const RECENT_MAX = 8;
export const recentKey = (packageId: string) => `alembic.recent.${packageId}`;

/** Remember a page as opened (newest first, at most 8, on this device). */
export function rememberRecent(packageId: string, path: string) {
  try {
    const key = recentKey(packageId);
    const list = (JSON.parse(localStorage.getItem(key) ?? "[]") as string[]).filter((p) => p !== path);
    localStorage.setItem(key, JSON.stringify([path, ...list].slice(0, RECENT_MAX)));
  } catch { /* storage off: Recent stays empty */ }
}

type Index = GotoIndex;
const FRESH_MS = 15 * 60_000;

/**
 * The course's sections for Go to…, kept for this browser session; fetched once in the background. `at`: when it was
 * read (pages saved since are put in by `withNewest`, with the open page as it is on screen).
 */
export async function loadGotoIndex(packageId: string, person: string, force = false): Promise<{ at: number; pages: Index } | null> {
  try {
    const kept = JSON.parse(sessionStorage.getItem(gotoIndexKey({ packageId, person })) ?? "null") as { at: number; pages: Index } | null;
    if (kept && !force && Date.now() - kept.at < FRESH_MS) return kept;
  } catch { /* nothing kept */ }
  const r = await fetch(`/workspace/${encodeURIComponent(packageId)}/goto`, { cache: "no-store" }).then((x) => x.json() as Promise<{ ok: boolean; pages?: Index }>).catch(() => null);
  if (!r?.ok || !r.pages) return null;
  const read = { at: Date.now(), pages: r.pages };
  try { sessionStorage.setItem(gotoIndexKey({ packageId, person }), JSON.stringify(read)); } catch { /* too large or off: fine */ }
  return read;
}

/** Every page of the outline with its name and where it sits ("Gases" for a study guide). */
function outlinePages(o: StudioOutline | null): Map<string, { label: string; where: string }> {
  const m = new Map<string, { label: string; where: string }>();
  if (!o) return m;
  for (const i of o.course) m.set(i.path, { label: i.label, where: "Course" });
  for (const u of o.units) for (const i of u.items) m.set(i.path, { label: i.label, where: u.title });
  for (const i of o.semester?.items ?? []) m.set(i.path, { label: i.label, where: "This semester" });
  for (const t of o.semester?.earlier ?? []) for (const i of t.items) m.set(i.path, { label: i.label, where: `Earlier semesters · ${t.title}` });
  for (const t of o.semester?.upcoming ?? []) for (const i of t.items) m.set(i.path, { label: i.label, where: `Upcoming semesters · ${t.title}` });
  for (const i of o.private) m.set(i.path, { label: i.label, where: "Private" });
  return m;
}

export function GotoPalette({ packageId, person, outline, open, onClose }: { packageId: string; person: string; outline: StudioOutline | null; open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [read, setRead] = useState<{ at: number; pages: Index } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const [recent, setRecent] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const pages = useMemo(() => outlinePages(outline), [outline]);
  const places = useMemo(() => gotoPlaces(packageId, { semester: !!outline?.semester, unitsLabel: outline?.unitsLabel }), [packageId, outline]);

  // Closing gives the cursor back where it was (also inside the editor's text).
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) {
      const b = before.current; before.current = null;
      // In the editor (its shadow root holds the real cursor), the editor puts it back itself.
      if (b?.closest("[data-testid=orz-editor-host]")) setTimeout(() => window.dispatchEvent(new Event("studio:editor-focus")), 0);
      else if (b?.isConnected) setTimeout(() => b.focus({ preventScroll: true }), 0);
      return;
    }
    before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setQ(""); setActive(0);
    try { setRecent(JSON.parse(localStorage.getItem(recentKey(packageId)) ?? "[]") as string[]); } catch { setRecent([]); }
    setTimeout(() => input.current?.focus(), 0);
    // The sections: kept for the session (fetched quietly when the course opened), else read now.
    // (Read again once it is old: the studio stays open across pages.)
    if ((read === null || Date.now() - read.at >= FRESH_MS) && state !== "loading") {
      setState("loading");
      void loadGotoIndex(packageId, person).then((r) => { if (r) { setRead(r); setState("idle"); } else setState(read ? "idle" : "failed"); });
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // The course's index, with the page open in the editor as it is now and the pages saved since it was read (a heading
  // saved moments ago is found at once, also after a reload).
  const index = useMemo(() => (open ? withNewest({ packageId, person }, read?.pages ?? null, read?.at ?? 0) : null), [open, packageId, person, read]);
  const entries = useMemo<Entry[]>(() => {
    const name = (path: string) => pages.get(path) ?? { label: index?.find((p) => p.path === path)?.title ?? path.split("/").pop()!, where: "" };
    const query = q.trim();
    if (!query) return recent.filter((p) => pages.has(p)).map((p) => ({ kind: "recent", path: p, ...name(p) }));
    const found: Array<Entry & { s: number }> = matchPlaces(places, query).map((p) => ({ kind: "place", path: p.href, href: p.href, label: p.label, where: "", s: p.s }));
    const titles = new Map((index ?? []).map((p) => [p.path, p.title]));
    for (const [path, n] of pages) {
      const s = Math.max(score(`${n.label} ${n.where}`, query) + 1, score(titles.get(path) ?? "", query));
      if (s > 1) found.push({ kind: "page", path, label: n.label, where: n.where, s: s + 2 });
    }
    for (const p of index ?? []) {
      const n = name(p.path);
      const where = `${n.where ? `${n.where} · ` : ""}${n.label}`;
      for (const h of p.sections) {
        // The heading's own words first; else the heading with its chapter and page ("partial pressure gases").
        const own = score(h, query);
        const s = own || (score(`${h} ${where}`, query) ? 0.5 : 0);
        // Among equals, the heading closest to what was typed (shortest) first.
        if (s) found.push({ kind: "section", path: p.path, label: h, where, section: h, s: s - Math.min(h.length, 200) / 1000 });
      }
    }
    return found.sort((a, b) => b.s - a.s);
  }, [q, recent, pages, index, places]);

  const SHOWN = 40;
  const more = entries.length > SHOWN ? entries.length - SHOWN : 0;
  useEffect(() => { setActive(0); }, [q]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-k="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  if (!open) return null;
  // A section opens its page there (the page shows that heading once it is ready). On the page already open, nothing
  // reloads: Go to… closes and the editor shows the section, with the cursor in it (D-134).
  const go = (e: Entry | undefined) => {
    if (!e) return;
    // A section page or the course home: opened there (on that page already, Go to… just closes).
    if (e.href) {
      if (new URL(e.href, window.location.href).pathname === window.location.pathname) { onClose(); return; }
      window.location.assign(e.href);
      return;
    }
    const href = docHref(packageId, e.path);
    const here = new URL(href, window.location.href).pathname === window.location.pathname;
    if (!here) { window.location.assign(href + (e.section ? `#goto=${encodeURIComponent(e.section)}` : "")); return; }
    if (e.section) before.current = null; // the editor takes the cursor to the section itself
    onClose();
    if (e.section) window.location.assign(`#goto=${encodeURIComponent(e.section)}`); // same page: the editor follows the hash
  };
  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === "Escape") { ev.preventDefault(); onClose(); }
    else if (ev.key === "ArrowDown") { ev.preventDefault(); setActive((a) => Math.min(a + 1, Math.min(entries.length, SHOWN) - 1)); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (ev.key === "Enter") { ev.preventDefault(); go(entries[active]); }
  };
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-canvas/50 px-2 pt-[10vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} data-testid="goto">
      <div role="dialog" aria-modal="true" aria-label="Go to a page" className="panel w-full max-w-xl overflow-hidden shadow-2xl" onKeyDown={onKey}>
        <div className="flex items-center gap-2 border-b border-edge px-3">
          <Search aria-hidden className="size-4 shrink-0 text-muted" />
          <input
            ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Go to a page, a section or a part of the course…"
            className="min-w-0 flex-1 bg-transparent py-3 text-[15px] text-ink outline-none placeholder:text-faint"
            role="combobox" aria-expanded="true" aria-controls="goto-list" aria-activedescendant={entries.length ? `goto-${active}` : undefined}
          />
          <kbd className="hidden rounded border border-edge px-1.5 text-[11px] text-muted sm:inline">Esc</kbd>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-sm text-muted hover:text-ink sm:hidden">Close</button>
        </div>
        <ul ref={list} id="goto-list" role="listbox" className="max-h-[60vh] overflow-auto p-1.5">
          {!q.trim() && entries.length ? <li className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted" role="presentation">Recent</li> : null}
          {entries.slice(0, SHOWN).map((e, k) => {
            const Icon = e.kind === "section" ? Hash : e.kind === "recent" ? Clock : e.kind === "place" ? LayoutList : FileText;
            return (
              <li key={`${e.kind}:${e.path}:${e.section ?? ""}`} id={`goto-${k}`} data-k={k} role="option" aria-selected={k === active}
                className={`flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 sm:py-2 ${k === active ? "bg-elevated text-ink" : "text-ink"}`}
                onMouseMove={() => setActive(k)} onClick={() => go(e)}>
                <Icon aria-hidden className="size-4 shrink-0 self-start text-muted sm:self-center" />
                <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
                  <span className="min-w-0 truncate sm:flex-1">{e.label}</span>
                  {e.where ? <span className="min-w-0 truncate text-xs text-muted sm:max-w-[40%] sm:shrink-0">{e.where}</span> : null}
                </span>
              </li>
            );
          })}
          {!entries.length ? (
            <li className="px-2 py-3 text-sm text-muted" role="presentation">
              {!q.trim() ? "Pages you open show here. Type to find any page or section."
                : state === "loading" ? "Looking through the sections…" : state === "failed" ? "No page by that name. Sections can't be searched right now." : "Nothing by that name."}
            </li>
          ) : null}
          {more ? <li className="px-2 py-1.5 text-xs text-muted" role="presentation">{more} more: type more words to narrow the list.</li> : null}
          {q.trim() && state === "loading" && entries.length ? <li className="px-2 py-1.5 text-xs text-muted" role="presentation">Still looking through the sections…</li> : null}
        </ul>
      </div>
    </div>
  );
}
