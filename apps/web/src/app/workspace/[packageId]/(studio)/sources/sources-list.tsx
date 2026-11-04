"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Download, ExternalLink, FileUp, Link2, Lock, Sparkles, Trash2, Users } from "lucide-react";
import { addNoteSourceAction, removeSourceAction, setSourceFlagsAction, type SourceActionState } from "./actions";

/**
 * The Sources view (module B4): what each person works from — files, links and books — and who may use each.
 * Plain words only: added by, shared with the course, the assistant may read it.
 */
type Item = {
  id: string; title: string; kind: "file" | "link" | "book-description"; rightsNote: string; aiAllowed: boolean; sharedWithCourse: boolean;
  sizeBytes: number | null; createdAt: string; address: string | null; addedBy: string; mine: boolean;
};

const KIND_ICON = { file: FileUp, link: Link2, "book-description": BookOpen } as const;
const KIND_WORD = { file: "File", link: "Link", "book-description": "Book" } as const;

export function sizeLabel(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function SourcesList(p: { packageId: string; items: Item[]; canAdd: boolean; isOwner: boolean; filesAvailable: boolean; maxBytes: number; maxLabel: string }) {
  const [adding, setAdding] = useState<null | "file" | "link" | "book">(null);
  return (
    <div className="mt-5">
      {p.canAdd ? (
        <div className="flex flex-wrap gap-2" data-testid="sources-add">
          <button type="button" className={`btn btn-sm ${adding === "file" ? "btn-primary" : "btn-ghost"}`} onClick={() => setAdding(adding === "file" ? null : "file")} disabled={!p.filesAvailable} title={p.filesAvailable ? undefined : "Files can't be added here yet."}>
            <FileUp aria-hidden className="size-4" /> Add a file
          </button>
          <button type="button" className={`btn btn-sm ${adding === "link" ? "btn-primary" : "btn-ghost"}`} onClick={() => setAdding(adding === "link" ? null : "link")}>
            <Link2 aria-hidden className="size-4" /> Add a link
          </button>
          <button type="button" className={`btn btn-sm ${adding === "book" ? "btn-primary" : "btn-ghost"}`} onClick={() => setAdding(adding === "book" ? null : "book")}>
            <BookOpen aria-hidden className="size-4" /> Describe a book
          </button>
        </div>
      ) : null}
      {adding === "file" ? <AddFile packageId={p.packageId} maxBytes={p.maxBytes} maxLabel={p.maxLabel} onDone={() => setAdding(null)} /> : null}
      {adding === "link" || adding === "book" ? <AddNote key={adding} packageId={p.packageId} kind={adding === "link" ? "link" : "book-description"} onDone={() => setAdding(null)} /> : null}

      {p.items.length === 0 ? (
        <p className="mt-6 text-sm text-muted">No sources yet. Add the files, links and books you work from; only you see a file until you share it.</p>
      ) : (
        <ul className="mt-5 flex flex-col gap-3" data-testid="sources-list">
          {p.items.map((i) => <SourceCard key={i.id} item={i} packageId={p.packageId} mayRemove={i.mine || p.isOwner} />)}
        </ul>
      )}
    </div>
  );
}

function SourceCard({ item: i, packageId, mayRemove }: { item: Item; packageId: string; mayRemove: boolean }) {
  const Icon = KIND_ICON[i.kind];
  const canOpenFile = i.kind === "file" && (i.mine || i.sharedWithCourse);
  const shownTitle = i.kind === "link" && i.address ? i.title.slice(0, i.title.length - i.address.length).replace(/\s—\s$/, "") || i.address : i.title;
  return (
    <li className="panel p-3" data-testid="source-card">
      <div className="flex flex-wrap items-start gap-3">
        <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium text-ink">{shownTitle}</p>
          <p className="mt-0.5 text-xs text-muted">
            {KIND_WORD[i.kind]}{i.sizeBytes !== null ? ` · ${sizeLabel(i.sizeBytes)}` : ""} · added by {i.addedBy} · {new Date(i.createdAt).toLocaleDateString()}
          </p>
          <p className="mt-1 flex flex-wrap gap-2 text-xs">
            <span className={`badge ${i.sharedWithCourse ? "badge-ok" : ""}`}>{i.sharedWithCourse ? <Users aria-hidden className="size-3" /> : <Lock aria-hidden className="size-3" />} {i.sharedWithCourse ? "Shared with the course" : "Only the person who added it"}</span>
            <span className={`badge ${i.aiAllowed ? "badge-accent" : ""}`}><Sparkles aria-hidden className="size-3" /> {i.aiAllowed ? "The assistant may read it" : "Not read by the assistant"}</span>
          </p>
          {i.rightsNote ? <p className="mt-1.5 whitespace-pre-wrap text-sm text-muted">{i.rightsNote}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {canOpenFile ? (
            <a className="btn btn-ghost btn-sm" href={`/api/sources/${encodeURIComponent(packageId)}/${i.id}`} data-testid="source-open"><Download aria-hidden className="size-4" /> Open</a>
          ) : null}
          {i.kind === "link" && i.address ? (
            <a className="btn btn-ghost btn-sm" href={i.address} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden className="size-4" /> Open</a>
          ) : null}
          {mayRemove ? <RemoveButton packageId={packageId} id={i.id} title={shownTitle} /> : null}
        </div>
      </div>
      {i.mine ? <Flags packageId={packageId} item={i} /> : null}
    </li>
  );
}

function Flags({ packageId, item: i }: { packageId: string; item: Item }) {
  const [state, action, pending] = useActionState<SourceActionState, FormData>(setSourceFlagsAction, {});
  const [shared, setShared] = useState(i.sharedWithCourse);
  const [ai, setAi] = useState(i.aiAllowed);
  const [attest, setAttest] = useState(false);
  useEffect(() => { setShared(i.sharedWithCourse); setAi(i.aiAllowed); setAttest(false); }, [i.sharedWithCourse, i.aiAllowed]);
  const changed = shared !== i.sharedWithCourse || ai !== i.aiAllowed;
  const needsAttest = shared && !i.sharedWithCourse;
  return (
    <form action={action} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-edge-soft pt-2 text-sm" data-testid="source-flags">
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="id" value={i.id} />
      <label className="flex items-center gap-2"><input type="checkbox" name="shared" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with the course</label>
      <label className="flex items-center gap-2"><input type="checkbox" name="aiAllowed" checked={ai} onChange={(e) => setAi(e.target.checked)} /> The assistant may read it</label>
      {needsAttest ? (
        <label className="flex basis-full items-start gap-2 text-muted">
          <input type="checkbox" name="attest" checked={attest} onChange={(e) => setAttest(e.target.checked)} className="mt-1" />
          <span>Its licence (or the publisher&apos;s permission) allows me to share it with the other authors of this course.</span>
        </label>
      ) : null}
      {changed ? <button type="submit" className="btn btn-primary btn-sm" disabled={pending || (needsAttest && !attest)}>{pending ? "Saving…" : "Save"}</button> : null}
      {state.error ? <span role="alert" className="basis-full text-danger">{state.error}</span> : null}
    </form>
  );
}

function RemoveButton({ packageId, id, title }: { packageId: string; id: string; title: string }) {
  const [state, action, pending] = useActionState<SourceActionState, FormData>(removeSourceAction, {});
  return (
    <form action={action} onSubmit={(e) => { if (!confirm(`Remove “${title}”? A file is deleted for good.`)) e.preventDefault(); }}>
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="btn btn-ghost btn-sm text-danger" disabled={pending} data-testid="source-remove"><Trash2 aria-hidden className="size-4" /> {pending ? "Removing…" : "Remove"}</button>
      {state.error ? <span role="alert" className="ml-2 text-sm text-danger">{state.error}</span> : null}
    </form>
  );
}

function AddNote({ packageId, kind, onDone }: { packageId: string; kind: "link" | "book-description"; onDone: () => void }) {
  const [state, action, pending] = useActionState<SourceActionState, FormData>(addNoteSourceAction, {});
  useEffect(() => { if (state.ok) onDone(); }, [state, onDone]);
  return (
    <form action={action} className="panel mt-3 flex flex-col gap-3 p-3 text-sm" data-testid={kind === "link" ? "source-add-link" : "source-add-book"}>
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="kind" value={kind} />
      {kind === "link" ? (
        <>
          <label className="flex flex-col gap-1">Web address<input name="address" type="url" required placeholder="https://…" className="input" /></label>
          <label className="flex flex-col gap-1">What it is <span className="text-muted">(optional)</span><input name="title" maxLength={300} className="input" /></label>
        </>
      ) : (
        <label className="flex flex-col gap-1">The book: title, authors, edition, year<input name="title" required maxLength={500} placeholder="e.g. Chemistry: The Central Science, Brown et al., 15th ed., 2022" className="input" /></label>
      )}
      <label className="flex flex-col gap-1">Notes on using it <span className="text-muted">(optional: its licence, what you may do with it)</span><textarea name="rightsNote" maxLength={4000} rows={2} className="input" /></label>
      <div className="flex items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={pending}>{pending ? "Adding…" : "Add"}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>Cancel</button>
        {state.error ? <span role="alert" className="text-danger">{state.error}</span> : null}
      </div>
    </form>
  );
}

function AddFile({ packageId, maxBytes, maxLabel, onDone }: { packageId: string; maxBytes: number; maxLabel: string; onDone: () => void }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [added, setAdded] = useState(false);
  useEffect(() => { if (added && !refreshing) onDone(); }, [added, refreshing, onDone]);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [rightsNote, setRightsNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (f: File | null) => {
    setError(null);
    setFile(f);
    if (f && !title) setTitle(f.name);
    if (f && f.size > maxBytes) setError(`That file is larger than ${maxLabel}, the most a source can be.`);
  };
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || file.size > maxBytes || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sources/${encodeURIComponent(packageId)}/upload`, {
        method: "POST",
        body: file,
        headers: {
          "content-type": file.type || "application/octet-stream",
          "x-alembic-title": encodeURIComponent(title.trim() || file.name),
          "x-alembic-rights-note": encodeURIComponent(rightsNote),
        },
      });
      const out = (await res.json().catch(() => ({ ok: false, message: res.status === 413 ? `That file is larger than ${maxLabel}, the most a source can be.` : "Couldn't add the file. Try again." }))) as { ok: boolean; message?: string };
      if (!out.ok) { setError(out.message ?? "Couldn't add the file. Try again."); return; }
      // Stay "Adding…" until the list shows the new file (closing first left "No sources yet" on screen for seconds).
      setAdded(true);
      startRefresh(() => router.refresh());
    } catch {
      setError("Couldn't reach Alembic. You still have the file; try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} className="panel mt-3 flex flex-col gap-3 p-3 text-sm" data-testid="source-add-file">
      <label className="flex flex-col gap-1">File <span className="text-muted">(at most {maxLabel}; only you can open it until you share it)</span>
        <input ref={input} type="file" required onChange={(e) => pick(e.target.files?.[0] ?? null)} className="input" data-testid="source-file-input" />
      </label>
      <label className="flex flex-col gap-1">Title<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} required className="input" /></label>
      <label className="flex flex-col gap-1">Notes on using it <span className="text-muted">(optional: its licence, what you may do with it)</span><textarea value={rightsNote} onChange={(e) => setRightsNote(e.target.value)} maxLength={4000} rows={2} className="input" /></label>
      <div className="flex items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || added || !file || file.size > maxBytes} data-testid="source-upload">{busy || added ? "Adding…" : "Add"}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone} disabled={busy}>Cancel</button>
        {error ? <span role="alert" className="text-danger">{error}</span> : null}
      </div>
    </form>
  );
}
