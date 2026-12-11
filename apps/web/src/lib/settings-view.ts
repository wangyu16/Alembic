/**
 * Settings → Details & licence (course-map-v3 §2, §3; step 2b): the licence choices the owner is offered and what the
 * last licence or title change did. The licence is the course type's (its `licences.choices`); for a course adapted
 * from another, only the licences the original's allow (the committer refuses the others too: `relicenceCheck`). A
 * changed licence takes effect at the next Publish (the licence and citation files go out with it) and is recorded in
 * History by its commit. Pure.
 */
import type { SiteType } from "@alembic/package-contract";
import { relicenceCheck } from "@alembic/package-ops";

export interface LicenceChoice { id: string; label: string; open: boolean; current: boolean; allowed: boolean; why?: string }

/** The type's licences, the current one marked; `upstream`: the licences of the original (an adapted course), else null. */
export function licenceChoices(def: SiteType | undefined, current: string | undefined, upstream: readonly string[] | null): LicenceChoice[] {
  return (def?.licences?.choices ?? []).map((c) => {
    const refused = (upstream ?? []).map((u) => relicenceCheck(u, c.id)).find((r) => !r.ok) as { ok: false; reason: string } | undefined;
    const isCurrent = c.id === current;
    // The current licence is always shown as chosen, whatever the original's say (it is what the course has).
    return { id: c.id, label: c.label, open: c.open, current: isCurrent, allowed: isCurrent || !refused, ...(refused && !isCurrent ? { why: refused.reason } : {}) };
  });
}

/** Said under the licence's choice. */
export const LICENCE_AFTER_PUBLISH = "A new licence takes effect at your next Publish: the licence and citation files on the website change then.";

/** How long the last change's line stays after it ends. */
export const SETTINGS_OUTCOME_MS = 10 * 60_000;

type Row = { status: string; result: unknown; finished_at: string | null } | null;

/** The line under the licence after its last change (`courseop:licence:` rows): on its way, done, refused, failed. */
export function licenceOutcomeLine(row: Row, now: number = Date.now()): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") return { text: "Changing the licence…", tone: "text-muted" };
  if (!row.finished_at || now - Date.parse(row.finished_at) > SETTINGS_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { reason?: unknown };
  if (row.status === "done") return { text: `The licence is changed. ${LICENCE_AFTER_PUBLISH}`, tone: "text-ok" };
  if (row.status === "refused") return { text: `The licence wasn't changed: ${typeof r.reason === "string" && r.reason ? r.reason : "the course didn't take it"}.`, tone: "text-muted" };
  return { text: "The licence couldn't be changed. Nothing was changed; please try again.", tone: "text-danger" };
}

/** The line under the course's title after its last rename (`courseop:title:` rows). */
export function titleOutcomeLine(row: Row, now: number = Date.now()): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") return { text: "Renaming the course…", tone: "text-muted" };
  if (!row.finished_at || now - Date.parse(row.finished_at) > SETTINGS_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { reason?: unknown };
  if (row.status === "done") return { text: "The course is renamed. Discover and the website show the new name after your next Publish.", tone: "text-ok" };
  if (row.status === "refused") return { text: `The course wasn't renamed: ${typeof r.reason === "string" && r.reason ? r.reason : "the course didn't take it"}.`, tone: "text-muted" };
  return { text: "The course couldn't be renamed. Nothing was changed; please try again.", tone: "text-danger" };
}
