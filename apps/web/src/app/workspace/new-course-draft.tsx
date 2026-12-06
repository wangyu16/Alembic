"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The New course form kept in this browser (G9 blind run): what was typed survives the trip to GitHub and back when
 * GitHub is connected for the first time, and the course is then created on its own, once. The draft is per person
 * (keyed by their id), forgotten when a course with its title has been made since it was kept, and after a day.
 */
type Draft = { title: string; license: string; chapters: string; start: boolean; at: number; sent: boolean; auto: boolean };

const DAY_MS = 24 * 60 * 60_000;
export const draftKey = (uid: string) => `alembic:new-course:${uid}`;

/** The kept draft, or null (none, unreadable, a day old, or already made into a course). */
export function keptDraft(raw: string | null, made: ReadonlyArray<{ title: string; at: string }>, now = Date.now()): Draft | null {
  if (!raw) return null;
  let d: Partial<Draft>;
  try {
    d = JSON.parse(raw) as Partial<Draft>;
  } catch {
    return null;
  }
  if (!d || typeof d !== "object" || typeof d.at !== "number" || now - d.at > DAY_MS) return null;
  const title = typeof d.title === "string" ? d.title : "";
  const chapters = typeof d.chapters === "string" ? d.chapters : "";
  if (!title.trim() && !chapters.trim()) return null;
  // A course with this title made since the draft was kept: the draft became that course.
  if (title.trim() && made.some((m) => m.title === title.trim().slice(0, 200) && Date.parse(m.at) >= d.at! - 60_000)) return null;
  return { title, chapters, license: typeof d.license === "string" ? d.license : "", start: d.start === true, at: d.at, sent: d.sent === true, auto: d.auto === true };
}

/** Whether the kept draft is to be created now: it was sent, GitHub has just been connected, and it wasn't tried yet. */
export const createsNow = (d: Draft | null, notice: string | undefined): boolean => !!d && d.sent && !d.auto && notice === "connected";

export function NewCourseDraft({ uid, notice, made }: { uid: string; notice?: string; made: ReadonlyArray<{ title: string; at: string }> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const key = draftKey(uid);
    const store = (() => { try { return window.localStorage; } catch { return null; } })();
    const field = (name: string) => form.elements.namedItem(name) as (HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement) | null;
    const read = (): Draft => ({
      title: field("title")?.value ?? "", license: field("license")?.value ?? "", chapters: field("chapters")?.value ?? "",
      start: field("start")?.checked === true, at: Date.now(), sent: false, auto: false,
    });
    const write = (d: Draft) => { try { store?.setItem(key, JSON.stringify(d)); } catch { /* storage full or off: nothing kept */ } };

    const draft = keptDraft(store?.getItem(key) ?? null, made);
    if (!draft) { try { store?.removeItem(key); } catch { /* ignore */ } }
    else {
      const t = field("title"), c = field("chapters"), l = field("license"), s = field("start");
      if (t && !t.value) t.value = draft.title;
      if (c && !c.value) c.value = draft.chapters;
      if (l && draft.license && [...l.options].some((o) => o.value === draft.license)) l.value = draft.license;
      if (s) s.checked = draft.start;
      setRestored(true);
      // New course is closed by default (owner 2026-11-28): what was typed before is shown, not kept out of sight.
      const box = form.closest("details");
      if (box) box.open = true;
    }
    // Typing keeps the draft; pressing Create marks it sent (the trip to GitHub may start from here).
    let auto = false;
    const onInput = () => write({ ...read(), auto });
    const onSubmit = () => write({ ...read(), sent: true, auto });
    form.addEventListener("input", onInput);
    form.addEventListener("change", onInput);
    form.addEventListener("submit", onSubmit);
    if (createsNow(draft, notice)) {
      // Once only: if the course can't be made now, the form stays filled for a press of Create.
      auto = true;
      write({ ...draft!, auto: true });
      setCreating(draft!.title.trim());
      form.requestSubmit();
    }
    return () => {
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onInput);
      form.removeEventListener("submit", onSubmit);
    };
    // Once per page: the form's own fields are the state from here on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <span ref={ref} className="contents">
      {notice === "connected" ? (
        <p className="text-sm text-ok" role="status">
          {creating ? `GitHub is connected. Creating “${creating}”… (about 15 seconds)` : "GitHub is connected. You can create the course now."}
        </p>
      ) : restored ? (
        <p className="text-sm text-muted" role="status">What you typed before is filled in below.</p>
      ) : null}
    </span>
  );
}
