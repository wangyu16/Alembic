import "server-only";
import { siteTypeKeyOf, SITE_TYPES, starterTemplateFor, stillStarter } from "@alembic/package-contract";
import type { GitHubClient, RepoCoords } from "@alembic/github-bridge";

/**
 * The pages still exactly their starter text ("not started", G9 critic 4), among `paths`: the mechanical comparison
 * of package-contract's `stillStarter`, never a reading of what a page says. Each file's text is read once per
 * version (its blob id names its content), and only for documents whose course type gives a starter.
 */
export async function untouchedStarters(
  client: Pick<GitHubClient, "getBlob">, coords: RepoCoords, settings: { type?: unknown }, blobs: ReadonlyMap<string, string>, paths: readonly string[],
): Promise<Set<string>> {
  const type = SITE_TYPES.get(siteTypeKeyOf(settings));
  const out = new Set<string>();
  if (!type) return out;
  await Promise.all(paths.map(async (path) => {
    const sha = blobs.get(path);
    const template = starterTemplateFor(type.definition, type.files, path);
    if (!sha || template === undefined) return;
    const key = `${type.key}:${path}:${sha}`;
    let still = byBlob.get(key);
    if (still === undefined) {
      try {
        still = stillStarter(Buffer.from(await client.getBlob(coords, sha)).toString("utf8"), template);
      } catch {
        return; // unreadable now: treated as started, the page shows and is marked as before
      }
      if (byBlob.size >= 20_000) byBlob.delete(byBlob.keys().next().value!);
      byBlob.set(key, still);
    }
    if (still) out.add(path);
  }));
  return out;
}
const byBlob = new Map<string, boolean>();
