/**
 * A document's History (history-v3 §1): its commits, read as entries a
 * teacher understands. Pure.
 *
 * Who made a change comes from Alembic's own trailers **only on commits Alembic
 * recorded making** (`ours`): anyone pushing on GitHub can write an
 * `Alembic-Actor:` line into a message, so on other commits the trailers are
 * ignored and the entry reads "edited on GitHub".
 */

export interface CommitInfo {
  sha: string;
  message: string;
  date: string;
  /** The GitHub login of the commit's author, when GitHub knows it. */
  login?: string | null;
}

export interface HistoryEntry {
  sha: string;
  date: string;
  /** One line, plain words. */
  summary: string;
  who: { kind: "member"; name: string } | { kind: "assistant"; forName: string } | { kind: "github"; login: string | null } | { kind: "alembic" };
  /** A kept version from Both changed. */
  kept: boolean;
  /** Made by Alembic itself (so its trailers are trusted). */
  ours: boolean;
  /**
   * This change's own version of the page shown was kept beside it (two changes met), not put in the page (blind round
   * 4 T3): said on that page only. Older changes named such files in their summary, "(x.md kept as the other
   * version)"; that note is removed from the summary everywhere and read the same way.
   */
  keptAside?: boolean;
  /** Who made the change, by id (Alembic's own changes only): who reads "your computer" (decided when shown). */
  actorId?: string;
}

/** The note older summaries carried for a multi-file change, "(a.md, b.md kept as the other version)". */
const OLD_KEPT_NOTE = /\s*\(([^()]*) kept as the other version\)\s*$/;

export const HISTORY_DEPTH = 50;

/** An accepted suggestion's note as stored before 2026-11-15: cut at exactly 100 characters, with no ellipsis. */
const OLD_CUT_NOTE = /^Suggestion from .{1,80} accepted: (?=.{100}$)\S.*[^\s.!?…)"”]$/;

const trailer = (message: string, key: string) => new RegExp(`^${key}: (.+)$`, "m").exec(message)?.[1]?.trim() ?? null;

/** Alembic's own first version of a new course ("Create course “Title”"), said plainly. */
const CREATED = /^Create course “.*”$/;
export const COURSE_CREATED = "The course was created";

/**
 * `complete`: the list reaches the page's first version (fewer than a full page came back), so its oldest commit is
 * where the page began. A course made before Alembic recorded its first version as its own (blind round A M5) still
 * has that version read as Alembic's when it is the oldest and says "Create course “…”": no later change can be
 * older than the course's first version.
 */
export function historyOf(commits: readonly CommitInfo[], ours: ReadonlySet<string>, nameOf: (userId: string) => string | null, path?: string, opts: { complete?: boolean } = {}): HistoryEntry[] {
  const list = commits.slice(0, HISTORY_DEPTH);
  return list.map((c, k) => {
    const mine = ours.has(c.sha);
    const line = (c.message.split("\n")[0] ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ");
    // A cut line ends in an ellipsis (blind read 2), as does an accepted suggestion's note stored cut at 100 before.
    const summary = line.length > 200 ? `${line.slice(0, 199)}…` : OLD_CUT_NOTE.test(line) ? `${line}…` : line;
    if (CREATED.test(summary) && (mine || (opts.complete && k === list.length - 1))) {
      return { sha: c.sha, date: c.date, summary: COURSE_CREATED, who: { kind: "alembic" }, kept: false, ours: mine };
    }
    // Not the commit's author login: GitHub maps it from the author email, which anyone can set (audit r1 M-2).
    if (!mine) return { sha: c.sha, date: c.date, summary, who: { kind: "github", login: null }, kept: false, ours: false };
    // Commits from before the plain summaries (2026-10-29) read "sync N file(s)".
    const old = OLD_KEPT_NOTE.exec(summary);
    const said = /^sync \d+ file\(s\)$/.test(summary) ? "Saved" : old ? summary.slice(0, old.index) : summary;
    const base = path?.split("/").pop();
    const keptAside = path !== undefined && (c.message.split("\n").some((l) => l.trim() === `Alembic-Kept-Aside: ${path}`)
      || (!!old && !!base && old[1]!.split(/,\s*|\s+and\s+/).map((x) => x.trim()).includes(base)));
    const actor = trailer(c.message, "Alembic-Actor");
    const onBehalf = trailer(c.message, "Alembic-On-Behalf-Of");
    const door = trailer(c.message, "Alembic-Door");
    const who: HistoryEntry["who"] =
      door === "changeset" && onBehalf ? { kind: "assistant", forName: nameOf(onBehalf) ?? "a member" }
      : actor ? { kind: "member", name: nameOf(actor) ?? "a former member" }
      : { kind: "alembic" };
    return { sha: c.sha, date: c.date, summary: said, who, kept: trailer(c.message, "Alembic-Kept") === "true", ours: true, ...(keptAside ? { keptAside: true } : {}), ...(actor ? { actorId: actor } : {}) };
  });
}
