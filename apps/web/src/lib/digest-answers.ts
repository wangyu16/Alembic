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
