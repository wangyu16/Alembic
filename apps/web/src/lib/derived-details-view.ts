/**
 * What Settings and the Publish page say about a detail taken from a page (course-map-v3 §4.1, contract draft 21):
 * its one home (the type's document and heading), how the course fills it now, what the public copy shows, what the
 * page gives, and what the next Publish will show. The rule itself is package-ops' `publicDetailsOf` (the one the
 * Publish job applies), so these pages can't disagree with the job. Pure.
 */
import { derivedDetails, detailSourceOf, derivedValue, type SiteType, type StatusMap, statusOf } from "@alembic/package-contract";
import { publicDetailsOf } from "@alembic/package-ops";

export interface DerivedDetailView {
  id: string;
  label: string;
  /** The page it comes from ("Course map") and the section's heading ("Summary"). */
  docLabel: string;
  heading: string;
  path: string;
  source: "typed" | "from";
  /** The value typed in Settings ("" when none). */
  typed: string;
  /** What the public copy shows now (the last Publish); undefined when unknown or never published. */
  published?: string;
  /** What the page's section gives as it is now (null: nothing usable — no such heading, twice, or empty). */
  fromPage: string | null;
  /** The page is completed: its text goes out at the next Publish (a draft keeps the published value). */
  pageCompleted: boolean;
  /** What the next Publish will show for this detail (source "from"), and whether that differs from the public copy. */
  next?: string;
  changes: boolean;
}

/** The public copy's details, read from its alembic.json as recorded with the last Publish (undefined: unknown). */
export function publicDetailsFrom(lastPublic: unknown): Record<string, string> | undefined {
  if (!lastPublic || typeof lastPublic !== "object" || Array.isArray(lastPublic)) return undefined;
  const d = (lastPublic as { details?: unknown }).details;
  if (!d || typeof d !== "object" || Array.isArray(d)) return {};
  return Object.fromEntries(Object.entries(d as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
}

/**
 * One view per detail the course type takes from a page. `pageText`: the page as it is now (null: not started or not
 * read); `goesOut`: whether a Publish now would put that text out (completed, and not held or blocked by a link into
 * Private); `lastPublic`: the public copy's details.
 */
export function derivedDetailViews(
  def: SiteType | undefined,
  manifest: { details?: Record<string, string> | undefined; detailSources?: Record<string, string> | undefined; status?: StatusMap | undefined; type?: string | undefined } & Record<string, unknown>,
  pageText: (path: string) => string | null,
  lastPublic: Record<string, string> | undefined,
  goesOut?: (path: string) => boolean,
): DerivedDetailView[] {
  if (!def) return [];
  return derivedDetails(def).map((d) => {
    const id = d.detail.id;
    const text = pageText(d.path);
    const pageCompleted = statusOf(manifest.status, d.path) === "completed";
    const out = goesOut ? goesOut(d.path) : pageCompleted;
    const source = detailSourceOf(manifest, id);
    const view: DerivedDetailView = {
      id, label: d.detail.label, docLabel: d.docLabel, heading: d.heading, path: d.path, source,
      typed: manifest.details?.[id] ?? "",
      ...(lastPublic?.[id] !== undefined ? { published: lastPublic[id] } : {}),
      fromPage: derivedValue(text, d.heading, d.detail.max, d.detail.type),
      pageCompleted, changes: false,
    };
    if (source === "from") {
      // The job's own rule, on the page as it would go out now.
      const files = new Map(out && text !== null ? [[d.path, { text, origin: "unit" }]] : []);
      const { details } = publicDetailsOf(manifest as never, def, files, manifest.status, new Set(), lastPublic);
      const next = details[id];
      if (next !== undefined) view.next = next;
      view.changes = (next ?? "") !== (lastPublic?.[id] ?? "");
    }
    return view;
  });
}

/** The details the next Publish will show (derived ones by their view, the rest as typed): for "details changed since". */
export function expectedDetails(typed: Record<string, string> | undefined, views: readonly DerivedDetailView[]): Record<string, string> {
  const out: Record<string, string> = { ...(typed ?? {}) };
  for (const v of views) {
    if (v.source !== "from") continue;
    if (v.next !== undefined) out[v.id] = v.next;
    else delete out[v.id];
  }
  return out;
}
