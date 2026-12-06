/**
 * Which of the instructor's open questions a new hand-in replaces (owner 2026-12-03). Pure.
 *
 * A hand-in's question digest replaces the unanswered questions of the digests before it, for the person it is
 * addressed to (agent-runtime §14.1). A job started on one chapter (its request's `Scope: chapter <slug> (<title>)`,
 * tasks.ts) hands in only that chapter's questions and what concerns the whole course, so it replaces only those:
 *
 * - a question whose id the new hand-in asks again (re-stated: it is asked anew there);
 * - a question about that chapter alone, or about no chapter (course-wide);
 * - never a question about another chapter (one that names any other chapter stays, whatever else it names).
 *
 * A question's chapters are read from the question's own fields only, its course paths (`refs`, and each grouped
 * place's `ref`), each mapped to its chapter by the course type's layout (`chapterSlugOf`); a path of no chapter adds
 * none. Alembic reads no content: what a question is about is where it points.
 *
 * A job on one private file or folder (`Scope: files <path>`, contract draft 18) replaces only the questions it asks
 * again: the others are about the course's pages, which it didn't work on.
 *
 * A job on the whole course, or with no scope, replaces every unanswered question, as before. Answered questions are
 * never replaced (their answers are the person's, read back by the agent).
 */
import type { DigestQuestion } from "./agent-api";
import type { TaskScope } from "@alembic/package-contract";

/** The chapters a question points at (empty: a course-wide question). */
export function questionChapters(q: Pick<DigestQuestion, "refs" | "group">, chapterOf: (path: string) => string | null): Set<string> {
  const out = new Set<string>();
  const paths = [...(q.refs ?? []), ...(q.group?.places ?? []).map((p) => p.ref).filter((r): r is string => typeof r === "string")];
  for (const p of paths) {
    const c = chapterOf(p);
    if (c) out.add(c);
  }
  return out;
}

/** An open digest item: its questions as handed in, and the ids already answered. */
export interface OpenDigest { id: string; questions: ReadonlyArray<Pick<DigestQuestion, "id" | "refs" | "group">>; answered: ReadonlyArray<string> }

/**
 * For each open digest, the ids of its unanswered questions a new hand-in (`incoming`, under `scope`) replaces; items
 * with none to replace are left out. `scope` null or the whole course: every unanswered question.
 */
export function questionsReplaced(
  open: ReadonlyArray<OpenDigest>,
  incoming: ReadonlyArray<Pick<DigestQuestion, "id">>,
  scope: TaskScope | null,
  chapterOf: (path: string) => string | null,
): Array<{ id: string; replace: string[] }> {
  const restated = new Set(incoming.map((q) => q.id));
  const out: Array<{ id: string; replace: string[] }> = [];
  for (const d of open) {
    const answered = new Set(d.answered);
    const replace = d.questions.filter((q) => {
      if (answered.has(q.id)) return false;
      if (!scope || scope.kind === "course") return true;
      if (restated.has(q.id)) return true;
      // A job on one private file or folder (scope files, contract draft 18) replaces only what it asks again.
      if (scope.kind === "files") return false;
      const chapters = questionChapters(q, chapterOf);
      return [...chapters].every((c) => c === scope.slug);
    }).map((q) => q.id);
    if (replace.length) out.push({ id: d.id, replace });
  }
  return out;
}
