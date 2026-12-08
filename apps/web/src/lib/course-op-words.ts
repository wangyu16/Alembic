/** A course operation (an assistant's proposal) in plain words: Needs you's approve item and the conversation's tray. */
import { licenceLabelOf, type CourseOp } from "@alembic/package-ops";

/** A course change in plain words. */
export function describeOp(op: CourseOp): string {
  switch (op.op) {
    case "addChapters": return `Add chapters: ${op.titles.join(", ")}`;
    case "renameChapter": return `Rename chapter “${op.slug}” to “${op.title}”`;
    case "moveChapter": return `Move chapter “${op.slug}”`;
    case "removeChapter": return `Remove chapter “${op.slug}”`;
    case "setLicense": return `Change the licence to ${licenceLabelOf(op.license)}`;
    case "setCourseDetails": return "Change the course's title or details";
    case "setStatus": return `Mark ${op.paths.length} page${op.paths.length === 1 ? "" : "s"} ${op.status}`;
    default: return `Change the course (${op.op})`;
  }
}
