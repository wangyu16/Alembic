"use client";
/**
 * Offline courses in the studio (Door F stage 2, offline-v3.md): the course is kept on this device when it opens
 * online; the More menu says what is kept and how much room it takes, with Keep on this device and the private-pages
 * switch; near the allowance it asks once "Keep more courses on this device?"; back online, changes kept on this device
 * go to the course and a result line says how it went.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { StudioOutline } from "@/lib/studio-outline";
import { OFFLINE_CHANGED, announceOffline, confirmPerson, keepOfflinePage, offlineKeeper, offlineReadiness, sendOwnChanges, setPreparing, STORAGE_REFUSED } from "@/lib/offline/browser";
import type { OfflineSummary } from "@/lib/offline/keeper";
import { formatBytes } from "@/lib/offline/policy";
import { resultLine } from "@/lib/offline/flush";
import { ensurePersistentStorage } from "@/lib/persist-storage";
import { browserSupabase } from "@/lib/supabase/browser";
import { syncStatusAction } from "./doc/[...path]/actions";

/** Online or not, as the browser says (the offline page and these lines say "offline" plainly). */
export function useOnline(): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const f = () => setOn(navigator.onLine);
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
  }, []);
  return on;
}

function useSummary(packageId: string): [OfflineSummary | null, () => void] {
  const [s, set] = useState<OfflineSummary | null>(null);
  const load = useCallback(() => { void offlineKeeper()?.summary(packageId).then(set).catch(() => set(null)); }, [packageId]);
  useEffect(() => {
    load();
    window.addEventListener(OFFLINE_CHANGED, load);
    return () => window.removeEventListener(OFFLINE_CHANGED, load);
  }, [load]);
  return [s, load];
}

const DISMISSED = "alembic.offline.roomNoticeHidden";
const REFRESH = "alembic:offline-refresh";

/**
 * Kept on open, sent on reconnect, and the two quiet lines (the result, the room question). Rendered once by the
 * studio shell.
 */
