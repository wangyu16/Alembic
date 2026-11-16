/**
 * The pages related to a page by its course type (workspace UI v3 §7, "Open its plan beside"): the type's
 * `relations` ("plans", "pairs") between its documents, read from the definition, never hard-coded. Pure.
 */
import { DEFAULT_SITE_TYPE, SITE_TYPES } from "@alembic/package-contract";

export type Relation = "plan" | "planned" | "pair";
export interface Related { path: string; relation: Relation; label: string }

type Doc = { id: string; label: string; path: string; scope?: string };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The document type a path is, and its unit, or null. */
function typeOf(docs: readonly Doc[], path: string): { doc: Doc; unit: string | null } | null {
  for (const d of docs) {
    if (!d.path || d.path.endsWith("/")) continue;
    if (d.path.includes("{unit}")) {
      const m = new RegExp(`^${esc(d.path).replace(esc("{unit}"), "([a-z0-9][a-z0-9-]*)")}$`).exec(path);
      if (m) return { doc: d, unit: m[1]! };
    } else if (d.path === path) return { doc: d, unit: null };
  }
  return null;
}

/**
 * `key`: the course's own type (`type@major`); the default type only where no course is in hand (the panel's remembered
 * relation). A type this Alembic doesn't carry relates nothing.
 */
export function relatedDocs(path: string, exists: (p: string) => boolean, key: string = DEFAULT_SITE_TYPE): Related[] {
  const t = SITE_TYPES.get(key);
  if (!t) return [];
  const def = t.definition as unknown as { documents: Doc[]; relations?: Array<{ from: string; to: string; kind: "plans" | "pairs" }> };
  const here = typeOf(def.documents, path);
  if (!here) return [];
  const out: Related[] = [];
  for (const r of def.relations ?? []) {
    const otherId = r.from === here.doc.id ? r.to : r.to === here.doc.id ? r.from : null;
    if (!otherId) continue;
    const other = def.documents.find((d) => d.id === otherId);
    if (!other) continue;
    const p = other.path.includes("{unit}") ? (here.unit ? other.path.replace("{unit}", here.unit) : null) : other.path;
    if (!p || !exists(p)) continue;
    const relation: Relation = r.kind === "pairs" ? "pair" : r.to === here.doc.id ? "plan" : "planned";
    out.push({ path: p, relation, label: other.label });
  }
  // Its plan first, then what it plans, then its pair.
  const order: Record<Relation, number> = { plan: 0, planned: 1, pair: 2 };
  return out.sort((a, b) => order[a.relation] - order[b.relation]);
}
