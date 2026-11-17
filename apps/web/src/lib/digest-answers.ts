/**
 * Record answers to the assistant's question digest (agent-runtime §14.1, §22): merged into the item in one statement,
 * so answers given at the same moment never overwrite each other; a question keeps its first answer; the item stays
 * open until every question has an answer. Only a person the digest is addressed to answers.
 * JSON goes in as `$n::text::jsonb` (the codebase's rule): postgres.js encodes a `jsonb` parameter itself, so a string
 * cast straight to jsonb is stored as a JSON string (found live; PGlite in the tests didn't show it).
 */
import type { SqlClient } from "@alembic/package-ops";

export type DigestAnswer = { answer: string; words?: string; by: string; at: string; via?: string };

export async function recordDigestAnswers(sql: SqlClient, i: { id: string; packageId: string; userId: string; answers: Record<string, DigestAnswer> }): Promise<boolean> {
  if (!Object.keys(i.answers).length) return false;
  const r = await sql.query<{ state: string }>(
    `update public.needs_you n
        set answer = jsonb_build_object('answers', $3::text::jsonb || coalesce(n.answer->'answers', '{}'::jsonb)),
            answered_by = $4::uuid, answered_at = now(), shown_at = coalesce(n.shown_at, now()),
            state = case when not exists (
                select 1 from jsonb_array_elements(n.payload->'questions') q
                 where not (($3::text::jsonb || coalesce(n.answer->'answers', '{}'::jsonb)) ? (q->>'id'))) then 'answered' else 'shown' end
      where n.id = $1::uuid and n.package_id = $2 and n.kind = 'question' and n.origin = 'agent' and (n.payload->>'digest')::boolean
        and n.state in ('waiting', 'shown') and $4::uuid = any(n.addressed_to)
      returning n.state`,
    [i.id, i.packageId, JSON.stringify(i.answers), i.userId],
  );
  return r.rows.length > 0;
}

type FormLike = { get(name: string): unknown };
type Question = { id: string; choices?: string[]; recommended?: string; words?: "required" | "optional"; wordsSuggested?: string };

/**
 * The answers a digest form carries (G9 critic 4): each question on its own, a chosen answer one of its choices, the
 * person's own words where the question asks for them. A question answered without the words it needs is not taken,
 * and is named in `needWords`, so the person is told instead of the answer vanishing ("Send answers" left all six
 * questions open, with nothing said). Questions left empty are simply open. Pure.
 */
export function digestAnswersFrom(questions: readonly Question[], form: FormLike, who: { userId: string; at: string; acceptAll?: boolean }): { answers: Record<string, DigestAnswer>; needWords: string[] } {
  const answers: Record<string, DigestAnswer> = {};
  const needWords: string[] = [];
  for (const q of questions) {
    const v = who.acceptAll ? q.recommended : String(form.get(`q:${q.id}`) ?? "").trim().slice(0, 1000);
    if (!v) continue;
    if (q.choices && !q.choices.includes(v)) continue;
    const typed = String(form.get(`w:${q.id}`) ?? "").trim().slice(0, 1000);
    const words = who.acceptAll ? (q.wordsSuggested ?? "") : typed;
    if (q.words === "required" && !words) { needWords.push(q.id); continue; } // no answer without the person's own words
    answers[q.id] = { answer: v, ...(q.words && words ? { words } : {}), by: who.userId, at: who.at, ...(who.acceptAll ? { via: "accept-all" } : {}) };
  }
  return { answers, needWords };
}

/** What the person is told when some answers weren't taken for want of their own words; null when all went. */
export function needWordsLine(needWords: number, sent: number): string | null {
  if (!needWords) return null;
  const which = needWords === 1 ? "1 answer wasn't sent: it needs" : `${needWords} answers weren't sent: each needs`;
  return `${which} a few words of your own in the box under it.${sent ? ` The other ${sent === 1 ? "answer was" : `${sent} answers were`} sent.` : ""}`;
}
