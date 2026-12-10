"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EmbeddedEditor, type EmbeddedEditorHandle } from "@/lib/orz-editor/embedded-editor";
import type { OrzKind, SaveStatus } from "@/lib/orz-editor/kit";
import { readTermForm, type TermFormKind } from "@alembic/package-contract";
import { CHANGED_SHAPE, formStart, TermItemForm } from "./term-item-form";
import { browserSupabase } from "@/lib/supabase/browser";
import { mintUidAction, ownLandedVersionAction, syncStatusAction, readCourseTextAction, readLiveVersionAction } from "./actions";
import { LiveOrder, readLive, type LiveTicket } from "@/lib/orz-editor/live-read";
import { sendSync, waitSync } from "@/lib/device-save/send-sync";
import { noteKeptLanded, noteKeptVersion } from "@/lib/offline/browser";
import { keepingSessionUser } from "@/lib/offline/stored-session";
import { ASSISTANT_KEPT_EVENT, KEPT_HOLD_MS, keptConcerns, keptNotice, type KeptState } from "@/lib/assistant-live";

export function DocEditor(p: { kind: OrzKind; packageId: string; path: string; text: string; version: string; renderedAt: string; isPrivate: boolean; plain?: boolean; front?: { theme: string | null }; nonce?: string; assets?: Array<[string, string]>; bar?: React.ReactNode; historyHref?: string; savedAt?: number | null; userId?: string; commit?: string;
  /** A This semester item with a form (term-forms.ts): shown as its form over the same editor, while its text is in the shape. */
  form?: TermFormKind }) {
  const ed = useRef<EmbeddedEditorHandle>(null);
  const form = useTermForm(p.form, p.text);
  const others = usePresence(p.packageId, p.path);
  const assetMap = useMemo(() => new Map(p.assets ?? []), [p.assets]);

  // A course kept on this device (Door F stage 2) keeps this page as it opened, so offline it starts from here.
  useEffect(() => { noteKeptVersion(p.packageId, p.path, p.text, p.version); }, [p.packageId, p.path, p.text, p.version]);

  // The commit the text on screen comes from: a version row of an older commit never replaces it (audit round 1 L1).
  const have = useRef<string | undefined>(p.commit);
  // `have` came from a co-author's version (not this editor's own save): only then can an own save be older than it,
  // and only then is it asked about (one GitHub question, not one per save).
  const haveFromOthers = useRef(false);
  // The assistant's change kept from the panel beside this page (assistant-sessions-v3 §22.5): typing waits until it is
  // in (it comes by the live update below, like a co-author's), so nobody types into text about to be replaced.
  const [kept, setKept] = useState<KeptState | null>(null);
  const keptRef = useRef<KeptState | null>(null);
  const keptTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showKept = (s: KeptState | null) => {
    keptRef.current = s;
    setKept(s);
    if (keptTimer.current) { clearTimeout(keptTimer.current); keptTimer.current = null; }
    if (s === "holding") keptTimer.current = setTimeout(() => showKept("late"), KEPT_HOLD_MS);
    if (s === "arrived") keptTimer.current = setTimeout(() => showKept(null), 5000);
  };
  const releaseKept = (s: KeptState | null) => { ed.current?.hold(false); showKept(s); };
  useEffect(() => {
    const on = (ev: Event) => {
      const d = keptConcerns((ev as CustomEvent).detail, p.packageId, p.path);
      if (!d) return;
      if (d.waiting) { showKept("waiting"); return; }
      ed.current?.hold(true);
      showKept("holding");
    };
    window.addEventListener(ASSISTANT_KEPT_EVENT, on);
    return () => { window.removeEventListener(ASSISTANT_KEPT_EVENT, on); if (keptTimer.current) clearTimeout(keptTimer.current); };
  }, [p.packageId, p.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Versions of others on their way into the editor (being read): a form makes no change from the older text meanwhile;
  // its waiting changes are made once none is (`incomingNow`, state, so the form looks again then).
  const reading = useRef(0);
  const [incomingNow, setIncomingNow] = useState(false);
  const readingBy = (n: number) => { reading.current += n; setIncomingNow(reading.current > 0); };
  // The newest version of others asked for: an older one still being read again gives way to it.
  const asked = useRef(0);
  // The order versions are taken in: one announced before a version already in, or read while this person's own save
  // was learnt to be in the course, is never put over it (BV12 D2, live-read.ts `LiveOrder`).
  const order = useRef(new LiveOrder());
  const take = (row: { version: string; commit_sha: string }, ticket?: LiveTicket): Promise<void> => {
    const t = ticket ?? order.current.announce();
    // This editor's own latest save coming back (nothing of anyone else's came in since it was sent): its text is the
    // one sent, so it isn't read from the course again (save speed, 2026-12-08); `applyRemote`'s echo rule decides as
    // before (§22.7). Any other version is read, with its older-commit check, and read again for a while when it can't
    // be had at once (live-read.ts: it was dropped, and the screen stayed on the older text, 2026-12-08).
    const own = ed.current?.ownEcho(row.version) ?? null;
    let read: Promise<string | null>;
    const counted = own === null;
    if (own !== null) read = Promise.resolve(own);
    else {
      const mine = ++asked.current;
      readingBy(1);
      read = readLive(() => readLiveVersionAction(p.packageId, p.path, row.commit_sha, row.version, have.current), {
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        superseded: () => asked.current !== mine || order.current.verdict(t) === "drop",
      });
    }
    // Counted as on its way until it is IN the editor (not just read): a form's waiting change goes from it.
    return read.then((text) => {
      if (text === null) return;
      const now = order.current.verdict(t);
      if (now === "drop") return; // a version announced after it is in already
      // This person's own save was learnt to be in the course while it was read: asked again (the server skips a commit
      // older than that save's).
      if (now === "ask-again" && own === null) return take(row, order.current.again(t));
      order.current.took(t);
      have.current = row.commit_sha;
      // Only a co-author's commit can be newer than a later save of ours (then that save asks whether it is behind).
      haveFromOthers.current = own === null;
      ed.current?.applyRemote(text, row.version);
      noteKeptVersion(p.packageId, p.path, text, row.version);
      // A kept change on its way: this is it (or a newer version over it); typing again.
      if (keptRef.current && keptRef.current !== "arrived") releaseKept("arrived");
    }).finally(() => { if (counted) readingBy(-1); });
  };

  // The course's newest version of this page, brought in now (the editor asks after a save the course combined with a
  // co-author's change, so nothing more is sent from the version before: 2026-12-10 re-check F2).
  const catchUpNow = useRef<() => Promise<void>>(async () => {});

  // Live updates (A8): a new version of this document (a co-author's sync, an edit on GitHub) comes in while it is open.
  useEffect(() => {
    const sb = browserSupabase();
    let channel: ReturnType<typeof sb.channel> | null = null;
    let gone = false;
    void (async () => {
      // Subscribe as the signed-in person (RLS: members only), not before the session is loaded.
      const { data } = await sb.auth.getSession();
      if (gone || !data.session) return;
      await sb.realtime.setAuth(data.session.access_token);
      const onVersion = (msg: { new: unknown }) => {
        const row = msg.new as { path?: string; version?: string; commit_sha?: string };
        if (row.path !== p.path || !row.version || !row.commit_sha) return;
        if (row.commit_sha === have.current) return;
        void take({ version: row.version, commit_sha: row.commit_sha });
      };
      // A new version is an INSERT; a version the page had before (a restore, an Undo in History, a revert on GitHub)
      // is an UPDATE of its row to the new commit (`recordLandedVersion`, §22.6 #1): both are this page changing.
      const filter = `package_id=eq.${p.packageId}`;
      channel = sb
        .channel(`doc:${p.packageId}:${p.path}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "doc_versions", filter }, onVersion)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "doc_versions", filter }, onVersion)
        .subscribe((state: string) => {
          if (state !== "SUBSCRIBED" || gone) return;
          catchUp(true);
        });
    })();
    // Catch up (audit r5 MEDIUM-2): a version recorded after this page was made, before we listened; and again when the
    // tab comes back into view or online (a tab in the background can miss live updates: 2026-12-08, a second tab's form
    // showed the older text for 40–110 s).
    const catchUp = (first: boolean) => {
      void sb.from("doc_versions").select("version, commit_sha").eq("package_id", p.packageId).eq("path", p.path)
        .gt("recorded_at", p.renderedAt).order("recorded_at", { ascending: false }).limit(1)
        .then(({ data: rows }: { data: unknown[] | null }) => {
          const row = rows?.[0] as { version: string; commit_sha: string } | undefined;
          if (gone || !row || (first && row.version === p.version)) return;
          if (row.commit_sha === have.current) return;
          void take(row);
        });
    };
    catchUpNow.current = async () => {
      const { data: rows } = await sb.from("doc_versions").select("version, commit_sha").eq("package_id", p.packageId).eq("path", p.path)
        .order("recorded_at", { ascending: false }).limit(1) as { data: Array<{ version: string; commit_sha: string }> | null };
      const row = rows?.[0];
      if (gone || !row || row.commit_sha === have.current) return;
      await take(row);
    };
    const onShown = () => { if (document.visibilityState === "visible" && channel) catchUp(false); };
    document.addEventListener("visibilitychange", onShown);
    window.addEventListener("online", onShown);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onShown);
      window.removeEventListener("online", onShown);
      if (channel) void sb.removeChannel(channel);
    };
  }, [p.packageId, p.path]);

  return (
    <div className="flex h-full flex-col">
      {kept ? (
        <div data-testid="kept-incoming" className={`notice flex flex-wrap items-center gap-x-3 gap-y-1 rounded-none border-x-0 border-t-0 px-3 py-1.5 ${kept === "late" ? "notice-warn" : ""}`} role="status">
          <span className="min-w-0 flex-1">{keptNotice(kept)}</span>
          {kept === "late" ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => window.location.reload()}>Reload</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => releaseKept(null)}>Type here anyway</button>
            </>
          ) : null}
        </div>
      ) : null}
      {others.length ? (
        <div data-testid="presence" className="notice rounded-none border-x-0 border-t-0 px-3 py-1.5 font-medium" role="status">
          Also here: {others.join(", ")}
        </div>
      ) : null}
      {form.bar}
      <div className="min-h-0 flex-1">
    <EmbeddedEditor
      ref={ed}
      kind={p.kind}
      packageId={p.packageId}
      docPath={p.path}
      text={p.text}
      baseVersion={p.version}
      isPrivate={p.isPrivate}
      plain={p.plain === true}
      {...(p.front ? { front: p.front } : {})}
      {...(p.nonce ? { nonce: p.nonce } : {})}
      assetUrls={assetMap}
      bar={p.bar}
      savedAt={p.savedAt ?? null}
      {...(p.historyHref ? { historyHref: p.historyHref } : {})}
      readCourseText={(path) => readCourseTextAction(p.packageId, path)}
      syncStatus={(id) => syncStatusAction(p.packageId, id)}
      ownLanded={(id) => ownLandedVersionAction(p.packageId, id, p.path, haveFromOthers.current ? have.current : undefined)}
      waitLanded={(id) => waitSync(p.packageId, id, p.path, haveFromOthers.current ? have.current : undefined)}
      catchUp={() => catchUpNow.current()}
      onOwnVersion={(own) => {
        order.current.adopted();
        // Before `onLanded`: a version of others still being read is checked against this commit.
        if (own.commit && !own.behind) { have.current = own.commit; haveFromOthers.current = false; }
      }}
      mintUid={() => mintUidAction()}
      sync={(a) => sendSync(a)}
      {...(p.userId ? { userId: p.userId } : {})}
      onLanded={(t, own) => {
        // The copy kept for offline use follows: with the version the course holds of it when that is known, so an edit
        // made offline later goes from it (else the version it was edited from stays, as before).
        if (own) noteKeptVersion(p.packageId, p.path, t, own.version); else noteKeptLanded(p.packageId, p.path, t);
        // The text on screen is now this commit's: its own live update, and any older one, is not brought in again.
        // Never backwards: a newer commit the editor already knows (a co-author's) stays (audit 1 LOW-4a).
        if (own?.commit && !own.behind) { have.current = own.commit; haveFromOthers.current = false; }
      }}
      sessionUser={async () => keepingSessionUser()}
      {...(p.form ? { onText: form.onText, onSaveWords: form.onWords } : {})}
      {...(form.on ? { view: (
        <TermItemForm kind={p.form!} text={form.text} ready={form.ready} current={() => ed.current?.getText() ?? null} type={(t) => ed.current?.typeText(t) ?? false} incoming={() => reading.current > 0} incomingNow={incomingNow}
          saveWords={form.words} saveNow={() => ed.current?.saveNow() ?? Promise.resolve()} onEditAsText={form.asText} />
      ) } : {})}
    />
      </div>
    </div>
  );
}

/**
 * A This semester item's form over its editor (owner 2026-12-09): the form shows while the page's text is in its shape;
 * "Edit as text" shows the editor, and "Use the form" goes back while the text is (still) in the shape. Text that isn't
 * (edited by hand or by the assistant) opens as text with one line saying why; it is never rewritten to fit.
 */
function useTermForm(kind: TermFormKind | undefined, start: string) {
  const [text, setText] = useState(start);
  const [ready, setReady] = useState(false);
  const [words, setWords] = useState<SaveStatus | null>(null);
  const inShape = useMemo(() => (kind ? readTermForm(kind, text) !== null : false), [kind, text]);
  const [mode, setMode] = useState<"form" | "text">(() => formStart(kind, start).mode);
  // Why the page shows as text although it has a form: its text isn't in the form's shape (at opening, or it changed so).
  const [why, setWhy] = useState<string | null>(() => formStart(kind, start).why);
  // The text left the shape while the form showed (a co-author's change): the text, with its line (set while rendering).
  if (mode === "form" && !inShape) { setMode("text"); setWhy(CHANGED_SHAPE); }
  const on = !!kind && mode === "form" && inShape;
  const bar = !kind || on ? null : (
    <div className="notice flex flex-wrap items-center gap-x-3 gap-y-1 rounded-none border-x-0 border-t-0 px-3 py-1.5 text-sm" role="status" data-testid="term-form-text-bar">
      <span className="min-w-0 flex-1">{why ?? "Editing as text."}{!inShape && !why ? " (The form opens again once the text is in its layout.)" : ""}</span>
      {inShape ? <button type="button" className="btn btn-sm max-sm:min-h-11 pointer-coarse:min-h-11" onClick={() => { setWhy(null); setMode("form"); }} data-testid="use-the-form">Use the form</button> : null}
    </div>
  );
  return {
    on, text, ready, words, bar,
    asText: () => { setWhy(null); setMode("text"); },
    onText: (t: string) => { setText(t); setReady(true); },
    onWords: (w: SaveStatus) => setWords(w),
  };
}

/**
 * Who else has this document open (A8 presence): a private Realtime channel
 * only course members may join (migration 0058); each person shares only the
 * name they sign in with. One entry per person, however many tabs.
 */
function usePresence(packageId: string, path: string): string[] {
  const [others, setOthers] = useState<string[]>([]);
  useEffect(() => {
    const sb = browserSupabase();
    let channel: ReturnType<typeof sb.channel> | null = null;
    let gone = false;
    void (async () => {
      const { data } = await sb.auth.getSession();
      if (gone || !data.session) return;
      await sb.realtime.setAuth(data.session.access_token);
      const me = data.session.user.id;
      const meta = data.session.user.user_metadata as { user_name?: unknown; name?: unknown };
      const name = String(meta.user_name ?? meta.name ?? "A co-author").slice(0, 60);
      const ch = sb.channel(`presence:${packageId}:${path}`, { config: { private: true, presence: { key: me } } });
      channel = ch;
      ch.on("presence", { event: "sync" }, () => {
        const state = ch.presenceState() as Record<string, Array<{ name?: unknown }>>;
        const names = Object.entries(state)
          .filter(([key]) => key !== me)
          .map(([, metas]) => String(metas[0]?.name ?? "A co-author").slice(0, 60));
        setOthers([...new Set(names)].sort());
      }).subscribe((status: string) => {
        if (status === "SUBSCRIBED") void ch.track({ name });
      });
    })();
    return () => { gone = true; if (channel) void sb.removeChannel(channel); };
  }, [packageId, path]);
  return others;
}
