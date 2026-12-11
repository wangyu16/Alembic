import Link from "next/link";
import type { DerivedDetailView } from "@/lib/derived-details-view";
import { docLink } from "@/lib/course-section-data";
import { SubmitButton } from "../../../submit-button";
import { setDetailSourceAction } from "./actions";

/**
 * Settings → Details for a detail the course type takes from a page (course-map-v3 §3, §4.1): once the course chose
 * the page as its one home, the detail is shown read-only ("comes from <page> → <heading>; edit it there", with a
 * link); until then, the typed field stays (above) and, when the page's section has text, the switch is offered with
 * what it would show. The labels are the course type's; Alembic names no page or heading.
 */
export function DerivedDetails({ packageId, views, mayLead }: { packageId: string; views: readonly DerivedDetailView[]; mayLead: boolean }) {
  if (!views.length) return null;
  return (
    <div className="mt-3 space-y-3">
      {views.map((v) => (v.source === "from" ? <FromPage key={v.id} packageId={packageId} v={v} mayLead={mayLead} /> : <Offer key={v.id} packageId={packageId} v={v} mayLead={mayLead} />))}
    </div>
  );
}

function FromPage({ packageId, v, mayLead }: { packageId: string; v: DerivedDetailView; mayLead: boolean }) {
  const page = v.docLabel.toLowerCase();
  const shown = v.published ?? v.typed;
  return (
    <div className="rounded-md border border-edge p-3" data-testid="derived-detail" data-detail={v.id}>
      <p className="font-medium">{v.label}</p>
      {shown ? <p className="mt-1 whitespace-pre-line text-muted" data-testid="derived-detail-value">{shown}</p>
        : <p className="mt-1 text-muted">Not published yet.</p>}
      <p className="mt-2">
        Comes from the {page} → “{v.heading}”; edit it there.{" "}
        <Link prefetch={false} href={docLink(packageId, v.path)} className="underline" data-testid="derived-detail-open">Open the {page}</Link>
      </p>
      {!v.pageCompleted ? (
        <p className="mt-1 text-xs text-muted" data-testid="derived-detail-draft">The {page} is a draft, so the {v.label.toLowerCase()} stays as published until the {page} is completed and published again.</p>
      ) : v.changes && v.next ? (
        <p className="mt-1 text-xs text-muted" data-testid="derived-detail-next">At the next Publish it becomes: “{v.next}”</p>
      ) : v.fromPage === null ? (
        <p className="mt-1 text-xs text-muted" data-testid="derived-detail-empty">The {page} has no text under “{v.heading}” (or the heading is there twice), so the {v.label.toLowerCase()} stays as it is.</p>
      ) : null}
      {mayLead ? (
        <form action={setDetailSourceAction.bind(null, packageId, v.id, "typed", "settings")} className="mt-2">
          <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">Type it here instead</SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

function Offer({ packageId, v, mayLead }: { packageId: string; v: DerivedDetailView; mayLead: boolean }) {
  const page = v.docLabel.toLowerCase();
  if (!mayLead || v.fromPage === null) return null;
  return (
    <div className="rounded-md border border-edge p-3" data-testid="derived-detail-offer" data-detail={v.id}>
      <p className="font-medium">Use your {page}’s “{v.heading}” as the {v.label.toLowerCase()}</p>
      <p className="mt-1 text-muted">
        Then the {v.label.toLowerCase()} has one home: you edit it in the {page}, and each Publish takes it from the published {page}.
        Your text above stays here, so you can copy anything from it into the {page} first.
      </p>
      <p className="mt-2 text-xs font-medium">What it would show:</p>
      <p className="mt-1 whitespace-pre-line text-muted" data-testid="derived-detail-preview">{v.fromPage}</p>
      {!v.pageCompleted ? <p className="mt-1 text-xs text-muted">The {page} is a draft: it is used once it is completed and published.</p> : null}
      <form action={setDetailSourceAction.bind(null, packageId, v.id, "from", "settings")} className="mt-2">
        <SubmitButton className="btn btn-ghost btn-sm" pending="Saving…">{`Use the ${page}’s “${v.heading}”`}</SubmitButton>
      </form>
    </div>
  );
}
