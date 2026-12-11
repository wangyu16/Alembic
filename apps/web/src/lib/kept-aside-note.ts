/**
 * What a page's History says when a change's own version of that page was kept beside it (blind round 4 T3). The
 * computer is named as the change's own summary names it ("Ana’s computer"); who reads "your computer" is decided
 * when shown, by `computerForViewer` (the change's maker is the computer's owner). Pure.
 */
import { computerForViewer } from "@alembic/package-ops";

export function keptAsideNote(summary: string, actorId: string | undefined, viewerId: string, waiting = true): string {
  // Once the two versions were decided in Needs you, the note says so instead of pointing at an item that is gone.
  const then = waiting ? "is kept beside this one: choose in Needs you." : "was kept beside this one; that has since been decided.";
  const computer = /brought back from ((?:.+?[’']s|a) computer)\b/i.exec(summary)?.[1];
  if (!computer) return `This change's version of the page ${then}`;
  return computerForViewer(`The version from ${computer} ${then}`, { computer, computerOwner: actorId }, viewerId);
}

/**
 * An Undo that met later edits keeps the page's current text and puts the undone version beside it (Needs you): its
 * row must not read "Undid …" as if the change were gone (save-speed check 2026-12-08). null: not such an undo. Pure.
 */
export function undoMetLabel(summary: string, keptAside: boolean): string | null {
  if (!keptAside) return null;
  const m = /^Undid (the assistant’s|the assistant's) change to (.+)$/.exec(summary.trim());
  return m ? `Tried to undo the assistant’s change to ${m[2]}: the page kept its later edits` : null;
}
