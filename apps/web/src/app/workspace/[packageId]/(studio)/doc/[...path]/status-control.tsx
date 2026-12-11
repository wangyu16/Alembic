"use client";

import { useRef, useState, useTransition } from "react";
import { ChevronDown } from "lucide-react";
import type { FileStatus } from "@alembic/package-contract";
import { removeNowAction, setDocStatusAction } from "./status-actions";

/**
 * A page's status, always in sight in the bar: the badge opens its changes (Draft or Completed; for the owner or
 * deputy, take it off the website or bring it back). Shown at once; saved in the background (no reload of the editor).
 */
export function StatusControl({ packageId, path, status: initial, published, canEdit, lead, editReturnsToDraft = false, planning = false }: {
  packageId: string; path: string; status: FileStatus; published: boolean; canEdit: boolean; lead: boolean; editReturnsToDraft?: boolean;
  /** A planning page: public, not listed (contract draft 19): published when completed, never in the website's lists. */
  planning?: boolean;
}) {
  const [status, setStatus] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [removing, startRemoving] = useTransition();
  const [removed, setRemoved] = useState(false);
  // Choosing redraws the menu at once (its items change with the status), so it closes itself here rather than
  // relying on the studio's close-on-choose, which would find the chosen item already gone.
  const menu = useRef<HTMLDetailsElement>(null);
  // The new status shows at once (outside the transition, which would hold it back until the server answers).
  const change = (to: "completed" | "draft" | "withdrawn" | "public") => {
    const before = status;
    if (menu.current) menu.current.open = false;
    setStatus(to === "public" ? "draft" : to);
    setNote(null);
    start(async () => {
      const r = await setDocStatusAction(packageId, path, to);
      if (!r.ok) { setStatus(before); setNote(r.message ?? "Not saved."); }
    });
  };
  // "Take it off the website now" (course-map-v3 V5): a Publish that only removes this page from the public copy.
  const removeNow = () => {
    if (menu.current) menu.current.open = false;
    setNote(null);
    startRemoving(async () => {
      const r = await removeNowAction(packageId, path);
      setNote(r.message);
      if (r.ok) setRemoved(true);
    });
  };
  const word = status === "completed" ? "Completed" : status === "withdrawn" ? "Off the website" : "Draft";
  // On a phone the status is a coloured dot (its word in the menu and for screen readers), so the page's name fits.
  const badge = (
    <>
      <span className={`badge hidden sm:inline-flex ${status === "completed" ? "badge-ok" : status === "withdrawn" ? "badge-warn" : ""}`}>{word}</span>
      <span aria-hidden className={`size-2.5 rounded-full sm:hidden ${status === "completed" ? "bg-ok" : status === "withdrawn" ? "bg-warn" : "border border-muted"}`} />
      <span className="sr-only sm:hidden">{word}</span>
      {/* In the bar's room: "not listed" on a tablet, the whole phrase from a laptop up; always in the menu. */}
      {planning ? <span className="ml-1 hidden whitespace-nowrap text-xs text-muted sm:inline" title="A planning page: public when completed, but not listed on the website"><span className="lg:hidden">not listed</span><span className="hidden lg:inline">public · not listed</span></span> : null}
      {planning ? <span className="sr-only sm:hidden">, public · not listed</span> : null}
    </>
  );
  const item = "rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated disabled:opacity-60";
  const actions = [
    canEdit && status === "draft" ? <button key="c" type="button" data-close className={item} disabled={pending} onClick={() => change("completed")}>Mark completed</button> : null,
    canEdit && status === "completed" ? <button key="d" type="button" data-close className={item} disabled={pending} onClick={() => change("draft")}>Back to draft</button> : null,
    lead && status === "withdrawn" ? <button key="bc" type="button" data-close className={item} disabled={pending} onClick={() => change("completed")}>Bring back as completed</button> : null,
    lead && status === "withdrawn" ? <button key="bd" type="button" data-close className={item} disabled={pending} onClick={() => change("public")}>Bring back as a draft</button> : null,
    lead && published && status !== "withdrawn" ? <button key="t" type="button" data-close className={item} disabled={pending} onClick={() => change("withdrawn")}>Take off the website<span className="block text-xs text-muted">at the next Publish</span></button> : null,
    // Move to Private (course-map-v3 V6): anyone who may edit it; the confirmation page says what goes with it, and
    // refuses the course type's own pages with a plain reason.
    canEdit ? <a key="mv" href={`/workspace/${packageId}/move/${path.split("/").map(encodeURIComponent).join("/")}`} className={item} data-testid="move-to-private">Move to Private…<span className="block text-xs text-muted">never published</span></a> : null,
    lead && published && status === "withdrawn" && !removed ? <button key="now" type="button" data-close className={item} disabled={pending || removing} onClick={removeNow} data-testid="remove-now">{removing ? "Taking it off…" : "Take it off the website now"}<span className="block text-xs text-muted">removes only this page from the public copy</span></button> : null,
  ].filter(Boolean);
  return (
    <span className="flex shrink-0 items-center gap-1.5" data-testid="doc-status">
      {actions.length ? (
        <details ref={menu} className="relative" data-popover>
          <summary className="btn btn-ghost btn-sm cursor-pointer list-none gap-1 px-1.5 [&::-webkit-details-marker]:hidden" title="This page's status">
            {badge}<ChevronDown aria-hidden className="size-3.5" />
          </summary>
          <div className="panel absolute right-0 z-50 mt-1 flex w-60 flex-col gap-0.5 p-1.5 text-sm shadow-lg">
            <p className="px-2 py-1 text-xs text-muted sm:hidden">This page: {word}</p>
            {planning ? <p className="px-2 py-1 text-xs text-muted">A planning page: public · not listed. When completed it is published (other teachers can adapt the course) but not listed on the website.</p> : null}
            {actions}
            {editReturnsToDraft && status === "completed" ? <p className="px-2 py-1 text-xs text-muted">An edit makes it a draft again (Settings → Editing).</p> : null}
          </div>
        </details>
      ) : <span className="flex items-center">{badge}</span>}
      {pending ? <span className="hidden text-xs text-muted sm:inline">saving…</span> : null}
      {removing ? <span className="hidden text-xs text-muted sm:inline" role="status">taking it off…</span> : null}
      {!lead && published && status === "withdrawn" ? <span className="hidden text-xs text-muted sm:inline">leaves the website at the next Publish</span> : null}
      {note ? <span className={`text-xs ${removed ? "text-muted" : "text-danger"}`} role="status">{note}</span> : null}
    </span>
  );
}
