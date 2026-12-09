/**
 * The course-website add-on (Alembic docs/specs/v3/course-website-addon.md): a home page, a per-term "This semester"
 * folder for any files (recommended pages offered as starters), and a private Exams folder. A small side package
 * within Alembic (owner, 2026-10-30), kept as data: its row in the add-on registry is `addons.ts`. Pure.
 */
import { breakBraces } from "./title-text";
import { TERM_FORM_STARTERS } from "./term-forms";

export const COURSE_WEBSITE = "course-website";

export const HOME_PAGE = "home.md";
export const TERM_ROOT = "current";
export const EXAMS_FOLDER = "private/exams";
/**
 * Past exams released to students (owner 2026-12-05): public pages of a term, in its folder's \`past-exams/\`; on the
 * website with the term. The exams themselves (and answer keys) are private: EXAMS_FOLDER, listed under Private.
 */
export const PAST_EXAMS_FOLDER = "past-exams";

/** The recommended term pages, offered as one-click starters (nothing is required). */
export const TERM_STARTERS: ReadonlyArray<{ id: string; label: string; file: string; body: string }> = [
  { id: "syllabus", label: "Syllabus", file: "syllabus.md", body: "## Course description\n\n## Learning goals\n\n## Materials\n\n## Grading\n\n## Policies\n" },
  // The structured kinds start in their documented shape (term-forms.ts, owner 2026-12-09), so their form opens them.
  { id: "schedule", label: "Schedule", file: "schedule.md", body: TERM_FORM_STARTERS.schedule },
  { id: "announcements", label: "Announcements", file: "announcements.md", body: TERM_FORM_STARTERS.announcements },
  { id: "assignments", label: "Assignments", file: "assignments.md", body: TERM_FORM_STARTERS.assignments },
  { id: "office-hours", label: "Office hours", file: "office-hours.md", body: TERM_FORM_STARTERS["office-hours"] },
];

const oneLine = (t: string) => breakBraces(t.replace(/[\r\n]+/g, " ")).trim().slice(0, 200);
const page = (title: string, uid: string, body: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${oneLine(title)}\nuid: ${uid}\n}}\n\n# ${oneLine(title)}\n\n${body}`;

export function homePageStarter(courseTitle: string, uid: string): string {
  return page(courseTitle || "Welcome", uid, "Welcome to the course. Say who it is for, how to use these materials, and where to start.\n\nThis semester's syllabus, schedule and announcements are listed below.\n");
}
export function termPageStarter(label: string, termTitle: string, uid: string, body = ""): string {
  return page(`${label} — ${termTitle}`, uid, body);
}

/**
 * A term's slug from its title ("Fall 2026" → "fall-2026", "Été 2026" → "ete-2026"): letters' accents dropped (NFKD, as
 * item ids), at most 60 characters with no hyphen left at the cut (closed-loop round 1, O-L1); "term" when nothing is
 * left (a title in a script without Latin letters: `freeTermSlug` makes it unique).
 */
export function termSlug(title: string): string {
  return String(title ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "term";
}

/** A new term's slug, free among `taken` (the terms' slugs, the folders in use, the terms kept in Private): "-2", "-3" … */
export function freeTermSlug(title: string, taken: ReadonlySet<string>): string {
  const base = termSlug(title).slice(0, 55).replace(/-+$/, "") || "term";
  let slug = termSlug(title);
  for (let n = 2; taken.has(slug) && n < 1000; n++) slug = `${base}-${n}`;
  return slug;
}

/** The term folder of a term. */
export const termFolder = (slug: string) => `${TERM_ROOT}/${slug}/`;

/** The term a path belongs to (`current/<slug>/…`), if any. */
export function termOfPath(path: string): string | null {
  const m = /^current\/([a-z0-9]+(?:-[a-z0-9]+)*)\//.exec(path);
  return m ? m[1]! : null;
}
