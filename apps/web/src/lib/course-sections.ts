/**
 * The course's section pages (course-map-v3 §2, step 2a): each panel section heading opens one. Their addresses, their
 * names in the bar, and where the old overview's addresses land now (its tabs and tool panels were addressed by
 * `#options`, `?o=1`, `#front-page`, `#chapters`, `?c=1`, `#private` …; those links and bookmarks keep working).
 * Settings is no section page: it is part of the course home (owner 2026-12-06, "Settings joins the course name"),
 * addressed by `settingsHref`. Pure.
 */
export type Section = "course" | "chapters" | "semester" | "private" | "private/pages" | "private/exams" | "private/files" | "history";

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
  if (a === "history") return "History & snapshots";
  return undefined;
}

/** Where an old overview address lands: a section page (and a part in it), or Settings on the course home at a tab. */
export type LegacyTarget = { section: Section; hash?: string } | { settings: SettingsTab };

/**
 * Where an old overview address lands now: its query (`o=1`: Course options open; `c=1`: Chapters open) and its hash
 * (a tab or a tool panel, or a part inside one). Returns the section page and the part to show there, Settings (on the
 * course home) at the tab that holds the part, or null: the course home itself (no old part named, or a hash the studio
 * handles itself, e.g. `#panel=needs-you`).
 */
export function legacyOverviewTarget(hash: string, query: { o?: string | null; c?: string | null } = {}): LegacyTarget | null {
  const h = (() => { try { return decodeURIComponent(hash.replace(/^#/, "")); } catch { return ""; } })();
  if (h.startsWith("panel=")) return null;
  switch (h) {
    case "snapshots": return { section: "history" };
    case "chapters": return { section: "chapters" };
    case "add-chapters": return { section: "chapters", hash: "add-chapters" };
    case "removed-chapters": return { section: "chapters", hash: "removed-chapters" };
    case "private": case "instructor-only": return { section: "private" };
    case "this-semester": case "semester": return { section: "semester" };
    case "course-wide": case "course-wide-files": return { section: "course" };
    default: break;
  }
  const tab = h ? settingsTabForHash(h) : null;
  if (tab) return { settings: tab };
  if (query.o === "1") return { settings: "details" };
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
    case "details": case "options": case "course-options": case "course-details": case "course-title": case "licence": case "license": return "details";
    case "look": case "page-themes": case "front-page": return "look";
    case "website": case "semester-pages": case "course-website": return "website";
    case "editing": case "edit-returns": return "editing";
    case "computer": case "on-my-computer": case "handout": return "computer";
    default: return null;
  }
}

/**
 * Settings, on the course home (owner 2026-12-06), at a tab: `/workspace/<id>/course` + `?tab=<t>` (not for the first
 * tab) + `#settings`. A known part's anchor (`front-page`, `course-details`, `on-my-computer` …) only selects its tab,
 * and wins over `tab`.
 */
export function settingsHref(packageId: string, tab?: SettingsTab | null, part?: string): string {
  const t = (part ? settingsTabForHash(part) : null) ?? tab ?? null;
  return `/workspace/${packageId}/course${t && t !== "details" ? `?tab=${t}` : ""}#settings`;
}

/**
 * Back to Settings after an action, or on from an old address, with how it went: `?tab=<t>` always (so the course home
 * shows `m` inside Settings, near the controls: UI-3), then `&m=…`, then `#settings`. `part`: a part's anchor, for its tab.
 */
export function settingsReturnHref(packageId: string, tab?: SettingsTab | null, part?: string, message?: string): string {
  const t = (part ? settingsTabForHash(part) : null) ?? tab ?? "details";
  return `/workspace/${packageId}/course?tab=${t}${message ? `&m=${encodeURIComponent(message)}` : ""}#settings`;
}

/**
 * Where a file of the file drive is listed (file-drive-v3 §1), opened at its folder (`?folder=`): Private → Files, This
 * semester (its item's folder), else Pictures & media. For "back" from a file's History.
 */
export function filesPlaceHref(packageId: string, path: string): string {
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const at = (base: string, root: string, key = "folder") => (parent.startsWith(`${root}/`) ? `${base}?${key}=${encodeURIComponent(parent.slice(root.length + 1))}` : base);
  if (path.startsWith("private/files/")) return at(sectionHref(packageId, "private/files"), "private/files");
  const term = /^current\/([a-z0-9-]+)\/files\//.exec(path);
  if (term) return at(sectionHref(packageId, "semester"), `current/${term[1]}/files`);
  if (path.startsWith("private/")) return mediaHref(packageId);
  return at(mediaHref(packageId), path.split("/")[0]!);
}
