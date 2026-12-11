/**
 * GitHub bridge — the only code that talks to GitHub.
 *
 * Every commit passes the package-contract path invariant before anything
 * touches the transport (`validateCommitPlan`). There is deliberately no way
 * to skip validation: `commitFiles` calls it first and has no override.
 */

import {
  assertPathAllowedInEitherContract,
  inPrivateSpace,
  type RepoKind,
} from "@alembic/package-contract";
import { GitHubClient, type RepoCoords } from "./client";

export * from "./http";
export * from "./app-auth";
export * from "./client";
export * from "./template-check";

export interface FileChange {
  path: string;
  /** Content to write; null means delete. UTF-8 text, unless `encoding` says otherwise. */
  content: string | null;
  /**
   * How `content` is encoded. Omitted/"utf-8" → inlined as text in the tree.
   * "base64" → a binary file; uploaded as a blob and referenced by sha, so the
   * bytes (not the base64 text) land in the repo. See client.buildTreeEntries.
   */
  encoding?: "utf-8" | "base64";
}

export interface CommitPlan {
  repo: RepoKind;
  /** Educator-facing description; becomes a readable commit message. */
  summary: string;
  changes: FileChange[];
}

/**
 * Validate a commit plan against the two-repo invariant.
 * Throws RepoBoundaryViolation / PathLayerError on the first offending path.
 *
 * Uses the DUAL-MODE check (v1 layers OR v2 spaces) so a native-v2 path — most
 * urgently `current/`, which has no v1 layer at all — can be committed. This
 * is NOT a loosening of the invariant, and it is not an override (rule 1: no
 * bypass exists, and `commitFiles` still calls this first with no opt-out):
 * the dual-mode check fails closed, rejecting any path that BOTH contracts
 * reject, and a private-space path (`private-instructor/…` v1, `private/…` v2)
 * is rejected for the public repo by both.
 *
 * The OR is only safe because no directory is public under one contract and
 * private under the other. That property was unstated; it is now pinned by
 * `contract-agreement.test.ts` in package-contract, which fails loudly if a
 * future space ever disagrees. Read that test before touching this line.
 */
export function validateCommitPlan(plan: CommitPlan): void {
  for (const change of plan.changes) {
    assertPathAllowedInEitherContract(change.path, plan.repo);
  }
}

/**
 * Commit a validated file set to a repository as a single commit. The plan's
 * `repo` kind is re-checked against the invariant before any network call;
 * the caller maps that kind to the correct physical repository.
 *
 * `opts.unchangedSince` (loop r2, P5.B.3.f): refuse with `RemoteChangedError`,
 * writing nothing, when the branch moved since that head and the outside
 * change touched a path in this plan (see `createCommitOnBranch`). Returns the
 * head the commit was built on as `parentSha`.
 */
export async function commitFiles(
  client: GitHubClient,
  coords: RepoCoords,
  plan: CommitPlan,
  branch = "main",
  opts: { unchangedSince?: string | null } = {},
): Promise<{ commitSha: string; parentSha: string }> {
  validateCommitPlan(plan); // fail-closed, before the transport
  return client.createCommitOnBranch({
    coords,
    branch,
    message: plan.summary,
    files: plan.changes,
    ...(opts.unchangedSince !== undefined ? { unchangedSince: opts.unchangedSince } : {}),
  });
}

/** A path given to `removePrivateFiles` that isn't in the private space: nothing is written. */
export class NotPrivateSpaceError extends Error {
  constructor(readonly path: string) {
    super(`refusing to remove a file outside the private space: ${path}`);
    this.name = "NotPrivateSpaceError";
  }
}

/**
 * Owner decision O-DC1 (door-c-v3 §3): the ONE write to a course's public repo besides Publish. Removes private-space
 * files (a leak) from one branch's current version by a new commit on `expectedHead` (never a history rewrite), and
 * moves the branch only if its head is still `expectedHead` (`commitChain`'s guarded move: a person's push meanwhile
 * throws `HeadMovedError` and nothing is moved). Every path must be `inPrivateSpace` and every change is a deletion:
 * anything else throws `NotPrivateSpaceError` before any network call, so this can never write or delete anything
 * else. `beforeMove` gets the new commit before the branch moves (the caller records it as its own write). The head is
 * re-read after the move: neither the new commit nor one built on it throws `MoveOverturnedError` (check again later).
 */
export async function removePrivateFiles(
  client: Pick<GitHubClient, "commitChain">,
  input: {
    coords: RepoCoords;
    branch: string;
    expectedHead: string;
    paths: readonly string[];
    message: string;
    beforeMove?: (commit: string) => Promise<void>;
  },
): Promise<string | null> {
  const paths = [...new Set(input.paths)];
  for (const p of paths) if (!inPrivateSpace(p)) throw new NotPrivateSpaceError(p);
  if (paths.length === 0) return null;
  const { head } = await client.commitChain({
    coords: input.coords,
    branch: input.branch,
    expectedHead: input.expectedHead,
    steps: [{ message: input.message, files: paths.map((path) => ({ path, content: null })) }],
    // A rewind racing the move must not be reported as a removal that held (audit L4): MoveOverturnedError.
    confirm: true,
    ...(input.beforeMove ? { beforeMove: (shas: string[]) => input.beforeMove!(shas[shas.length - 1]!) } : {}),
  });
  return head;
}

export * from "./working-repo";
