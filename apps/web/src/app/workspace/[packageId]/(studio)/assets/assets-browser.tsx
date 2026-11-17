"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { RefreshWhile } from "../publish/refresh-while";
import { ImageOff, Lock, Search, X } from "lucide-react";
import type { About } from "@alembic/package-contract";
import { docHref } from "@/lib/studio";
import { removeAssetAction, saveAboutAction } from "./actions";

/**
 * The Assets view (workspace UI v3 §6): every asset in its chapter, what it shows, where it is used; describe one in
 * place (title, what it shows, subject, topic, and where it comes from). Search reads the descriptions too.
 */
type Item = {
  path: string; url: string | null; private: boolean; group: string; groupOrder: number; file: string;
  about: About | null; unreadable: boolean; usedBy: Array<{ path: string; name: string }>; alt: string | null;
  /** A description on its way into the course (saved, not landed yet): shown as it will be, marked Saving… */
  saving?: boolean;
};

const described = (a: About | null) => Boolean(a?.title || a?.shows);

export function AssetsBrowser({ packageId, items: initial, canEdit }: { packageId: string; items: Item[]; canEdit: boolean }) {
  const [items, setItems] = useState(initial);
  // The page read again (while a description is saving): what the course has now wins.
  useEffect(() => setItems(initial), [initial]);
  const anySaving = items.some((i) => i.saving);
  const [q, setQ] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((i) => (!missingOnly || !described(i.about)) && words.every((w) =>
      [i.file, i.group, i.about?.title, i.about?.shows, i.about?.subject, i.about?.topic, i.alt].join(" ").toLowerCase().includes(w)));
  }, [items, q, missingOnly]);
  const groups = useMemo(() => {
    const m = new Map<string, { order: number; list: Item[] }>();
    for (const i of shown) { const g = m.get(i.group) ?? { order: i.groupOrder, list: [] }; g.list.push(i); m.set(i.group, g); }
    return [...m].sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));
  }, [shown]);
  const count = items.length, done = items.filter((i) => described(i.about)).length;
  const current = items.find((i) => i.path === open) ?? null;

  return (
    <div className="mt-4">
      {/* A description still on its way in (also after a reload): read again until it has landed (G9 blind run). */}
      <RefreshWhile active={anySaving} everyMs={4000} />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex min-w-0 flex-1 basis-64 items-center gap-2 rounded-md border border-edge bg-surface px-3">
          <Search aria-hidden className="size-4 shrink-0 text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by what it shows, its topic or its name…" className="min-w-0 flex-1 bg-transparent py-2 text-sm text-ink outline-none placeholder:text-faint" aria-label="Find an asset" />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> Without a description</label>
        <span className="text-sm text-muted" data-testid="assets-count">{done} of {count} described</span>
      </div>
      {groups.length === 0 ? <p className="mt-6 text-sm text-muted">{count ? "Nothing matches." : "No assets yet. Pictures added to a page appear here."}</p> : null}
      {groups.map(([g, { list }]) => (
        <section key={g} className="mt-6">
          <h2 className="font-medium text-ink">{g} <span className="text-sm font-normal text-muted">({list.length})</span></h2>
          <ul className="mt-2 grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" data-testid="asset-grid">
            {list.map((i) => (
              <li key={i.path}>
                <button type="button" onClick={() => setOpen(i.path)} className="panel flex w-full flex-col overflow-hidden text-left hover:border-accent focus-visible:border-accent" data-testid="asset-card">
                  <span className="flex aspect-[4/3] w-full items-center justify-center bg-white">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {i.url ? <img src={i.url} alt={i.about?.shows ?? i.about?.title ?? ""} loading="lazy" className="max-h-full max-w-full object-contain" /> : <ImageOff aria-hidden className="size-6 text-faint" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 p-2.5 text-sm">
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate font-medium text-ink">{i.about?.title ?? i.file}</span>
                      {i.private ? <Lock aria-label="private" className="size-3 shrink-0 text-muted" /> : null}
                      {i.saving ? <span className="shrink-0 text-[11px] text-muted" role="status">Saving…</span> : null}
                    </span>
                    {described(i.about) ? <span className="line-clamp-2 text-xs text-muted">{i.about?.shows ?? i.about?.topic ?? ""}</span>
                      : i.alt ? <span className="line-clamp-2 text-xs text-muted"><span className="text-accent">{canEdit ? "Describe it" : "Not described yet"}</span> · {i.alt}</span>
                      : <span className="text-xs text-accent">{i.unreadable ? "Description can't be read" : canEdit ? "Describe it" : "Not described yet"}</span>}
                    <span className="mt-auto pt-1 text-[11px] text-faint">{i.usedBy.length ? `On ${i.usedBy.length} page${i.usedBy.length === 1 ? "" : "s"}` : "Not on any page"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {current ? (
        <AssetDetails key={current.path} packageId={packageId} item={current} canEdit={canEdit} onClose={() => setOpen(null)}
          onSaved={(about, saving) => setItems((all) => all.map((x) => (x.path === current.path ? { ...x, about, unreadable: false, saving } : x)))}
          onRemoved={() => { setItems((all) => all.filter((x) => x.path !== current.path)); setOpen(null); }} />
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

function AssetDetails({ packageId, item, canEdit, onClose, onSaved, onRemoved }: { packageId: string; item: Item; canEdit: boolean; onClose: () => void; onSaved: (a: About, saving: boolean) => void; onRemoved: () => void }) {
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
          <p className="truncate text-xs text-muted" title={item.file}>{item.file}{item.private ? " · instructor only" : ""}</p>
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
