import { licenceLabelOf, type CourseOp } from "@alembic/package-ops";
import { pageName } from "@/lib/page-name";
import { shownDetail } from "@/lib/digest-answers";
import { answerDigestAction, decideProposalAction } from "./actions";
import { AnswerForm } from "./answer-form";
import { SubmitButton } from "../../../submit-button";

type Place = { id: string; text: string; detail?: string; ref?: string };
type Q = { id: string; text: string; choices?: string[]; recommended?: string; detail?: string; refs?: string[]; words?: "required" | "optional"; wordsSuggested?: string; group?: { v: 1; places: Place[]; more: number; fallback?: string } };
type A = Record<string, { answer?: string; words?: string; exceptions?: Record<string, string> } | string>;

const docHref = (packageId: string, path: string) => `/workspace/${packageId}/doc/${path.split("/").map(encodeURIComponent).join("/")}`;

/**
 * The assistant's questions in one item (agent-runtime §14.1, §22): its text as plain text, never markup; the only
 * links are Alembic's own, to course pages named by checked course paths. Questions already answered show the answer.
 * A grouped question (family FC-16 v1 §3) is one question: its choices answer every place, and a folded list of the
 * places offers an exception for each listed one ("Same as all" by default); the `more` unlisted places take the
 * answer for all.
 */
