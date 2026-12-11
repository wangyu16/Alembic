/** Times on course pages, in the course's time zone (RC.24: the server runs in UTC). One zone for now: the testing site's. */
export const COURSE_TIME_ZONE = "America/Chicago";

/**
 * The app's one date style (blind read 2026-11-15: credit, workspace, /p, Page menu and History each had their own):
 * a moment reads "Nov 13, 8:56 PM CST", a day "Nov 13, 2026", a time today "8:56 PM". `timeZone` omitted: the
 * reader's own (in the browser). LocalTime and LocalDate render these; plain text (the Page menu) calls them.
 */
export function timeText(at: string | number | Date, timeZone?: string): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", ...(timeZone ? { timeZone } : {}) });
}
export function dateText(at: string | number | Date, timeZone?: string): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...(timeZone ? { timeZone } : {}) });
}
export function clockText(at: string | number | Date, timeZone?: string): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
}

export function courseTime(at: string | number | Date): string {
  return timeText(at, COURSE_TIME_ZONE);
}
