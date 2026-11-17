"use client";
/**
 * The calm, one-time note that this browser won't keep Alembic's storage for good (Door F; hands-on check 2026-11-12:
 * before, it showed only after ticking "Keep on this device"). On the courses page's account area and the offline page,
 * whichever comes first after the refusal (the request is made when a course is first kept on this device, when a
 * change is kept here, and when the app is installed). OK hides it for good, everywhere.
 */
import { useEffect, useState } from "react";
import { STORAGE_NOTE_SEEN, STORAGE_REFUSED_EVENT, storageNoteDue } from "@/lib/persist-storage";

export function StorageNote({ bar = false }: { bar?: boolean } = {}) {
  const [due, setDue] = useState(false);
  useEffect(() => {
    setDue(storageNoteDue());
    // A refusal while the page is open (the first course kept, an edit offline): said now, not at the next visit.
    const on = () => setDue(storageNoteDue());
    window.addEventListener(STORAGE_REFUSED_EVENT, on);
    return () => window.removeEventListener(STORAGE_REFUSED_EVENT, on);
  }, []);
  if (!due) return null;
  const ok = () => { try { localStorage.setItem(STORAGE_NOTE_SEEN, "1"); } catch { /* storage off */ } setDue(false); };
  // Above an open page: a slim full-width line in the flow, as the other notes there, never a card over the page's
  // own header (G9 critic 4).
  return (
    <section className={bar ? "notice flex items-center gap-3 rounded-none border-x-0 border-t-0 px-3 py-1.5 text-xs" : "notice flex flex-col gap-2 text-sm sm:flex-row sm:items-center sm:justify-between"} data-testid="storage-note" aria-label="About this device">
      <p className="min-w-0 flex-1 text-ink">This browser keeps Alembic’s storage only for now: if the device runs short of room, it may clear the courses kept here. Changes not yet in a course are sent as soon as you’re online.</p>
      <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={ok}>OK</button>
    </section>
  );
}
