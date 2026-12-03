/**
 * Offline courses (Door F stage 2, docs/specs/v3/offline-v3.md; design §7.7): which files of a course are kept on the
 * device, which courses stay, and when to ask for more room. Pure: no browser, no clock of its own.
 */
import { isPrivateFilesPath, isRecordsPath, isServerOnlyPath, normalizePath } from "@alembic/package-contract";
import { kindOfPath } from "@/lib/orz-editor/kit";

const MB = 1024 * 1024;
const DAY = 86_400_000;

/** The last five courses opened are kept without asking. */
export const AUTO_COURSES = 5;
/** What Alembic may use on a device until the person allows more. */
export const DEFAULT_ALLOWANCE = 100 * MB;
/** A course whose pictures take more than this is kept without them (pages still work). */
export const PICTURE_CUTOFF = 40 * MB;
/** A snapshot not brought up to date for this long is dropped, unless the course is marked Keep on this device. */
export const EXPIRY_MS = 30 * DAY;
/** Asked about more room once what is kept reaches this share of the allowance. */
export const ASK_AT = 0.8;
/** The larger allowances that may be offered. */
export const ROOM_STEPS = [250 * MB, 500 * MB, 1000 * MB] as const;

export interface KeptPage {
  /** The file's id in the course at the time it was kept (to fetch only what changed). */
  blob: string;
  /** The version the editor sends changes from (sha256 of the text). */
  version: string;
  text: string;
  private: boolean;
}

/** One course kept on this device. */
export interface CourseSnapshot {
  packageId: string;
  /** Who it was kept for: another person signing in on this device never sees it. */
  userId: string;
  title: string;
  /** Last opened online on this device (the five most recent are kept automatically). */
  openedAt: number;
  /** Last brought up to date (expiry counts from here). */
  savedAt: number;
  head: string;
  /** Marked "Keep on this device". */
  keep: boolean;
  /** "Also keep private pages" is on for this course. */
  instructor: boolean;
  /** The person may see private pages (decided by the course, not by this device). */
  mayPrivate: boolean;
  /** The studio's outline as it was, without what isn't kept. */
  outline: unknown;
  pages: Record<string, KeptPage>;
  pictures: { kept: boolean; paths: Record<string, string>; bytes: number; skipped?: "too-large" | "no-room" };
}

export interface OfflineSettings {
  id: "settings";
  allowance: number;
  /** The allowance at which the person said no to more room (asked again only after it changes). */
  declinedAt: number | null;
  /** Whose courses are kept here. */
  userId: string | null;
}

export const defaultSettings = (): OfflineSettings => ({ id: "settings", allowance: DEFAULT_ALLOWANCE, declinedAt: null, userId: null });

/**
 * Is this course file kept on the device? Text pages only; never records, sources or the server's own files;
 * private (instructor) pages only when turned on for the course and the person may see them.
 */
export function keepsText(path: string, o: { instructor: boolean; mayPrivate: boolean }): boolean {
  let p: string;
  try { p = normalizePath(path); } catch { return false; }
  if (!kindOfPath(p) || p.startsWith(".") || isServerOnlyPath(p) || isRecordsPath(p)) return false;
  if (p.startsWith("private/sources/")) return false; // Sources never (isServerOnlyPath says so too; kept explicit)
  if (p.startsWith("private/")) return o.instructor && o.mayPrivate;
  return true;
}

const PICTURE = /\.(png|jpe?g|gif|webp|svg|avif)$/i;

/** Is this course file a picture kept with the course (same private rule as pages)? */
export function keepsPicture(path: string, o: { instructor: boolean; mayPrivate: boolean }): boolean {
  let p: string;
  try { p = normalizePath(path); } catch { return false; }
  // The private files (any kind, up to 95 MB) are never kept offline, pictures among them too: only downloaded.
  if (!PICTURE.test(p) || p.startsWith(".") || isServerOnlyPath(p) || isRecordsPath(p) || p.startsWith("private/sources/") || isPrivateFilesPath(p)) return false;
  if (p.startsWith("private/")) return o.instructor && o.mayPrivate;
  return true;
}

