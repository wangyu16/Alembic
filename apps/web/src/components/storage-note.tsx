"use client";
/**
 * The calm, one-time note that this browser won't keep Alembic's storage for good (Door F; hands-on check 2026-11-12:
 * before, it showed only after ticking "Keep on this device"). On the courses page's account area and the offline page,
 * whichever comes first after the refusal (the request is made when a course is first kept on this device, when a
 * change is kept here, and when the app is installed). OK hides it for good, everywhere.
 */
import { useEffect, useState } from "react";
import { STORAGE_NOTE_SEEN, STORAGE_REFUSED_EVENT, storageNoteDue } from "@/lib/persist-storage";

export function StorageNote() {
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
  return (
    <section className="notice flex flex-col gap-2 text-sm sm:flex-row sm:items-center sm:justify-between" data-testid="storage-note" aria-label="About this device">
      <p className="text-ink">This browser keeps Alembic&apos;s storage only for now: if the device runs short of room, it may clear the courses kept here. Changes not yet in a course are sent as soon as you&apos;re online.</p>
      <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={ok}>OK</button>
    </section>
  );
}
