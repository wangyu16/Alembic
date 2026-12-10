/**
 * Which This semester page opens as its form (course-map-v3 §5): a common item's page of a kind with a form, for those
 * who may change it, and only where the forms are switched on (`ALEMBIC_TERM_FORMS=1`, `termFormsEnabled`; off, the
 * page editor as before the forms). Pure.
 */
import { isTermFormKind, type TermFormKind } from "@alembic/package-contract";

export function termFormFor(a: { item: { kind: string } | null; kind: string; mayWrite: boolean; enabled: boolean }): TermFormKind | undefined {
  if (!a.enabled || !a.item || a.kind !== "md" || !a.mayWrite) return undefined;
  return isTermFormKind(a.item.kind) ? a.item.kind : undefined;
}
