/**
 * Record answers to the assistant's question digest (agent-runtime §14.1, §22): merged into the item in one statement,
 * so answers given at the same moment never overwrite each other; a question keeps its first answer; the item stays
 * open until every question has an answer. Only a person the digest is addressed to answers.
 * JSON goes in as `$n::text::jsonb` (the codebase's rule): postgres.js encodes a `jsonb` parameter itself, so a string
 * cast straight to jsonb is stored as a JSON string (found live; PGlite in the tests didn't show it).
 */
import type { SqlClient } from "@alembic/package-ops";

/** `exceptions`: for a grouped question (family FC-16 v1 §3), listed place id → a choice other than `answer`. */
export type DigestAnswer = { answer: string; words?: string; by: string; at: string; via?: string; exceptions?: Record<string, string> };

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
type Question = { id: string; choices?: string[]; recommended?: string; words?: "required" | "optional"; wordsSuggested?: string; group?: { places: ReadonlyArray<{ id: string }>; fallback?: string } };

/** At most this many exceptions per answer (family FC-16 v1 §3), the most listed places a group has. */
const MAX_EXCEPTIONS = 25;

/**
 * The answers a digest form carries (G9 critic 4): each question on its own, a chosen answer one of its choices, the
 * person's own words where the question asks for them. A question answered without the words it needs is not taken,
 * and is named in `needWords`, so the person is told instead of the answer vanishing ("Send answers" left all six
 * questions open, with nothing said). Questions left empty are simply open.
 * A grouped question (family FC-16 v1 §3) takes one answer for all its places, plus exceptions from the per-place
 * fields `x:<question>:<place>` ("" = same as all): listed places only, each one of the choices and not the answer
 * itself. Exceptions without an answer for all aren't taken, and the question is named in `needChoice`. "Accept all"
 * sends no exceptions: a grouped question on which the person has set one is left open and named in `keptOpen`
 * (audit 2026-11-19, L-3), never answered for all over their choice. Pure.
 */
export function digestAnswersFrom(questions: readonly Question[], form: FormLike, who: { userId: string; at: string; acceptAll?: boolean }): { answers: Record<string, DigestAnswer>; needWords: string[]; needChoice: string[]; keptOpen: string[] } {
  const answers: Record<string, DigestAnswer> = {};
  const needWords: string[] = [];
  const needChoice: string[] = [];
  const keptOpen: string[] = [];
  for (const q of questions) {
    if (who.acceptAll && q.group && q.choices && q.group.places.some((p) => q.choices!.includes(String(form.get(`x:${q.id}:${p.id}`) ?? "").trim()))) { keptOpen.push(q.id); continue; }
    const v = who.acceptAll ? q.recommended : String(form.get(`q:${q.id}`) ?? "").trim().slice(0, 1000);
    const exceptions: Record<string, string> = {};
    if (!who.acceptAll && q.group && q.choices) {
      for (const p of q.group.places) {
        if (Object.keys(exceptions).length >= MAX_EXCEPTIONS) break;
        const x = String(form.get(`x:${q.id}:${p.id}`) ?? "").trim();
        if (x && x !== v && q.choices.includes(x)) exceptions[p.id] = x;
      }
    }
    if (!v) { if (Object.keys(exceptions).length) needChoice.push(q.id); continue; }
    if (q.choices && !q.choices.includes(v)) continue;
    const typed = String(form.get(`w:${q.id}`) ?? "").trim().slice(0, 1000);
    const words = who.acceptAll ? (q.wordsSuggested ?? "") : typed;
    if (q.words === "required" && !words) { needWords.push(q.id); continue; } // no answer without the person's own words
    answers[q.id] = { answer: v, ...(q.words && words ? { words } : {}), by: who.userId, at: who.at, ...(who.acceptAll ? { via: "accept-all" } : {}), ...(Object.keys(exceptions).length ? { exceptions } : {}) };
  }
  return { answers, needWords, needChoice, keptOpen };
}

/**
 * What the person is told when "Accept all suggested" left grouped questions open because they had chosen another answer
 * for some places (audit 2026-11-19, L-3); null when none. `sent` as in needWordsLine.
 */
export function keptOpenLine(keptOpen: number, sent: number): string | null {
  if (!keptOpen) return null;
  const which = keptOpen === 1 ? "1 answer wasn't sent" : `${keptOpen} answers weren't sent`;
  return `${which}: you chose another answer for some places, so “Accept all suggested” left ${keptOpen === 1 ? "it" : "them"} for you to send with your choice.${sent ? ` The other ${sent === 1 ? "answer was" : `${sent} answers were`} sent.` : ""}`;
}

/**
 * A question's detail as Needs you shows it: a grouped question's list is shown, so the detail's fallback line (the
 * places in words, for a host that doesn't show the list; family FC-16 v1 §3, audit 2026-11-19 L-1) is left out.
 */
export function shownDetail(q: { detail?: string; group?: { places?: ReadonlyArray<{ id: string }>; fallback?: string } }): string {
  const d = q.detail ?? "", f = q.group?.fallback;
  return f ? d.split("\n").filter((l) => l !== f).join("\n") : d;
}

/**
 * What the person is told when exceptions came without an answer for all their places; null when none did. `sent`
 * as in needWordsLine (pass 0 when needWordsLine already said it).
 */
export function needChoiceLine(needChoice: number, sent: number): string | null {
  if (!needChoice) return null;
  const which = needChoice === 1 ? "1 answer wasn't sent" : `${needChoice} answers weren't sent`;
  return `${which}: choose an answer for all places first; your exceptions go with it.${sent ? ` The other ${sent === 1 ? "answer was" : `${sent} answers were`} sent.` : ""}`;
}

/** What the person is told when some answers weren't taken for want of their own words; null when all went. */
export function needWordsLine(needWords: number, sent: number): string | null {
  if (!needWords) return null;
  const which = needWords === 1 ? "1 answer wasn't sent: it needs" : `${needWords} answers weren't sent: each needs`;
  return `${which} a few words of your own in the box under it.${sent ? ` The other ${sent === 1 ? "answer was" : `${sent} answers were`} sent.` : ""}`;
}
