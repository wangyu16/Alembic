/**
 * Managing chapters from the course overview (owner 2026-11-27): the words around rename, move up / move down,
 * remove and bring back. Each action is one queued course operation (package-ops `applyCourseOp`), keyed
 * `courseop:chapters:…`; this module says what the person's last one did, which removed chapters can come back, and
 * what removing a chapter does to its pages. Pure.
 */

/** The queue key's tag for the overview's chapter actions (stored as `courseop:chapters:…`). */
export const CHAPTERS_TAG = "chapters";
/** The stored key prefix (queue_insert prefixes the row's kind). */
export const CHAPTERS_KEY_PREFIX = `courseop:${CHAPTERS_TAG}:`;
/** How long the last action's line stays after it ends. */
export const CHAPTER_OUTCOME_MS = 10 * 60_000;
/** The chapter operations: while one of them is on its way, the controls wait (the list may still show the old order). */
export const CHAPTER_OPS = new Set(["addChapters", "renameChapter", "moveChapter", "removeChapter", "restoreChapter"]);
/** The committer's words while changes made on GitHub are checked first (course-committer WAITING_FOR_DOOR_C). */
const HELD = "waiting while changes made on GitHub are checked";

export type QueueRowView = { status: string; result: unknown; last_error?: string | null; finished_at: string | null; payload?: unknown };

const opOf = (row: QueueRowView): string | null => {
  const op = (row.payload as { op?: { op?: unknown } } | null | undefined)?.op?.op;
  return typeof op === "string" ? op : null;
};

/** After it landed, where it shows besides the overview. */
function afterLine(op: string | null): string {
  if (op === "renameChapter" || op === "moveChapter") return " The website follows at your next Publish.";
  if (op === "removeChapter") return " Any of its pages on the website come off at your next Publish.";
  if (op === "restoreChapter") return " Its completed pages go back on the website at your next Publish.";
  return "";
}

/** What the chapter change did to the course type's page that lists the chapters (course-map-v3 §4.2), in its words. */
function generatedLine(g: { label?: unknown; outcome?: unknown; replaced?: unknown } | undefined): string {
  if (!g || typeof g.label !== "string" || !g.label.trim()) return "";
  const page = g.label.toLowerCase();
  if (g.outcome === "repair") return ` The ${page}'s chapter list was left as it was: it needs repairing (see Needs you).`;
  if (g.outcome === "written") return g.replaced === true ? ` The ${page}'s chapter list follows; edits inside it were replaced (the earlier text is in History).` : ` The ${page}'s chapter list follows.`;
  return "";
}

/** The line under the panel's heading for the person's last chapter action: on its way, done, or why nothing changed. */
export function chapterOutcomeLine(row: QueueRowView | null, now: number = Date.now()): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") {
    if (row.status === "retry" && row.last_error === HELD) return { text: "Waiting: changes made to the course on GitHub are checked first; then this chapter change goes in by itself.", tone: "text-muted" };
    return { text: "Saving the chapter change… the list updates by itself in a few seconds.", tone: "text-muted" };
  }
  if (!row.finished_at || now - Date.parse(row.finished_at) > CHAPTER_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { summary?: unknown; reason?: unknown; generated?: { label?: unknown; outcome?: unknown; replaced?: unknown } };
  if (row.status === "done") {
    const said = typeof r.summary === "string" && r.summary ? r.summary : "The chapters were changed";
    return { text: `${said}.${afterLine(opOf(row))}${generatedLine(r.generated)}`, tone: "text-ok" };
  }
  if (row.status === "refused") {
    const why = typeof r.reason === "string" && r.reason ? r.reason : "that chapter change can't be made now";
    return { text: `Nothing was changed: ${why}.`, tone: "text-muted" };
  }
  return { text: "That chapter change didn't go through. Nothing was changed; please try again.", tone: "text-danger" };
}

/** A removed chapter that can be brought back: the removal's row, its History line and the version before it. */
export interface RemovedChapter { id: string; slug: string; line: string; at: string | null }

/**
 * The chapters removed and not brought back since (newest first): every done removal whose place isn't listed now
 * and that no done restore has read from. `rows`: done removeChapter and restoreChapter operations of the course.
 */
