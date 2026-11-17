/**
 * GitHub bridge — the only code that talks to GitHub.
 *
 * Every commit passes the package-contract path invariant before anything
 * touches the transport (`validateCommitPlan`). There is deliberately no way
 * to skip validation: `commitFiles` calls it first and has no override.
 */

import {
  assertPathAllowedInEitherContract,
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
export * from "./working-repo";
