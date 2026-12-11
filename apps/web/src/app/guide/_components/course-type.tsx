/**
 * What the guide says about a course's structure, read from the site type
 * definition (today Coursewerk's oer-course type), never written into the
 * guide: which documents a unit has, their names and groups, the licences.
 * Another course type shows its own. Alembic is mechanism, never content
 * (FD-09, FD-10).
 */
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";

export const def = siteType(DEFAULT_SITE_TYPE).definition;

/** The definition's words: "chapter", "chapters", "course". */
export const UNIT = def.names.unit ?? "unit";
export const UNITS = def.names.units ?? `${UNIT}s`;
export const SITE = def.names.site;
export const FIRST_UNIT = def.units?.first;

export const unitDocs = def.documents.filter((d) => d.scope === "unit");
export const requiredUnitDocs = unitDocs.filter((d) => d.required);
export const siteDocs = def.documents.filter((d) => d.scope === "site");
/** Unit documents where each ## section is its own place when two people write at once. */
export const sectionDocs = unitDocs.filter((d) => d.edits === "sections");

/** Documents that plan others (a "plans" relation in the definition), in definition order. */
const planning = new Set((def.relations ?? []).filter((r) => r.kind === "plans").map((r) => r.from));
export const planningDocs = unitDocs.filter((d) => planning.has(d.id));
/** Documents the website doesn't list (`website: false`): planning pages, public, not listed (published when completed). */
export const offWebsiteDocs = def.documents.filter((d) => d.website === false);
/** The first unit document in plain text that plans nothing (a reading page), and the first slide deck: for walkthroughs. */
export const firstPageDoc = unitDocs.find((d) => d.format === "md" && !planning.has(d.id));
export const slidesDoc = unitDocs.find((d) => d.format === "slides");

/**
 * A course detail the type takes from a page's section (`details[].from`), e.g. the description from the course map's
 * "Summary": the detail's label, the page's label and the heading. Undefined when the type declares none.
 */
export const derivedDetail = (def.details ?? [])
  .map((d) => (d.from ? { label: d.label, page: siteDocs.find((s) => s.id === d.from!.doc)?.label, heading: d.from.heading } : undefined))
  .find((d): d is { label: string; page: string; heading: string } => !!d?.page);

/** The course-wide page whose chapter list Alembic keeps in step with the chapters (`documents[].generated`). */
export const chapterListDoc = def.documents
  .filter((d) => d.generated)
  .map((d) => ({ label: d.label, heading: d.generated!.heading }))[0];

export const licences = def.licences?.choices ?? [];
export const defaultLicence = licences.find((l) => l.id === def.licences?.default);

/** "a", "a and b", "a, b and c". */
export function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Bold labels in a sentence: <strong>A</strong>, <strong>B</strong> and <strong>C</strong>. */
export function LabelList({ labels }: { labels: readonly string[] }) {
  return (
    <>
      {labels.map((l, i) => (
        <span key={l}>
          {i === 0 ? "" : i === labels.length - 1 ? " and " : ", "}
          <strong>{l}</strong>
        </span>
      ))}
    </>
  );
}

/** A unit's documents as a table, by the definition's groups. */
export function UnitDocsTable() {
  const groups = def.groups.map((g) => ({ ...g, docs: unitDocs.filter((d) => d.group === g.id) })).filter((g) => g.docs.length);
  return (
    <div className="overflow-x-auto" data-testid="unit-docs">
      <table className="w-full border-collapse text-left text-[0.95rem]">
        <thead>
          <tr className="border-b border-edge text-ink">
            <th scope="col" className="py-2 pr-4 font-medium">Group</th>
            <th scope="col" className="py-2 font-medium">Documents</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.id} className="border-b border-edge-soft align-top">
              <th scope="row" className="py-2 pr-4 font-medium whitespace-nowrap text-ink">{g.label}</th>
              <td className="py-2">
                {g.docs.map((d, i) => (
                  <span key={d.id}>
                    {i ? ", " : ""}
                    {d.label}
                    {d.required && d.website === false ? " (always started; public · not listed)" : d.required ? " (always started)" : d.website === false ? " (public · not listed)" : ""}
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The kinds of page a front page's chapter list can show (the definition's `unitLinks`), and the two it starts with. */
export const frontKinds = (def.website?.unitLinks ?? unitDocs.map((d) => d.id)).map((id) => unitDocs.find((d) => d.id === id)?.label).filter((l): l is string => !!l);
/** The site document the website's front page links as its About page (the definition's first front link). */
export const aboutDoc = (def.website?.front ?? []).map((e) => ((e as { show: string; doc?: string }).show === "link" ? siteDocs.find((d) => d.id === (e as { doc?: string }).doc) : undefined)).find((d) => !!d);
