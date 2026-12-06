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
