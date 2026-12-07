import { SubmitButton } from "../../../../submit-button";

/**
 * Start a term (course-map-v3 §5): its name, the term whose items it starts from (the current one first), current or
 * not. The "start from" choice is keyed by the current term, so after Make current the page's refresh shows the new
 * current term chosen, never the one chosen when the page first came (UI-3: a choice that shows the state follows it).
 */
export function StartTermForm({ action, terms, current, busy }: {
  action: (form: FormData) => Promise<void>; terms: ReadonlyArray<{ slug: string; title: string }>; current: string | null; busy: boolean;
}) {
  return (
    <form action={action} className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="start-term">
      <input name="title" required maxLength={100} placeholder="New term, e.g. Spring 2027" aria-label="Name of the new term" className="input min-w-0 flex-1 basis-48" />
      {terms.length ? (
        <label className="flex min-w-0 max-w-full items-center gap-1.5">start from
          <select key={current ?? ""} name="from" defaultValue={current ?? ""} className="input min-w-0 py-1" aria-label="Start from the items of" data-testid="start-term-from">
            <option value="">nothing (empty)</option>
            {terms.map((t) => <option key={t.slug} value={t.slug}>{t.title}’s items</option>)}
          </select>
        </label>
      ) : null}
      <label className="flex items-center gap-1"><input type="checkbox" name="current" defaultChecked /> make it the current term</label>
      <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…" disabled={busy}>Start term</SubmitButton>
      <p className="w-full text-xs text-muted">A term started from another gets its items’ titles, order and pages, all switched off until you switch each on; uploaded files are not copied.</p>
    </form>
  );
}
