import "server-only";
import { isPrivateFilesPath } from "@alembic/package-contract";
import { courseRepo, freshHead } from "@/lib/course-v3";

/**
 * The course's private files now (the paths under private/files/ at the course's head), or null when the course can't
 * be read right now. Paths only: Alembic never reads a private file to decide anything.
 */
export async function privateFilePathsAtHead(packageId: string): Promise<string[] | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  try {
    const head = await freshHead(packageId, c);
    const { paths } = await c.client.listTree({ owner: c.owner, repo: c.name }, head);
    return paths.filter(isPrivateFilesPath);
  } catch {
    return null;
  }
}
