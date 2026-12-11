/**
 * A stored Needs-you text as a teacher reads it, decided when shown (final spot-check 1, 6): Alembic's own settings
 * file is "the course settings", an automated account is never named by its login, any course file is said as its
 * page's name, and a computer is "your computer" to its owner. Pure.
 */
import { namePaths, type ChapterTitles } from "@alembic/package-ops";
import { yourComputer, type ComputerOwner } from "./computer-owner";

export function itemText(text: string, o: { chapters?: ChapterTitles | null; owners?: readonly ComputerOwner[]; viewerId?: string | null } = {}): string {
  const plain = text
    .replace(/\balembic\.json (was|is)\b/g, (_m, v: string) => `the course settings ${v === "was" ? "were" : "are"}`)
    .replace(/\balembic\.json\b/g, "the course settings")
    .replace(/(^|[.:]\s+)the course settings/g, (_m, lead: string) => `${lead}The course settings`)
    .replace(/(?<![\w-])[\w.-]+\[bot\]/g, "an automated tool");
  return yourComputer(namePaths(plain, o.chapters), o.owners ?? [], o.viewerId);
}