export function DigestItem({ packageId, id, questions, answered = {} }: { packageId: string; id: string; questions: Q[]; answered?: A }) {
  const open = questions.filter((q) => !(q.id in answered));
  const done = questions.filter((q) => q.id in answered);
  const recommended = open.filter((q) => q.recommended && (q.words !== "required" || q.wordsSuggested)).length;
  const shown = (a: A[string]) => (typeof a === "string" ? a : `${a.answer ?? ""}${exceptionsNote(Object.keys(a.exceptions ?? {}).length)}`);
  // Answered questions fold away (G9 critic 4): they wait for the assistant, not for the person.
  const folded = done.length ? (
    <details className="text-sm" data-testid="digest-answered">
      <summary className="cursor-pointer text-muted">{answeredLine(done.length)}</summary>
      <ul className="mt-1 space-y-1 border-l border-edge pl-3 text-muted">
        {done.map((q) => <li key={q.id} className="whitespace-pre-wrap">{q.text} <span className="text-ink">— you answered: {shown(answered[q.id]!)}</span></li>)}
      </ul>
    </details>
  ) : null;
  // Every question answered: nothing more to send, only the folded answers.
  if (!open.length) return <div className="mt-2" data-testid="digest">{folded}</div>;
  return (
    <AnswerForm action={answerDigestAction} className="mt-2 space-y-3" testId="digest">
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="id" value={id} />
      {folded}
      {open.map((q) => (
        <fieldset key={q.id} className="space-y-1" data-testid="digest-question">
          <legend className="whitespace-pre-wrap">{q.text}</legend>
          {shownDetail(q) ? <p className="whitespace-pre-wrap text-sm text-muted">{shownDetail(q)}</p> : null}
          {q.refs?.length ? (
            <p className="text-sm">
              {q.refs.map((r, i) => (
                <span key={r}>{i ? " · " : ""}<a className="link-action" href={docHref(packageId, r)}>{pageName(r)}</a></span>
              ))}
            </p>
          ) : null}
          {q.choices && q.group ? <p className="text-sm text-muted" data-testid="digest-for-all">{forAllLine(q.group.places.length + q.group.more)}</p> : null}
          {q.choices ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {q.choices.map((c) => (
                <label key={c} className="flex items-center gap-1.5">
                  <input type="radio" name={`q:${q.id}`} value={c} />
                  {c}{c === q.recommended ? <span className="text-xs text-muted"> (suggested)</span> : null}
                </label>
              ))}
            </div>
          ) : (
            <input name={`q:${q.id}`} maxLength={1000} className="input w-full" placeholder="Your answer" aria-label={q.text} />
          )}
          {q.choices && q.group ? <GroupPlaces packageId={packageId} qid={q.id} choices={q.choices} places={q.group.places} more={q.group.more} /> : null}
          {q.words ? (
            <label className="block text-sm">
              {q.words === "required" ? "In your own words" : "In your own words (if you like)"}
              <textarea name={`w:${q.id}`} data-words-required={q.words === "required" ? "" : undefined} rows={2} maxLength={1000} defaultValue={q.wordsSuggested ?? ""} className="input mt-1 w-full" data-testid="digest-words" />
            </label>
          ) : null}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton name="send" className="btn btn-primary btn-sm" pending="Sending…">Send answers</SubmitButton>
        {recommended ? <SubmitButton className="btn btn-ghost btn-sm" name="acceptAll" value="1" formNoValidate pending="Accepting…">Accept all suggested ({recommended})</SubmitButton> : null}
      </div>
      <p className="text-xs text-muted">Questions you leave empty stay open. Your answers, with your name and your words, go to the assistant, which records them in the course next time it works.</p>
    </AnswerForm>
  );
}

/**
 * A grouped question's places, folded (family FC-16 v1 §3): each listed place as plain text, its detail and its page,
 * with a choice that differs from the answer for all ("Same as all" sends none); "and M more" take the answer for all.
 */
function GroupPlaces({ packageId, qid, choices, places, more }: { packageId: string; qid: string; choices: string[]; places: Place[]; more: number }) {
  return (
    <details className="text-sm" data-testid="digest-places">
      <summary className="cursor-pointer">{placesLine(places.length + more)}</summary>
      <ul className="mt-1 space-y-2 border-l border-edge pl-3">
        {places.map((p) => (
          <li key={p.id} className="space-y-0.5" data-testid="digest-place">
            <p className="whitespace-pre-wrap">{p.text}</p>
            {p.detail ? <p className="whitespace-pre-wrap text-xs text-muted">{p.detail}</p> : null}
            {p.ref ? <p className="text-xs"><a className="link-action" href={docHref(packageId, p.ref)}>{pageName(p.ref)}</a></p> : null}
            <label className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
              Exception for this place
              <select name={`x:${qid}:${p.id}`} defaultValue="" className="input py-0.5 text-sm">
                <option value="">Same as all</option>
                {choices.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="mt-1 pl-3 text-muted">and {more} more (they take the answer for all)</p> : null}
    </details>
  );
}

/** Over a grouped question's choices: they answer every place. */
export function forAllLine(n: number): string {
  return n === 1 ? "For the 1 place:" : `For all ${n} places:`;
}

/** The fold of a grouped question's places. */
export function placesLine(n: number): string {
  return n === 1 ? "The place" : `The ${n} places`;
}

/** After an answered grouped question's answer: how many places took another choice. */
export function exceptionsNote(n: number): string {
  return n ? ` (${n} exception${n === 1 ? "" : "s"})` : "";
}

/** The folded line over a digest's answered questions: they go to the assistant when it next works. */
export function answeredLine(n: number): string {
  return `Answered${n > 1 ? ` (${n})` : ""} — the assistant takes your answers next time`;
}

/** A course change in plain words. */
export function describeOp(op: CourseOp): string {
  switch (op.op) {
    case "addChapters": return `Add chapters: ${op.titles.join(", ")}`;
    case "renameChapter": return `Rename chapter “${op.slug}” to “${op.title}”`;
    case "moveChapter": return `Move chapter “${op.slug}”`;
    case "removeChapter": return `Remove chapter “${op.slug}”`;
    case "setLicense": return `Change the licence to ${licenceLabelOf(op.license)}`;
    case "setCourseDetails": return "Change the course's title or details";
    case "setStatus": return `Mark ${op.paths.length} page${op.paths.length === 1 ? "" : "s"} ${op.status}`;
    default: return `Change the course (${op.op})`;
  }
}

export function ProposalItem({ packageId, id, op, mayDecide }: { packageId: string; id: string; op: CourseOp; mayDecide: boolean }) {
  return (
    <div className="mt-2" data-testid="proposal">
      <p>{describeOp(op)}</p>
      {mayDecide ? (
        <form className="mt-2 flex flex-wrap gap-2">
          <SubmitButton name="approve" className="btn btn-primary btn-sm" pending="Approving…" formAction={decideProposalAction.bind(null, packageId, id, true)}>Approve</SubmitButton>
          <SubmitButton name="decline" className="btn btn-ghost btn-sm" pending="Declining…" formAction={decideProposalAction.bind(null, packageId, id, false)}>Decline</SubmitButton>
        </form>
      ) : <p className="mt-1 text-muted">{op.op === "setLicense" ? "Waiting for the course owner." : "Waiting for the course owner or deputy."}</p>}
    </div>
  );
}
