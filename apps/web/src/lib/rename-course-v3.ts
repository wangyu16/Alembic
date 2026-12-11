/**
 * Renaming a v3 course (blind round 4 S2). The card's rename used the older manifest path, whose manifest check
 * refuses every v3 course settings file, so a rename never completed for any v3 course (adapted or not). A v3 course's
 * title lives in its own settings file: the rename is queued as a course operation (applied at the head by the
 * worker, which re-checks the person's right), and the workspace's copy of the title is updated at once so the new
 * name shows straight away.
 */
import { can, type Role } from "@alembic/package-contract";
import { normalizeTitle, type CourseOp } from "@alembic/package-ops";

export interface RenameV3Deps {
  role: Role | null;
  queue: (op: CourseOp) => Promise<boolean>;
  /** The workspace's copy of the title (the packages row and its settings copy). */
  project: (title: string) => Promise<boolean>;
}

export const isV3Manifest = (m: unknown): boolean => !!m && typeof m === "object" && (m as { schemaVersion?: unknown }).schemaVersion === 3;

export async function renameV3Course(title: string, d: RenameV3Deps): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
  // One line, as the operation keeps it (a PackageRenameError carries its own plain message).
  const next = normalizeTitle(title).replace(/\s+/g, " ");
  if (!d.role || !can(d.role, "edit.course-files")) return { ok: false, error: "Only the course's owner or deputy can rename it." };
  if (!(await d.queue({ op: "setCourseDetails", title: next }))) return { ok: false, error: "The course can't be renamed right now. Please try again." };
  if (!(await d.project(next))) return { ok: false, error: "The new name is on its way; it shows in a few seconds." };
  return { ok: true, title: next };
}