const textBytes = (s: CourseSnapshot) => Object.values(s.pages).reduce((n, p) => n + p.text.length * 2, 0); // UTF-16 in the browser's store
export const courseBytes = (s: CourseSnapshot) => textBytes(s) + (s.pictures.kept ? s.pictures.bytes : 0);
export const usedBytes = (all: readonly CourseSnapshot[]) => all.reduce((n, s) => n + courseBytes(s), 0);

export const expired = (s: CourseSnapshot, now: number) => !s.keep && now - s.savedAt > EXPIRY_MS;

/**
 * What to let go, oldest first: expired snapshots; automatic courses beyond the five most recent; then, while what
 * is kept is over the allowance, the oldest automatic course (never `current`, the one being opened), and after that
 * the pictures of the oldest courses. A course marked Keep on this device is never dropped for room.
 */
export function prune(all: readonly CourseSnapshot[], o: { now: number; allowance: number; current?: string }): { drop: string[]; dropPictures: string[] } {
  const drop = new Set<string>();
  for (const s of all) if (s.packageId !== o.current && expired(s, o.now)) drop.add(s.packageId);
  const auto = all.filter((s) => !s.keep && !drop.has(s.packageId)).sort((a, b) => b.openedAt - a.openedAt);
  // The course being opened always counts among the five.
  const ordered = o.current ? [...auto.filter((s) => s.packageId === o.current), ...auto.filter((s) => s.packageId !== o.current)] : auto;
  for (const s of ordered.slice(AUTO_COURSES)) drop.add(s.packageId);
  const left = () => all.filter((s) => !drop.has(s.packageId));
  const dropPictures: string[] = [];
  const bytes = () => left().reduce((n, s) => n + (dropPictures.includes(s.packageId) ? textBytes(s) : courseBytes(s)), 0);
  for (const s of [...ordered].reverse()) {
    if (bytes() <= o.allowance) break;
    if (s.packageId === o.current || drop.has(s.packageId)) continue;
    drop.add(s.packageId);
  }
  const byAge = left().sort((a, b) => (a.packageId === o.current ? 1 : 0) - (b.packageId === o.current ? 1 : 0) || a.openedAt - b.openedAt);
  for (const s of byAge) {
    if (bytes() <= o.allowance) break;
    if (s.pictures.kept && s.pictures.bytes > 0) dropPictures.push(s.packageId);
  }
  return { drop: [...drop], dropPictures };
}

/** Are this course's pictures kept? Not past the 40 MB cut-off, nor when the course alone wouldn't fit the allowance. */
export function picturePlan(pictureBytes: number, o: { textBytes: number; allowance: number }): { kept: boolean; skipped?: "too-large" | "no-room" } {
  if (pictureBytes > PICTURE_CUTOFF) return { kept: false, skipped: "too-large" };
  if (o.textBytes + pictureBytes > o.allowance) return { kept: false, skipped: "no-room" };
  return { kept: true };
}

/**
 * "Keep more courses on this device?" (owner 2026-11-06): asked when what is kept reaches about 80% of the allowance,
 * offering larger allowances the browser says it can spare; never again at an allowance the person declined.
 * Returns the allowances to offer, or null when not to ask.
 */
export function roomOffer(o: { used: number; allowance: number; declinedAt: number | null; estimate?: { quota?: number; usage?: number } | null }): number[] | null {
  if (o.used < ASK_AT * o.allowance || o.declinedAt === o.allowance) return null;
  const larger = ROOM_STEPS.filter((s) => s > o.allowance);
  const q = o.estimate?.quota;
  // What the browser can still give, plus what Alembic already uses of it.
  const spare = typeof q === "number" ? Math.max(0, q - (o.estimate?.usage ?? 0)) + o.used : null;
  const fits = spare === null ? larger.slice(0, 1) : larger.filter((s) => s <= spare);
  return fits.length ? fits.slice(0, 2) : null;
}

/** "23 MB", "1.2 GB", "less than 1 MB". */
export function formatBytes(n: number): string {
  if (n < MB) return n <= 0 ? "0 MB" : "less than 1 MB";
  if (n < 1000 * MB) return `${Math.round(n / MB)} MB`;
  return `${(n / (1024 * MB)).toFixed(1).replace(/\.0$/, "")} GB`;
}
