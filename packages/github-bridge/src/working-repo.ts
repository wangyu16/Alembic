/**
 * The course committer's WorkingRepo seam over the GitHub client (workspace
 * v3, write path §3). Structural: it satisfies `WorkingRepo` in
 * @alembic/package-ops without importing it (github-bridge stays the only
 * code that talks to GitHub, and depends on no higher package).
 *
 * Landed detection relies on commit SHAs the committer recorded before the
 * ref move; `recentCommits` therefore walks only commits reachable from the
 * branch head, and never claims `byAlembic` (authorship can be forged).
 */

import type { GitHubClient, RepoCoords } from "./client";

export interface WorkingRepoAdapter {
  head(): Promise<string>;
  readFile(ref: string, path: string): Promise<string | null>;
  /** Every file path at `ref` (course operations check the tree, contract v3 §13). Refuses a truncated listing. */
  listPaths(ref: string): Promise<string[]>;
  /** Every file at `ref` with its blob id and mode (non-text files and moves, contract v3 §11). Refuses a truncated listing. */
  treeAt(ref: string): Promise<Map<string, { sha: string; mode: string }>>;
  /** A blob's bytes. */
  readBlob(sha: string): Promise<Uint8Array>;
  /** Is `commit` the head or an ancestor of it? */
  isAncestor(commit: string, head: string): Promise<boolean>;
  /** A commit's message. */
  commitMessage(sha: string): Promise<string>;
  recentCommits(limit: number): Promise<Array<{ sha: string; message: string }>>;
  /**
   * Always true: `recentCommits` never flags a commit as Alembic's own, so the committer recognises a landed row only by
   * its planned commits, and skips the history scan for a row without any (queue-and-jobs-v3 §3.1).
   */
  readonly landedByPlanOnly: true;
  commitChain(input: {
    expectedHead: string;
    steps: Array<{ message: string; files: Array<{ path: string; content: string | null } | { path: string; blobSha: string; mode?: "100644" | "100755" }> }>;
    beforeMove?: (shas: string[]) => Promise<void>;
    signal?: AbortSignal;
  }): Promise<{ commitShas: string[]; head: string }>;
  /** Create a chain of commits on `parent` without moving the branch (write-batching v3). */
  buildChain(input: {
    parent: string;
    parentTree?: string;
    steps: Array<{ message: string; files: Array<{ path: string; content: string | null } | { path: string; blobSha: string; mode?: "100644" | "100755" }> }>;
  }): Promise<{ commitShas: string[]; head: string; tree: string }>;
  /** Move the branch from `expectedHead` to its descendant `to`, guarded as commitChain's move; throws HeadMovedError. */
  moveRef(input: { expectedHead: string; to: string; signal?: AbortSignal }): Promise<void>;
}

export function workingRepo(
  client: GitHubClient, coords: RepoCoords, branch = "main",
  /** `trees`: a commit → tree map kept by the caller across adapters (the worker keeps one per repository). */
  opts: { trees?: Map<string, string> } = {},
): WorkingRepoAdapter {
  // Each commit's tree, as learnt when the head was read or a chain was built (a commit never changes): building on a
  // commit whose tree is known reads nothing more (save speed, 2026-12-08: the head's tree was read, dropped, and read
  // again by the build, one more GitHub request per save), and reading a head whose tree is known reads only the ref
  // (second batch: the caller's map outlives the pass). A few at a time, the oldest dropped first.
  const trees = opts.trees ?? new Map<string, string>();
  const noteTree = (commit: string, tree: string) => {
    trees.delete(commit);
    trees.set(commit, tree);
    while (trees.size > 32) trees.delete(trees.keys().next().value!);
  };
  return {
    landedByPlanOnly: true,
    async head() {
      const h = await client.getBranchHead(coords, branch, (commit) => trees.get(commit));
      noteTree(h.commitSha, h.treeSha);
      return h.commitSha;
    },
    readFile(ref, path) {
      return client.getFileAtRef(coords, path, ref);
    },
    async listPaths(ref) {
      const t = await client.listTree(coords, ref);
      if (t.truncated) throw new Error("the course has too many files to list");
      return t.paths;
    },
    readBlob(sha) {
      return client.getBlob(coords, sha);
    },
    async treeAt(ref) {
      const t = await client.listTreeEntries(coords, ref);
      if (t.truncated) throw new Error("the course has too many files to list");
      return new Map(t.entries.filter((e) => e.type === "blob").map((e) => [e.path, { sha: e.sha, mode: e.mode }]));
    },
    isAncestor(commit, head) {
      return client.isAncestor(coords, commit, head);
    },
    commitMessage(sha) {
      return client.getCommitMessage(coords, sha);
    },
    async recentCommits(limit) {
      const list = await client.listCommits(coords, { perPage: Math.min(limit, 100), sha: branch });
      return list.map((c) => ({ sha: c.sha, message: c.message }));
    },
    commitChain(input) {
      const parentTree = trees.get(input.expectedHead);
      return client.commitChain({
        coords,
        branch,
        expectedHead: input.expectedHead,
        steps: input.steps,
        ...(parentTree ? { parentTree } : {}),
        ...(input.beforeMove ? { beforeMove: input.beforeMove } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
    },
    async buildChain(input) {
      const parentTree = input.parentTree ?? trees.get(input.parent);
      const built = await client.buildChain({ coords, parent: input.parent, ...(parentTree ? { parentTree } : {}), steps: input.steps });
      noteTree(built.head, built.tree);
      return built;
    },
    moveRef(input) {
      return client.moveRef({ coords, branch, expectedHead: input.expectedHead, to: input.to, ...(input.signal ? { signal: input.signal } : {}) });
    },
  };
}
