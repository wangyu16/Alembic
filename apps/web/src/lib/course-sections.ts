/**
 * The course's section pages (course-map-v3 §2, step 2a): each panel section heading opens one. Their addresses, their
 * names in the bar, and where the old overview's addresses land now (its tabs and tool panels were addressed by
 * `#options`, `?o=1`, `#front-page`, `#chapters`, `?c=1`, `#private` …; those links and bookmarks keep working). Pure.
 */
export type Section = "course" | "chapters" | "semester" | "private" | "private/pages" | "private/exams" | "private/files" | "settings" | "history";

/** A section page's address (`chapter`: one chapter's page). */
export function sectionHref(packageId: string, s: Section, chapter?: string): string {
  const base = `/workspace/${packageId}/s/${s}`;
  return s === "chapters" && chapter ? `${base}/${encodeURIComponent(chapter)}` : base;
}

/** Pictures & media: the course's assets page (it was there before the section pages). */
export const mediaHref = (packageId: string) => `/workspace/${packageId}/assets`;

/** A section's name in the bar ("Private › Files"), from the part of the address after `/s/`. */
export function sectionLabel(rest: string, unitsLabel = "Chapters", chapterTitle?: (slug: string) => string | undefined): string | undefined {
  const [a, b] = rest.split("/").map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  if (a === "course") return "Course";
  if (a === "chapters") return b ? `${unitsLabel} › ${chapterTitle?.(b) ?? b}` : unitsLabel;
  if (a === "semester") return "This semester";
  if (a === "private") return b === "pages" ? "Private › Pages" : b === "exams" ? "Private › Exams" : b === "files" ? "Private › Files" : "Private";
  if (a === "settings") return "Settings";
  if (a === "history") return "History & snapshots";
  return undefined;
}

/**
 * Where an old overview address lands now: its query (`o=1`: Course options open; `c=1`: Chapters open) and its hash
 * (a tab or a tool panel, or a part inside one). Returns the section page and the part to show there, or null: the
 * course home itself (no old part named, or a hash the studio handles itself, e.g. `#panel=needs-you`).
 */
export function legacyOverviewTarget(hash: string, query: { o?: string | null; c?: string | null } = {}): { section: Section; hash?: string } | null {
  const h = (() => { try { return decodeURIComponent(hash.replace(/^#/, "")); } catch { return ""; } })();
  if (h.startsWith("panel=")) return null;
  switch (h) {
    case "options": case "course-options": return { section: "settings" };
    case "course-details": return { section: "settings", hash: "course-details" };
    case "page-themes": return { section: "settings", hash: "page-themes" };
    case "front-page": return { section: "settings", hash: "front-page" };
    case "on-my-computer": case "computer": return { section: "settings", hash: "on-my-computer" };
    case "snapshots": return { section: "history" };
    case "chapters": return { section: "chapters" };
    case "add-chapters": return { section: "chapters", hash: "add-chapters" };
    case "removed-chapters": return { section: "chapters", hash: "removed-chapters" };
    case "private": case "instructor-only": return { section: "private" };
    case "this-semester": case "semester": return { section: "semester" };
    case "course-wide": case "course-wide-files": return { section: "course" };
    default: break;
  }
  if (query.o === "1") return { section: "settings" };
  if (query.c === "1") return { section: "chapters" };
  return null;
}

/** Settings' tabs (course-map-v3 §2: Details & licence · Look · Website · Editing · On your computer), in order. */
export const SETTINGS_TABS = [
  { id: "details", label: "Details & licence" },
  { id: "look", label: "Look" },
  { id: "website", label: "Website" },
  { id: "editing", label: "Editing" },
  { id: "computer", label: "On your computer" },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/** The tab named in `?tab=` (anything else: the first tab). */
export function settingsTabOf(raw: unknown): SettingsTab {
  return SETTINGS_TABS.find((t) => t.id === raw)?.id ?? "details";
}

/**
 * The tab that holds a part named by a hash (the old overview's and Course options' anchors, which links, bookmarks and
 * actions still use: `#course-details`, `#page-themes`, `#front-page`, `#on-my-computer` …), or null for a hash that
 * names no part of Settings.
 */
export function settingsTabForHash(hash: string): SettingsTab | null {
  const h = (() => { try { return decodeURIComponent(hash.replace(/^#/, "")); } catch { return ""; } })();
  switch (h) {
    case "details": case "course-details": case "course-title": case "licence": case "license": return "details";
    case "look": case "page-themes": case "front-page": return "look";
    case "website": case "semester-pages": case "course-website": return "website";
    case "editing": case "edit-returns": return "editing";
    case "computer": case "on-my-computer": return "computer";
    default: return null;
  }
}

/** Settings at a tab (and a part in it, by its anchor). The tab of a known anchor wins over `tab`. */
export function settingsHref(packageId: string, tab?: SettingsTab | null, hash?: string): string {
  const t = (hash ? settingsTabForHash(hash) : null) ?? tab ?? null;
  return `${sectionHref(packageId, "settings")}${t && t !== "details" ? `?tab=${t}` : ""}${hash ? `#${hash}` : ""}`;
}
