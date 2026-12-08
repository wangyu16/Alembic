"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { browserSupabase } from "@/lib/supabase/browser";
import {
  applyDeltas, CursorSync, mergeEvents, nextDrainAt, settleLive,
  type ConversationView, type Delta, type LiveTurn, type ViewEvent,
} from "@/lib/assistant-thread";
import { readCached, saveCached } from "@/lib/assistant-live";

/** How the panel hears of changes: Realtime (rows and Broadcast), or the 2 s poll while Realtime is down (§5). */
export type Link = "connecting" | "live" | "polling";

export const POLL_MS = 2000;
/** With Realtime up, a slow re-read anyway (turn rows aren't published; a missed signal is caught here). */
export const SAFETY_MS = 15_000;
/** "The panel is open" (§2.1 "stays ready while open", §16.2 #10), while the page is in front. */
export const SEEN_MS = 60_000;

export async function postAction(conversationId: string, action: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  try {
    const r = await fetch(`/api/assistant/conversations/${encodeURIComponent(conversationId)}/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = ((await r.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    return { ok: r.ok && data["ok"] !== false, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { message: "Alembic can't be reached right now. Please try again." } };
  }
}

/**
 * One conversation, kept current (assistant-sessions-v3 §5): its rows by cursor from the server (the starter only),
 * re-read on every Realtime signal (a new event row, the conversation's row changing) and on every (re)connect, so
 * anything missed while the connection was down is read again; text deltas from the private Broadcast channel, shown
 * until the stored block replaces them; the 2 s poll while Realtime is down. The open panel says so every minute.
 *
 * Opening it shows the transcript last seen in this tab at once (§22.5: reopening mid-reply was a 6–12 s blank), and
 * reads only what came after it; every read keeps the transcript for next time (sessionStorage, bounded).
 */
export function useConversation(id: string | null, packageId: string | null = null) {
  const [view, setView] = useState<ConversationView | null>(null);
  const [events, setEvents] = useState<ViewEvent[]>([]);
  const [live, setLive] = useState<ReadonlyMap<string, LiveTurn>>(new Map());
  const [link, setLink] = useState<Link>("connecting");
  const [gone, setGone] = useState<string | null>(null);
  const syncRef = useRef<CursorSync<ConversationView> | null>(null);

  useEffect(() => {
    setView(null); setEvents([]); setLive(new Map()); setGone(null); setLink("connecting");
    if (!id) return;
    let stopped = false;
    // The events and turns read so far (for settling live text against them, in the same apply).
    let merged: ViewEvent[] = [];
    let turns: ConversationView["turns"] = [];
    // The transcript last seen in this tab: shown at once, the read goes on from its cursor.
    const cached = readCached(id);
    if (cached) {
      merged = cached.events;
      turns = cached.view.turns;
      setView(cached.view);
      setEvents(cached.events);
    }
    let savedAt = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let latest: ConversationView | null = cached?.view ?? null;
    const save = () => {
      saveTimer = null;
      savedAt = Date.now();
      if (latest && !stopped) saveCached(packageId, latest, merged);
    };
    const sync = new CursorSync<ConversationView>(async (after) => {
      try {
        const r = await fetch(`/api/assistant/conversations/${encodeURIComponent(id)}/events?after=${after}`, { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { ok?: boolean; view?: ConversationView; message?: string } | null;
        if (r.status === 404 || r.status === 403) { if (!stopped) setGone(j?.message ?? "This conversation can't be opened."); return null; }
        return r.ok && j?.view ? j.view : null;
      } catch { return null; }
    }, (v) => {
      if (stopped) return;
      merged = mergeEvents(merged, v.events);
      turns = v.turns;
      setView(v);
      setEvents(merged);
      // An ended turn's streamed text stays until the stored rows cover it (or the bound passes), then it is settled
      // (§19.3 #8): never dropped earlier, so the last words don't blink out and back.
      setLive((prev) => settleLive(prev, v.turns, merged));
      latest = v;
      // Kept for the next opening, at most every 2 s.
      if (!saveTimer) saveTimer = setTimeout(save, Math.max(0, 2000 - (Date.now() - savedAt)));
    });
    if (cached) sync.cursor = cached.view.cursor;
    syncRef.current = sync;
    void sync.sync();

    let sb: ReturnType<typeof browserSupabase> | null = null;
    const channels: Array<ReturnType<ReturnType<typeof browserSupabase>["channel"]>> = [];
    void (async () => {
      try {
        sb = browserSupabase();
        const { data } = await sb.auth.getSession();
        if (stopped || !data.session) { setLink("polling"); return; }
        await sb.realtime.setAuth(data.session.access_token);
        // Rows (RLS: the starter only, §7.1): each is only a signal to read by cursor.
        const rows = sb.channel(`assistant-rows:${id}`)
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "agent_session_events", filter: `conversation_id=eq.${id}` }, () => { void sync.sync(); })
          .on("postgres_changes", { event: "UPDATE", schema: "public", table: "agent_conversations", filter: `id=eq.${id}` }, () => { void sync.sync(); })
          .subscribe((state: string) => {
            if (stopped) return;
            if (state === "SUBSCRIBED") { setLink("live"); void sync.sync(); } // (re)connected: catch up by cursor
            else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") setLink("polling");
          });
        channels.push(rows);
        // Text deltas (never stored), on the conversation's private channel: only its starter may join (0107).
        const deltas = sb.channel(`assistant:${id}`, { config: { private: true } })
          .on("broadcast", { event: "delta" }, (msg: { payload?: { deltas?: Delta[] } }) => {
            const ds = Array.isArray(msg.payload?.deltas) ? msg.payload!.deltas! : [];
            if (ds.length && !stopped) setLive((prev) => settleLive(applyDeltas(prev, ds), turns, merged));
          })
          .subscribe();
        channels.push(deltas);
      } catch {
        if (!stopped) setLink("polling"); // Realtime not configured here: the poll carries everything
      }
    })();
    return () => {
      if (saveTimer) { clearTimeout(saveTimer); save(); }
      stopped = true;
      syncRef.current = null;
      if (sb) for (const ch of channels) void sb.removeChannel(ch);
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A reply still draining (ended, its streamed text not yet covered by stored rows): look again when its bound passes,
  // so it settles even if nothing else arrives.
  useEffect(() => {
    const at = nextDrainAt(live);
    if (at === null || !view) return;
    const t = setTimeout(() => setLive((prev) => settleLive(prev, view.turns, events)), Math.max(0, at - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [live, view, events]);

  // The poll: every 2 s while Realtime is down, every 15 s as a safety net while it is up.
  useEffect(() => {
    if (!id) return;
    const every = link === "live" ? SAFETY_MS : POLL_MS;
    const t = setInterval(() => { if (document.visibilityState === "visible") void syncRef.current?.sync(); }, every);
    // Back in this tab (an Undo made in History in another one, §22.6 #10): read at once, not at the next tick.
    const back = () => { if (document.visibilityState === "visible") void syncRef.current?.sync(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [id, link]);

  // "The panel is open" while the page is in front and the conversation goes on.
  const ended = view?.conversation.state === "ended";
  useEffect(() => {
    if (!id || ended) return;
    const tell = () => { if (document.visibilityState === "visible") void postAction(id, "seen"); };
    tell();
    const t = setInterval(tell, SEEN_MS);
    document.addEventListener("visibilitychange", tell);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tell); };
  }, [id, ended]);

  const refresh = useCallback(() => syncRef.current?.sync() ?? Promise.resolve(), []);
  return { view, events, live, link, gone, refresh };
}
