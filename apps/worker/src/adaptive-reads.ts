/**
 * Reading a commit whole when many of its files are read (hand-out-v3 §11): the committer reads every file a change
 * writes at the head (and at its base), one GitHub request each. A change of a few files stays that way; but a
 * change of thousands of records (a course brought back from a computer) would spend the installation's hourly
 * allowance file by file. So once `threshold` files have been read at one commit, the rest of that commit is read from
 * one archive of it (`treeReader`, as the assistant's pull). At most two commits are held at a time, the least
 * recently used dropped first.
 */
import { treeReader, type GitHubClient, type RepoCoords, type WorkingRepoAdapter } from "@alembic/github-bridge";
import { isPrivateFilesPath } from "@alembic/package-contract";

export const WHOLE_AFTER = 50;
const ARCHIVE_MAX = 300 * 1024 * 1024;

export function adaptiveReads(
  repo: WorkingRepoAdapter,
  client: Pick<GitHubClient, "listTreeEntries" | "getTreeArchive" | "getBlob">,
  coords: RepoCoords,
  threshold = WHOLE_AFTER,
): WorkingRepoAdapter {
  const counts = new Map<string, number>();
  const readers = new Map<string, ReturnType<typeof treeReader>>();
  const dec = new TextDecoder();
  const readerFor = (ref: string) => {
    let r = readers.get(ref);
    if (r) readers.delete(ref); // moved to the end: the most recently used
    else r = treeReader(client, coords, { archiveMaxBytes: ARCHIVE_MAX, blobReadsMax: 400, skip: isPrivateFilesPath });
    readers.set(ref, r);
    // Two commits' archives at most, the least recently used dropped first: a return's merge base (the hand-out
    // commit, read by every change) stays while each change reads a new head.
    while (readers.size > 2) readers.delete(readers.keys().next().value!);
    return r;
  };
  return {
    ...repo,
    async readFile(ref, path) {
      const n = (counts.get(ref) ?? 0) + 1;
      counts.set(ref, n);
      if (n <= threshold || !/^[0-9a-f]{40}$/.test(ref)) return repo.readFile(ref, path);
      try {
        const b = await readerFor(ref)(ref, path);
        return b === null ? null : dec.decode(b);
      } catch {
        // The archive can't be had (too large, too many files): back to the one read.
        return repo.readFile(ref, path);
      }
    },
  };
}
