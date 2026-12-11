/**
 * The Needs-you items a landed change raises (write-path §5, contract v3
 * §11.5, §13.4): one "both changed" item per file where two changes met, and,
 * when typing arrived for a chapter that had been removed, an item for its
 * author (the text is kept) and one for the owner and deputy offering to
 * restore the chapter. Pure; the worker gathers the facts and raises them.
 */
import type { FileOutcome } from "./course-committer";
import { pageName, type ChapterTitles } from "./page-name";

export interface RemovedChapter {
  slug: string;
  title: string;
  /** The course version the removal was made from: restoreChapter reads the chapter there. */
  fromCommit: string;
}

export interface ItemSpec {
  dedupe: string;
  target: string;
  chapter: string | null;
  addressed: string[];
  payload: {
    title: string;
    detail: string;
    path: string;
    /** The commit holding the version that is not on top (for "use this one", later). */
    keptCommit?: string | null;
    /** The version on top when the item was raised (sha256 of a text, or a figure's blob id): "Use the other version"
     *  lands only on it, so newer work is never overwritten silently (audit r1 M-1). */
    topVersion?: string | null;
    /** The version both changes started from (their common base): "Use the other version" then takes the other
     *  version's passage only where they met, keeping every other change (blind re-check R2). */
    baseVersion?: string | null;
    /** Who made the change, and when (shown with the item). */
    who?: string;
    at?: string;
    /** What the item offers to do (the page runs it after checking the person's right). */
    action?: { op: "restoreChapter"; slug: string; fromCommit: string };
  };
}


export function itemsForLandedChange(i: {
  rowId: string;
  actorId: string | null;
  files: readonly FileOutcome[];
  /** The commits the change made, oldest first (a kept version comes first). */
  commits: readonly string[];
  /** The head the change was made on (when one commit was made, the version not on top is there). */
  base?: string | null;
  /** For files whose chapter is gone: which chapter, and where it can be restored from. */
  removed: ReadonlyMap<string, RemovedChapter>;
  /** The course's owner and deputy (they decide a restore). */
  deciders: readonly string[];
  /** The version on top of each path after the change. */
  tops?: ReadonlyMap<string, string | null>;
  /** The version each file's change started from. */
  bases?: ReadonlyMap<string, string | null>;
  /** Who made the change that met another, and when (blind round 3 P5: several items can be told apart). */
  who?: string | null;
  at?: string;
  /** The course's chapters, so pages are named by their chapter's title as written (blind round 4 S5). */
  chapters?: ChapterTitles;
  /** A course brought back from a computer: where the change came from ("Ana's computer"), said in the item (Door E). */
  fromComputer?: string | null;
  /** …and whose computer (the owner's id), so a page can say "your computer" to them (decided at display time). */
  fromComputerOwner?: string | null;
}): ItemSpec[] {
  const out: ItemSpec[] = [];
  // The commit holding the version that isn't on top: the kept-version commit, or, when the typist's text went on
  // top in one commit, the head it replaced (history-v3 §4, G0r1 B9).
  const keptCommit = i.commits.length > 1 ? i.commits[0]! : (i.base ?? null);
  for (const f of i.files) {
    if (f.outcome !== "both-changed") continue;
    const gone = i.removed.get(f.path);
    if (gone) {
      if (i.actorId) out.push({
        dedupe: `removed:${i.rowId}:${f.path}`, target: f.path, chapter: gone.title, addressed: [i.actorId],
        payload: {
          title: `Your text in “${gone.title}” was kept`,
          detail: `The chapter “${gone.title}” was removed while you were writing in it. Your text is kept in the course's history, and the owner and deputy have been asked whether to bring the chapter back.`,
          path: f.path, keptCommit,
        },
      });
      out.push({
        dedupe: `restore:${gone.slug}:${gone.fromCommit}`, target: f.path, chapter: gone.title, addressed: [...i.deciders],
        payload: {
          title: `Someone was still writing in “${gone.title}” when it was removed`,
          detail: `Their text is kept. Restore the chapter to bring it back with its parts as they were before it was removed, or leave it removed.`,
          path: f.path, keptCommit, action: { op: "restoreChapter", slug: gone.slug, fromCommit: gone.fromCommit },
        },
      });
      continue;
    }
    out.push({
      dedupe: `both:${i.rowId}:${f.path}`, target: f.path, chapter: null, addressed: [],
      payload: {
        title: `Two versions of “${pageName(f.path, i.chapters)}”`,
        detail: i.fromComputer
          ? f.reason === "delete-vs-edit"
            ? `It was removed on ${i.fromComputer} while it was changed here in Alembic. The changed version stays; nothing was lost.`
            : `The version from ${i.fromComputer} met a change made here in Alembic. Both are kept: the version from Alembic is in the page now, the one from ${i.fromComputer} is in its history. Choose which to keep.`
          : f.reason === "both-changed-file"
          ? `${i.who ? `${i.who}'s` : "A"} replacement met another change to it. Both are kept: one is in the page now, the other in its history.`
          : f.reason === "delete-vs-edit"
            ? `${i.who ? `${i.who} deleted it` : "It was deleted"} while it was being changed. The changed version stays; nothing was lost.`
            : `${i.who ? `${i.who}'s` : "A"} change met another change to the same passage. Both versions are kept: one is in the page now, the other in its history.`,
        ...(i.who ? { who: i.who } : {}), ...(i.at ? { at: i.at } : {}),
        ...(i.fromComputer ? { computer: i.fromComputer, ...(i.fromComputerOwner ? { computerOwner: i.fromComputerOwner } : {}) } : {}),
        path: f.path, keptCommit, topVersion: i.tops?.get(f.path) ?? null, baseVersion: i.bases?.get(f.path) ?? null,
      },
    });
  }
  return out;
}