export function OfflineKeeping({ packageId, title, outline, docPath }: { packageId: string; title: string; outline: StudioOutline | null; docPath: string | null }) {
  const [result, setResult] = useState<{ text: string; compare: boolean } | null>(null);
  const [summary] = useSummary(packageId);
  const online = useOnline();

  // The page open now (read when sending, not when this was set up: audit round 1 L3).
  const openPage = useRef(docPath);
  openPage.current = docPath;

  /** Send every change this person kept on this device, in every course (audit round 1 M3), and say how it went. */
  const sendKept = useCallback(async () => {
    // Asked afresh every time (round 2 H1: a tab left open after its person signed out never reuses who it was);
    // the course also refuses a text whose owner isn't the one signed in.
    const me = (await confirmPerson())?.userId ?? null;
    if (!me) return;
    const skip = new Set(openPage.current ? [`${packageId}:${openPage.current}`] : []);
    const r = await sendOwnChanges(me, undefined, skip, (pkg, id) => syncStatusAction(pkg, id)).catch(() => null);
    if (!r || (!r.saved.length && !r.waiting.length)) return;
    // Accepted is not yet in the course: wait (a little) until the course has them, then count the pages changed on both sides.
    for (let waited = 0; waited < 60_000; waited += 1500) {
      const st = await Promise.all(r.syncIds.map((x) => syncStatusAction(x.packageId, x.syncId).catch(() => "pending" as const)));
      if (st.every((x) => x !== "pending")) break;
      await new Promise((d) => setTimeout(d, 1500));
    }
    let both = 0;
    if (r.saved.length) {
      const { data } = await browserSupabase().from("needs_you").select("package_id, target_path")
        .eq("kind", "both-changed").in("state", ["waiting", "shown"]).in("package_id", [...new Set(r.saved.map((x) => x.packageId))]).in("target_path", r.saved.map((x) => x.path));
      const sent = new Set(r.saved.map((x) => `${x.packageId}:${x.path}`));
      both = ((data ?? []) as Array<{ package_id: string; target_path: string }>).filter((x) => sent.has(`${x.package_id}:${x.target_path}`)).length;
    }
    setResult(resultLine(r.saved.length, both, r.waiting.length));
  }, [packageId]);

  // The course opens online: keep it (and the offline page), and send what was changed while offline.
  useEffect(() => {
    if (!navigator.onLine) return;
    const k = offlineKeeper();
    if (!k) return;
    let gone = false;
    const mark = `alembic.offline.refreshed.${packageId}`;
    // The offline page and its editors are kept from the first studio visit on, at the same time as the course itself
    // (blind check F1; re-check: as early as possible). Until both are done the More menu says "Getting this course
    // ready to open offline…".
    setPreparing(packageId, true);
    const page = keepOfflinePage().catch(() => false);
    void (async () => {
      // Brought up to date at most every two minutes in a tab (moving between courses and back costs nothing).
      let recent = false;
      try { recent = Date.now() - Number(sessionStorage.getItem(mark) ?? 0) < 120_000; } catch { /* storage off */ }
      if (!recent) {
        const [, r] = await Promise.all([confirmPerson(), k.refresh({ packageId, title, outline }).catch(() => null)]);
        if (r?.kind === "kept") {
          try { sessionStorage.setItem(mark, String(Date.now())); } catch { /* storage off */ }
          // A course is kept on this device: ask the browser to keep it (once; remembered). A refusal is then said
          // calmly on the courses page or the offline page (hands-on re-check 2026-11-12: it came only after an edit).
          void ensurePersistentStorage();
        }
      }
      await page;
      setPreparing(packageId, false);
      if (gone) return;
      await sendKept();
    })();
    return () => { gone = true; };
  }, [packageId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The private-pages switch turned on: bring the course up to date now, with them.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== packageId) return;
      void offlineKeeper()?.refresh({ packageId, title, outline }).then(announceOffline).catch(() => {});
    };
    window.addEventListener(REFRESH, on);
    return () => window.removeEventListener(REFRESH, on);
  }, [packageId, title, outline]);
  // Back online while the course is open.
  useEffect(() => {
    const on = () => { void sendKept(); };
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, [sendKept]);

  const [hidden, setHidden] = useState(true);
  useEffect(() => { try { setHidden(sessionStorage.getItem(DISMISSED) === String(summary?.allowance)); } catch { setHidden(false); } }, [summary?.allowance]);
  const offer = online && summary?.offer && !hidden ? summary.offer : null;

  if (!result && !offer) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-16 z-40 flex flex-col items-center gap-2 px-3 sm:bottom-4">
      {result ? (
        <p className="notice pointer-events-auto flex max-w-lg items-start gap-2 text-sm shadow-lg" role="status" data-testid="offline-result">
          <span>
            {result.text}
            {result.compare ? <> <a className="underline" href={`/workspace/${encodeURIComponent(packageId)}/needs-you`}>compare</a></> : "."}
          </span>
          <button type="button" className="shrink-0 rounded p-0.5 hover:bg-elevated" onClick={() => setResult(null)} title="Close"><X aria-hidden className="size-3.5" /><span className="sr-only">Close</span></button>
        </p>
      ) : null}
      {offer ? (
        <div className="notice pointer-events-auto max-w-lg text-sm shadow-lg" role="status" data-testid="offline-room-notice">
          <RoomQuestion packageId={packageId} offer={offer} used={summary!.used} allowance={summary!.allowance}
            onLater={() => { try { sessionStorage.setItem(DISMISSED, String(summary!.allowance)); } catch { /* storage off */ } setHidden(true); }} />
        </div>
      ) : null}
    </div>
  );
}

