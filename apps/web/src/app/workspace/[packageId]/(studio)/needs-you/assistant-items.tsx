import { licenceLabelOf, type CourseOp } from "@alembic/package-ops";
import { pageName } from "@/lib/page-name";
import { answerDigestAction, decideProposalAction } from "./actions";
import { AnswerForm } from "./answer-form";

type Q = { id: string; text: string; choices?: string[]; recommended?: string; detail?: string; refs?: string[]; words?: "required" | "optional"; wordsSuggested?: string };
type A = Record<string, { answer?: string; words?: string } | string>;

/**
 * The assistant's questions in one item (agent-runtime §14.1, §22): its text as plain text, never markup; the only
 * links are Alembic's own, to course pages named by checked course paths. Questions already answered show the answer.
 */
export function DigestItem({ packageId, id, questions, answered = {} }: { packageId: string; id: string; questions: Q[]; answered?: A }) {
  const open = questions.filter((q) => !(q.id in answered));
  const done = questions.filter((q) => q.id in answered);
  const recommended = open.filter((q) => q.recommended && (q.words !== "required" || q.wordsSuggested)).length;
  const shown = (a: A[string]) => (typeof a === "string" ? a : a.answer ?? "");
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
          {q.detail ? <p className="whitespace-pre-wrap text-sm text-muted">{q.detail}</p> : null}
          {q.refs?.length ? (
            <p className="text-sm">
              {q.refs.map((r, i) => (
                <span key={r}>{i ? " · " : ""}<a className="link-action" href={`/workspace/${packageId}/doc/${r.split("/").map(encodeURIComponent).join("/")}`}>{pageName(r)}</a></span>
              ))}
            </p>
          ) : null}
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
          {q.words ? (
            <label className="block text-sm">
              {q.words === "required" ? "In your own words" : "In your own words (if you like)"}
              <textarea name={`w:${q.id}`} data-words-required={q.words === "required" ? "" : undefined} rows={2} maxLength={1000} defaultValue={q.wordsSuggested ?? ""} className="input mt-1 w-full" data-testid="digest-words" />
            </label>
          ) : null}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary btn-sm">Send answers</button>
        {recommended ? <button className="btn btn-ghost btn-sm" name="acceptAll" value="1" formNoValidate>Accept all suggested ({recommended})</button> : null}
      </div>
      <p className="text-xs text-muted">Questions you leave empty stay open. Your answers, with your name and your words, go to the assistant, which records them in the course next time it works.</p>
    </AnswerForm>
  );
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
          <button className="btn btn-primary btn-sm" formAction={decideProposalAction.bind(null, packageId, id, true)}>Approve</button>
          <button className="btn btn-ghost btn-sm" formAction={decideProposalAction.bind(null, packageId, id, false)}>Decline</button>
        </form>
      ) : <p className="mt-1 text-muted">{op.op === "setLicense" ? "Waiting for the course owner." : "Waiting for the course owner or deputy."}</p>}
    </div>
  );
}
