"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshWhile } from "../publish/refresh-while";
import { ImageOff, X } from "lucide-react";
import { MAX_UPLOAD_BYTES, type About } from "@alembic/package-contract";
import { FileDrive } from "@/components/file-drive/file-drive";
import type { DriveEntry, DriveOp, DrivePlaceView, DriveResult } from "@/lib/file-drive-types";
import { docHref } from "@/lib/studio";
import { removeAssetAction, saveAboutAction } from "./actions";

/**
 * Pictures & media as a drive (docs/specs/v3/file-drive-v3.md, owner 2026-12-10; workspace UI v3 §6): every picture in
 * its folder with its preview, where it is used, and its description (title, what it shows, subject, topic, where it
 * comes from), described in place; upload, select, move (drag or Move to…), rename, delete and download as every place
 * that holds files. Moving or renaming a picture a page shows updates that page's link in the same change; the filter
 * reads the descriptions too. A picture's description travels with it.
 */
export type Item = {
  path: string; url: string | null; private: boolean; file: string;
  about: About | null; unreadable: boolean; usedBy: Array<{ path: string; name: string }>; alt: string | null;
  /** A description on its way into the course (saved, not landed yet): shown as it will be, marked Saving… */
  saving?: boolean;
};

const described = (a: About | null) => Boolean(a?.title || a?.shows);
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

export function MediaDrive({ packageId, place, files, others, items: initial, canEdit, mayAdd, mayChange, action, testId, emptyText }: {
  packageId: string; place: DrivePlaceView; files: DriveEntry[]; others: DrivePlaceView[]; items: Item[]; canEdit: boolean; mayAdd: boolean; mayChange: boolean;
  action: (op: DriveOp) => Promise<DriveResult>; testId: string; emptyText: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  // The page read again (while a description is saving, after a move): what the course has now wins.
  useEffect(() => setItems(initial), [initial]);
  const anySaving = items.some((i) => i.saving);
  const [open, setOpen] = useState<string | null>(null);
  const byPath = useMemo(() => new Map(items.map((i) => [i.path, i])), [items]);
  // The filter reads what a picture is described as (and the words a page gives it), as well as its name.
  const entries = useMemo(() => files.map((f) => {
    const i = byPath.get(f.path);
    if (!i) return f;
    const words = [i.about?.title, i.about?.shows, i.about?.subject, i.about?.topic, i.alt].filter(Boolean).join(" ");
    return { ...f, thumb: i.url, words, usedBy: i.usedBy.map((u) => u.name), note: [i.about?.title ?? null, i.saving ? "Saving…" : null, i.usedBy.length ? `On ${i.usedBy.length} page${i.usedBy.length === 1 ? "" : "s"}` : "Not on any page"].filter(Boolean).join(" · ") };
  }), [files, byPath]);
  const count = files.length, done = files.filter((f) => described(byPath.get(f.path)?.about ?? null)).length;
  const current = open ? byPath.get(open) ?? null : null;
  return (
    <div data-testid={`${testId}-wrap`}>
      {/* A description still on its way in (also after a reload): read again until it has landed (G9 blind run). */}
      <RefreshWhile active={anySaving} everyMs={4000} />
      <p className="mt-2 text-sm text-muted" data-testid="assets-count">{done} of {count} described</p>
      <FileDrive packageId={packageId} place={place} files={entries} others={others} mayAdd={mayAdd} mayChange={mayChange} action={action} testId={testId} emptyText={emptyText}
        upload={mayAdd ? { kind: "media", limitBytes: MAX_UPLOAD_BYTES, hint: "Pictures (PNG, JPEG, GIF, WebP, SVG)" } : null}
        fileExtras={(f) => {
          const i = byPath.get(f.path);
          if (!i) return null;
          return (
            <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setOpen(f.path)} data-testid="asset-describe">
              {described(i.about) ? "Description" : i.unreadable ? "Description can't be read" : canEdit ? "Describe it" : "Not described yet"}
            </button>
          );
        }} />
      {current ? (
        <AssetDetails key={current.path} packageId={packageId} item={current} canEdit={canEdit} onClose={() => setOpen(null)}
          onSaved={(about, saving) => setItems((all) => all.map((x) => (x.path === current.path ? { ...x, about, unreadable: false, saving } : x)))}
          onRemoved={() => { setItems((all) => all.filter((x) => x.path !== current.path)); setOpen(null); router.refresh(); }} />
      ) : null}
    </div>
  );
}

const FIELDS: Array<{ k: keyof About; label: string; hint: string; long?: boolean; ask?: boolean }> = [
  { k: "title", label: "Title", hint: "A short name", ask: true },
  { k: "shows", label: "What it shows or does", hint: "A few plain sentences; also read aloud to people who can't see it", long: true, ask: true },
  { k: "subject", label: "Subject", hint: "e.g. Chemistry", ask: true },
  { k: "topic", label: "Topic", hint: "e.g. gas laws, Boyle's law", ask: true },
  { k: "source", label: "Source", hint: "Where it comes from" },
  { k: "credit", label: "Credit", hint: "Who made it, as they should be credited" },
  { k: "licence", label: "Licence", hint: "Leave empty for the course's licence" },
];

