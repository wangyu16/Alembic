"use client";
/**
 * Add files to a term item (course-map-v3 §5: past exams, assignments …): public, in the term's own folder, published
 * while the item is on. The area says Public every time (V7, `UploadAreaLabel`). Each file is sent as it is (its name
 * in a header); the server names it, checks it and keeps it; each line says how it went (UI-3), and the page refreshes
 * once one is added so the list follows.
 */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UploadAreaLabel } from "@/components/upload-area-label";

type Line = { id: number; name: string; state: "sending" | "added" | "failed"; message?: string };

export function TermFileUpload({ packageId, term, items, maxLabel, folderLabel }: {
  packageId: string; term: string; items: Array<{ id: string; title: string }>; maxLabel: string; folderLabel: string;
}) {
  const router = useRouter();
  const [item, setItem] = useState(items[0]?.id ?? "");
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const next = useRef(1);

  const send = (file: File, id: number) => new Promise<boolean>((done) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/term-files/${encodeURIComponent(packageId)}/upload`);
    x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
    x.setRequestHeader("x-alembic-term", encodeURIComponent(term));
    x.setRequestHeader("x-alembic-item", encodeURIComponent(item));
    x.setRequestHeader("content-type", "application/octet-stream");
    x.onload = () => {
      let body: { ok?: boolean; message?: string; path?: string } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* said below */ }
      const ok = x.status === 200 && !!body.ok;
      const kept = body.path?.split("/").pop();
      setLines((all) => all.map((l) => (l.id === id ? { ...l, state: ok ? "added" : "failed", message: ok ? (kept && kept !== file.name ? `Added as “${kept}”; it shows in the list in a few seconds.` : "Added; it shows in the list in a few seconds.") : body.message ?? "It couldn't be added. Try again." } : l)));
      done(ok);
    };
    x.onerror = () => { setLines((all) => all.map((l) => (l.id === id ? { ...l, state: "failed", message: "The connection dropped; it wasn't added. Try again." } : l))); done(false); };
    x.send(file);
  });

  const add = async (files: File[]) => {
    if (!files.length || !item || busy) return;
    setBusy(true);
    const queued = files.map((f) => ({ f, id: next.current++ }));
    setLines((all) => [...all.filter((l) => l.state === "sending"), ...queued.map(({ f, id }) => ({ id, name: f.name, state: "sending" as const }))]);
    let any = false;
    for (const { f, id } of queued) any = (await send(f, id)) || any;
    setBusy(false);
    if (input.current) input.current.value = "";
    if (any) router.refresh();
  };

  if (!items.length) return null;
  return (
    <div className="mt-2 rounded-md border border-dashed border-edge p-3" data-testid="term-file-upload">
      <UploadAreaLabel variant="public" testId="term-files-public">Files go in this term’s own folder ({folderLabel}) and are on the website while their item is on.</UploadAreaLabel>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <label className="flex min-w-0 max-w-full items-center gap-1.5">Add to
          <select className="input min-w-0 max-w-full truncate py-1" value={item} onChange={(e) => setItem(e.target.value)} disabled={busy} aria-label="The item the files are for">
            {items.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
          </select>
        </label>
        <label className={`btn btn-ghost btn-sm ${busy ? "pointer-events-none opacity-60" : "cursor-pointer"}`}>
          {busy ? "Adding…" : "Choose files…"}
          <input ref={input} type="file" multiple className="sr-only" disabled={busy} onChange={(e) => { void add([...(e.target.files ?? [])]); }} data-testid="term-file-input" />
        </label>
        <span className="text-xs text-muted">PDF, Word, Excel, PowerPoint, text, pictures …, up to {maxLabel} each.</span>
      </div>
      {lines.length ? (
        <ul className="mt-2 space-y-0.5 text-sm" role="status" data-testid="term-file-lines">
          {lines.map((l) => <li key={l.id} className={l.state === "failed" ? "text-danger" : "text-muted"}>{l.name}: {l.state === "sending" ? "adding…" : l.message}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