function RoomQuestion({ packageId, offer, used, allowance, onLater }: { packageId: string; offer: number[]; used: number; allowance: number; onLater?: () => void }) {
  // Which answer is on its way ("none" for No): the buttons wait until it is saved (UI-1).
  const [busy, setBusy] = useState<number | "none" | null>(null);
  const answer = async (to: number | null) => {
    if (busy !== null) return;
    setBusy(to ?? "none");
    try {
      await offlineKeeper()?.answerRoom(to, packageId);
      announceOffline();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <p><strong className="font-medium">Keep more courses on this device?</strong> Courses kept for times without a connection use {formatBytes(used)} of {formatBytes(allowance)}.</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {offer.map((n) => <button key={n} type="button" data-close className="btn btn-sm" disabled={busy !== null} aria-busy={busy === n || undefined} onClick={() => void answer(n)}>{busy === n ? "Saving…" : <>Allow {formatBytes(n)}</>}</button>)}
        <button type="button" data-close className="btn btn-ghost btn-sm" disabled={busy !== null} aria-busy={busy === "none" || undefined} onClick={() => void answer(null)}>{busy === "none" ? "Saving…" : <>No, keep {formatBytes(allowance)}</>}</button>
        {onLater ? <button type="button" className="btn btn-ghost btn-sm" onClick={onLater}>Later</button> : null}
      </div>
    </div>
  );
}

/** The More menu's offline line: what is kept and how much room it takes, Keep on this device, private pages. */
export function OfflineMenuSection({ packageId, hasPrivate }: { packageId: string; hasPrivate: boolean }) {
  const [s, reload] = useSummary(packageId);
  const online = useOnline();
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<"preparing" | "ready" | "not-yet" | null>(null);
  const kept = !!s?.here;
  useEffect(() => { setRefused(STORAGE_REFUSED()); }, [s]);
  useEffect(() => { void offlineReadiness(packageId, kept).then(setReady); }, [packageId, kept, s]);
  if (!s) return null;
  const here = s.here;
  const keep = async (on: boolean) => {
    setBusy(true);
    await offlineKeeper()?.setKeep(packageId, on);
    // The browser is asked to keep it; if it won't, the note shows for as long as the course is marked (re-check).
    if (on) await ensurePersistentStorage();
    setRefused(STORAGE_REFUSED());
    announceOffline(); reload(); setBusy(false);
  };
  const instructor = async (on: boolean) => {
    setBusy(true);
    const k = offlineKeeper();
    await k?.setInstructor(packageId, on);
    // Turned on: the private pages come now (the studio brings the course up to date with its outline).
    if (on && navigator.onLine) window.dispatchEvent(new CustomEvent(REFRESH, { detail: packageId }));
    announceOffline(); reload(); setBusy(false);
  };
  return (
    <div className="flex flex-col gap-1 border-t border-edge-soft px-2 py-1.5 text-xs" data-testid="offline-line">
      <p className="text-muted">
        On this device: {s.courses === 1 ? "1 course" : `${s.courses} courses`}, {formatBytes(s.used)} of {formatBytes(s.allowance)}
        {online ? null : <span className="text-warn"> · Offline</span>}
      </p>
      {/* Whether this course can open offline yet (blind re-check F1: a very short first visit may keep nothing). */}
      {ready === "preparing" ? <p className="text-warn" role="status" data-testid="offline-readiness">Getting this course ready to open offline…</p>
        : ready === "ready" ? <p className="text-ok" data-testid="offline-readiness">Ready to open offline</p> : null}
      {here ? (
        <>
          <p className="text-muted">
            {here.keep ? "This course stays on this device." : "This course is kept as one of the last five opened."}
            {here.picturesSkipped === "too-large" ? " Without its pictures (they take more than 40 MB)." : here.picturesSkipped === "no-room" ? " Without its pictures (no room)." : null}
          </p>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={here.keep} disabled={busy} onChange={(e) => void keep(e.target.checked)} data-testid="offline-keep" />
            Keep on this device
          </label>
          {/* Always while marked, never only right after ticking (blind re-check, minor). */}
          {here.keep && refused ? <p className="text-warn" role="status" data-testid="offline-may-clear">This browser may clear it after some days unused.</p> : null}
          {/* Named by what it keeps (blind check F4). */}
          {here.mayPrivate && (hasPrivate || here.instructor) ? (
            <label className="flex items-start gap-2 text-sm text-ink" title="Instructor-only pages are kept on this device only if you turn this on.">
              <input type="checkbox" className="mt-1" checked={here.instructor} disabled={busy || (!here.instructor && !online)} onChange={(e) => void instructor(e.target.checked)} data-testid="offline-instructor" />
              <span>Also keep instructor-only pages (the Private section)</span>
            </label>
          ) : here.mayPrivate ? <p className="text-muted" data-testid="offline-no-private">This course has no instructor-only pages.</p> : null}
        </>
      ) : (
        <p className="text-muted">{online ? "This course isn't kept on this device yet." : "This course isn't kept on this device."}</p>
      )}
      {s.offer && online ? <RoomQuestion packageId={packageId} offer={s.offer} used={s.used} allowance={s.allowance} /> : null}
    </div>
  );
}