export function AssetDetails({ packageId, item, canEdit, onClose, onSaved, onRemoved }: { packageId: string; item: Item; canEdit: boolean; onClose: () => void; onSaved: (a: About, saving: boolean) => void; onRemoved: () => void }) {
  const [form, setForm] = useState<About>(item.about ?? {});
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Typing not yet saved is never thrown away: closing asks first.
  const [saved, setSaved] = useState<About>(item.about ?? {});
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  // While it saves, closing is fine: the save goes on, and the asset says Saving… until it has landed (G9 blind run).
  const close = () => { if (pending || !dirty || window.confirm("Close without saving what you typed?")) onClose(); };
  // Esc closes it wherever the focus is (also after Save, when the focus has left the fields).
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  const save = () => start(async () => {
    setNote(null);
    const before = item.about;
    // Shown at once on the asset, marked Saving…, so closing now loses nothing.
    onSaved(form, true);
    try {
      const r = await saveAboutAction(packageId, item.path, form);
      if (r.ok) { onSaved(form, r.pending === true); setSaved(form); setNote(r.pending ? "Saved; it reaches the course in a moment." : "Saved to the course."); }
      else { onSaved(before ?? {}, false); setNote(r.message ?? "Not saved."); }
    } catch {
      onSaved(before ?? {}, false);
      setNote("Couldn't reach Alembic; what you typed is still here. Try again.");
    }
  });
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-canvas/60 p-2 pt-[6vh] sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label={item.about?.title ?? item.file} className="panel grid w-full max-w-4xl gap-4 p-4 shadow-2xl md:grid-cols-[1fr_1.2fr]" data-testid="asset-details">
        <div className="flex flex-col gap-2">
          <div className="flex aspect-[4/3] items-center justify-center rounded-md bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {item.url ? <img src={item.url} alt={form.shows ?? ""} className="max-h-full max-w-full object-contain" /> : <ImageOff aria-hidden className="size-8 text-faint" />}
          </div>
          <p className="truncate text-xs text-muted" title={item.file}>{item.file}{item.private ? " · private" : ""}</p>
          <div className="text-sm">
            <p className="font-medium text-ink">Where it is used</p>
            {item.usedBy.length ? (
              <ul className="mt-1 space-y-0.5">{item.usedBy.map((u) => <li key={u.path}><a className="underline" href={docHref(packageId, u.path)}>{u.name}</a></li>)}</ul>
            ) : (
              <div className="mt-1 text-muted">
                <p>No page shows it.</p>
                {canEdit ? (
                  <button type="button" className="btn btn-ghost btn-sm mt-2 text-danger" disabled={pending} data-testid="asset-remove"
                    onClick={() => { if (!window.confirm("Remove this asset from the course? Its description goes too. It stays in the course's history.")) return;
                      start(async () => { setNote(null); try { const r = await removeAssetAction(packageId, item.path); if (r.ok) onRemoved(); else setNote(r.message ?? "Not removed."); } catch { setNote("Couldn't reach Alembic; try again."); } }); }}>
                    {pending ? "Removing…" : "Remove it from the course"}
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-2">
            <h2 className="min-w-0 flex-1 font-medium text-ink">{canEdit ? "Describe it" : "About it"}</h2>
            <button type="button" onClick={close} className="rounded p-1 text-muted hover:bg-elevated hover:text-ink" title="Close (Esc)"><X aria-hidden className="size-4" /><span className="sr-only">Close</span></button>
          </div>
          {canEdit && !item.unreadable && item.alt && !form.shows ? (
            <p className="text-sm text-muted">A page already says: “{item.alt}” <button type="button" className="btn btn-ghost btn-sm ml-1" onClick={() => setForm({ ...form, shows: item.alt!, title: form.title || item.alt!.slice(0, 80) })}>Use it</button></p>
          ) : null}
          {item.unreadable ? <p className="notice text-sm">This asset’s description file can’t be read, so it is left as it is.</p> : null}
          {FIELDS.map((f) => (
            <label key={f.k} className="block text-sm">
              <span className="text-ink">{f.label}</span>{f.ask ? null : <span className="text-muted"> (if you like)</span>}
              {f.long
                ? <textarea rows={3} value={form[f.k] ?? ""} onChange={(e) => setForm({ ...form, [f.k]: e.target.value })} placeholder={f.hint} disabled={!canEdit || item.unreadable} className="input mt-1 w-full" />
                : <input value={form[f.k] ?? ""} onChange={(e) => setForm({ ...form, [f.k]: e.target.value })} placeholder={f.hint} disabled={!canEdit || item.unreadable} className="input mt-1 w-full" />}
            </label>
          ))}
          {canEdit && !item.unreadable ? (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="btn btn-primary" onClick={save} disabled={pending}>{pending ? "Saving to the course…" : "Save"}</button>
              {pending ? <span className="text-sm text-muted">You can close this: saving goes on.</span> : null}
              {note ? <span className="text-sm text-muted" role="status">{note}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
