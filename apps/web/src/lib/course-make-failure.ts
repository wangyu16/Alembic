/**
 * Why a new course's repository couldn't be made (New course, Bring in, Adapt; G9 critic 3), in the teacher's words.
 * A template GitHub won't let the person's installation use (404/403 on the generate call) is a setup problem on
 * Alembic's side: the teacher can't fix it, so they are told it is ours and that we know (the operator is told
 * through the health page: course-create.ts records it). Every other failure keeps a specific plain reason.
 * Pure: no IO, so every caller and its tests share it.
 */
import { GitHubError } from "@alembic/github-bridge";

export type MakeFailure =
  /** The template can't be reached: Alembic's setup, not the teacher's. */
  | "setup"
  /** GitHub is limiting requests or failing on its side. */
  | "busy"
  /** GitHub couldn't be reached at all (network) or the new course didn't become ready. */
  | "unreachable"
  /** The person's GitHub access is missing or revoked: Connect GitHub again. */
  | "access"
  /** The App may not make new projects in the person's account (installed for selected repositories only). */
  | "scope"
  /** A project of that name is already in the person's account. */
  | "name-taken"
  | "unknown";

const onGenerate = (e: GitHubError) => / \/repos\/[^ ]+\/generate failed/.test(e.message);

/** The template can't be reached (not the person's account): a setup problem to report to the operator. */
export function isTemplateUnreachable(e: unknown): boolean {
  if (!(e instanceof GitHubError) || e.rateLimited || !onGenerate(e)) return false;
  if (e.status === 404) return true;
  return e.status === 403 && !/not accessible by integration/i.test(e.detail ?? "");
}

export function classifyMakeFailure(e: unknown): MakeFailure {
  if (e instanceof GitHubError) {
    if (isTemplateUnreachable(e)) return "setup";
    if (e.transient) return "busy";
    if (e.status === 401) return "access";
    if (e.status === 403) return onGenerate(e) ? "scope" : "access";
    if (e.status === 422 && onGenerate(e) && /already exists/i.test(e.detail ?? "")) return "name-taken";
    return "unknown";
  }
  const m = e instanceof Error ? `${e.name} ${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : "";
  if (/fetch failed|network|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|timed? ?out|aborted|did not become ready/i.test(m)) return "unreachable";
  return "unknown";
}

/** The teacher's words for each failure (no Git words; "GitHub" is the account they connected). */
export const MAKE_FAILURE_WORDS: Record<MakeFailure, string> = {
  setup: "Alembic couldn't start your course because of a setup problem on our side. We've been told; please try again later.",
  busy: "GitHub is busy right now and couldn't make the course. Please try again in a few minutes.",
  unreachable: "GitHub couldn't be reached just now, so the course wasn't made. Please try again in a minute.",
  access: "Alembic can no longer reach your GitHub account. Connect GitHub again, then try again.",
  scope: "Alembic isn't allowed to add new courses to your GitHub account. On GitHub, open Settings, then Applications, then Configure next to Alembic, choose All repositories and save; then try again.",
  "name-taken": "Your GitHub account already has a course with that name. Choose another title, then try again.",
  unknown: "The course couldn't be created. Please try again.",
};
