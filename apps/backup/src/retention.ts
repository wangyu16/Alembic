/**
 * Backup names and retention (S6 minimal-cost plan: 30 daily + 12 monthly). Pure.
 *
 * One backup run writes objects that share one UTC stamp:
 *   db/20261121T031700Z.dump.age        the database (pg_dump custom format, age-encrypted)
 *   journal/20261121T031700Z.jsonl.age  the gateway's unrecorded-usage journal (when there is one)
 * Retention works on stamps: a stamp is kept when it is the newest of one of the 30 most recent days that have a
 * backup, or the oldest of one of the 12 most recent months that have one. Every object of a dropped stamp is deleted.
 * Objects that don't follow the pattern (e.g. `keep/old-production-final.dump.age`, the cut-over's permanent record)
 * are never selected.
 */

export const DAILY_KEEP = 30;
export const MONTHLY_KEEP = 12;

const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const OBJECT = /^(db|journal)\/(\d{8}T\d{6}Z)\.(dump|jsonl)\.age$/;

/** `20261121T031700Z` for a date (UTC, whole seconds). */
export function stampOf(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** The date a stamp stands for, or null when it isn't one. */
export function dateOfStamp(stamp: string): Date | null {
  const m = STAMP.exec(stamp);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
  return stampOf(d) === stamp ? d : null; // refuses 20261340T…
}

export const dbKey = (stamp: string) => `db/${stamp}.dump.age`;
export const journalKey = (stamp: string) => `journal/${stamp}.jsonl.age`;

/** The stamp of one of our objects, or null for anything else. */
export function stampOfKey(key: string): string | null {
  const m = OBJECT.exec(key);
  if (!m) return null;
  const kindOk = (m[1] === "db" && m[3] === "dump") || (m[1] === "journal" && m[3] === "jsonl");
  return kindOk && dateOfStamp(m[2]!) ? m[2]! : null;
}

export interface Retention {
  /** Stamps kept, newest first. */
  keep: string[];
  /** Object keys to delete. */
  remove: string[];
}

/**
 * Which objects to delete. `mustKeep` (the run that just finished) has to be among those kept, or nothing is deleted
 * (a clock or naming fault must never cost a backup).
 */
export function selectRetention(keys: readonly string[], opts: { daily?: number; monthly?: number; mustKeep?: string } = {}): Retention {
  const daily = opts.daily ?? DAILY_KEEP;
  const monthly = opts.monthly ?? MONTHLY_KEEP;
  const byStamp = new Map<string, string[]>();
  for (const k of keys) {
    const s = stampOfKey(k);
    if (s) byStamp.set(s, [...(byStamp.get(s) ?? []), k]);
  }
  // Only stamps that have a database dump count as backups; a journal alone (a run that failed half-way) goes with
  // the rules below like any other stamp, but never makes a day or a month "covered".
  const stamps = [...byStamp.keys()].sort(); // the stamp format sorts by time
  const withDb = stamps.filter((s) => byStamp.get(s)!.some((k) => k.startsWith("db/")));
  const keep = new Set<string>();

  const newestPerDay = new Map<string, string>();
  for (const s of withDb) newestPerDay.set(s.slice(0, 8), s); // ascending: the last one wins
  for (const day of [...newestPerDay.keys()].sort().reverse().slice(0, daily)) keep.add(newestPerDay.get(day)!);

  const oldestPerMonth = new Map<string, string>();
  for (const s of withDb) if (!oldestPerMonth.has(s.slice(0, 6))) oldestPerMonth.set(s.slice(0, 6), s);
  for (const month of [...oldestPerMonth.keys()].sort().reverse().slice(0, monthly)) keep.add(oldestPerMonth.get(month)!);

  const kept = [...keep].sort().reverse();
  if (opts.mustKeep !== undefined && !keep.has(opts.mustKeep)) return { keep: kept, remove: [] };
  const remove = stamps.filter((s) => !keep.has(s)).flatMap((s) => byStamp.get(s)!).sort();
  return { keep: kept, remove };
}

/** The newest database dump among the keys, or null. */
export function newestDbKey(keys: readonly string[]): string | null {
  const dbs = keys.filter((k) => k.startsWith("db/") && stampOfKey(k)).sort();
  return dbs.length ? dbs[dbs.length - 1]! : null;
}