export function removedChapters(
  rows: ReadonlyArray<{ id: string; op: unknown; result: unknown; finished_at: string | null }>,
  listed: ReadonlySet<string>,
  max = 10,
): RemovedChapter[] {
  const restoredFrom = new Set<string>();
  for (const r of rows) {
    const op = r.op as { op?: unknown; slug?: unknown; fromCommit?: unknown } | null;
    if (op?.op === "restoreChapter" && typeof op.slug === "string" && typeof op.fromCommit === "string") restoredFrom.add(`${op.slug}@${op.fromCommit}`);
  }
  const out: RemovedChapter[] = [];
  const seen = new Set<string>();
  const sorted = [...rows].sort((a, b) => Date.parse(b.finished_at ?? "") - Date.parse(a.finished_at ?? ""));
  for (const r of sorted) {
    const op = r.op as { op?: unknown; slug?: unknown } | null;
    if (op?.op !== "removeChapter" || typeof op.slug !== "string") continue;
    const res = (r.result ?? {}) as { base?: unknown; summary?: unknown };
    if (typeof res.base !== "string" || !/^[0-9a-f]{40}$/.test(res.base)) continue;
    // Listed again (brought back, or a new chapter at the same place), or an older removal of the same place.
    if (listed.has(op.slug) || seen.has(op.slug) || restoredFrom.has(`${op.slug}@${res.base}`)) continue;
    seen.add(op.slug);
    out.push({ id: r.id, slug: op.slug, line: typeof res.summary === "string" && res.summary ? res.summary : `Removed chapter “${op.slug}”`, at: r.finished_at });
    if (out.length >= max) break;
  }
  return out;
}

/** What removing one chapter does, in the words the confirmation shows (each line true for this chapter now). */
export function removalLines(i: {
  /** Its pages that go with it (the type's parts that exist). */
  pages: readonly string[];
  /** Which of them are on the website now (the last Publish put them there). */
  onWebsite: ReadonlySet<string>;
  /** Which of them the course's type keeps off the website (planning pages). */
  privatePages: ReadonlySet<string>;
  /** Other pages in its own folders: not removed. */
  others: number;
  /** Pictures its pages use, in their figure folders: not removed. */
  pictures: number;
  /** The course is on a computer now: whose ("your", "Ana's"). */
  computer: string | null;
  /** It is the course's only chapter. */
  only: boolean;
}): string[] {
  const n = i.pages.length;
  const lines: string[] = [];
  const priv = i.pages.filter((p) => i.privatePages.has(p)).length;
  lines.push(n === 0 ? "It has no pages yet." : `${n === 1 ? "Its 1 page is" : `Its ${n} pages are`} removed with it${priv ? ` (${priv === n ? (n === 1 ? "it is a planning page, public but not listed" : "all planning pages, public but not listed") : `${priv} of them ${priv === 1 ? "is a planning page" : "are planning pages"}, public but not listed`})` : ""}.`);
  const live = i.pages.filter((p) => i.onWebsite.has(p)).length;
  if (n) {
    lines.push(live
      ? `${live === n ? (n === 1 ? "It is" : "All of them are") : `${live} of them ${live === 1 ? "is" : "are"}`} on the website now. The website keeps ${live === 1 ? "it" : "them"} until your next Publish, which takes ${live === 1 ? "it" : "them"} off.`
      : "None of them is on the website.");
  }
  if (i.others) lines.push(`${i.others === 1 ? "1 other page" : `${i.others} other pages`} in its own folders ${i.others === 1 ? "stays" : "stay"} in the course, listed under Course.`);
  if (i.pictures) lines.push(`${i.pictures === 1 ? "The 1 picture" : `The ${i.pictures} pictures`} its pages use ${i.pictures === 1 ? "stays" : "stay"} among the course’s assets.`);
  if (n) lines.push("If someone is writing in one of its pages right now, what they save afterwards isn’t lost: it waits in Needs you, with a way to bring the chapter back.");
  if (i.computer) lines.push(`The course is on ${i.computer} computer: when it is brought back, this chapter’s pages from there are left out (and named).`);
  if (i.only) lines.push("It is the course’s only chapter: the course has none until you add one.");
  lines.push("You can bring it back afterwards: under Removed chapters in this panel, Bring it back puts it back at its old place, with its pages as they are now.");
  return lines;
}
