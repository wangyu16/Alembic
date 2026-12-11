/**
 * Whether a template repository Alembic makes repositories from can be used by everyone (G9 critic 3): it must be
 * public and marked as a template, or another account's App installation can't generate from it (GitHub answers 404).
 * Asked anonymously, so "public" is what anyone sees, not what the operator's own access sees.
 */
import { defaultFetch, GitHubError, isRateLimitResponse, type FetchLike } from "./http";

export type TemplateState =
  | "ok"
  /** GitHub doesn't show it to anyone: missing, renamed, or private. */
  | "not-public"
  /** Public, but not marked as a template repository. */
  | "not-template";

/** Throws GitHubError when GitHub couldn't answer (rate limit, 5xx): unknown, never read as a problem. */
export async function publicTemplateState(coords: { owner: string; repo: string }, fetchImpl: FetchLike = defaultFetch): Promise<TemplateState> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}`, {
    method: "GET",
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "alembic-template-check" },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "not-public";
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GitHubError("Could not look up the template repository", res.status, text || undefined, { rateLimited: isRateLimitResponse(res, text) });
  }
  const r = (await res.json()) as { private?: unknown; is_template?: unknown };
  if (r.private !== false) return "not-public";
  return r.is_template === true ? "ok" : "not-template";
}
