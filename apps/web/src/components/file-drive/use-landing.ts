"use client";
/**
 * New files appear as soon as they land (file-drive-v3 D9, UI-4; 2026-12-10 browser check: Pictures & media never showed
 * an upload until a reload, Private → Files took 10–32 s). A change on its way (an upload, a move still being written) is
 * watched in the course's write queue — the person's own course, as members may read its rows' status (0060) — about
 * once a second, and the page is read again the moment it has landed: one read of the course, never a reload every few
 * seconds while anything is queued. A tab in the background looks again when it comes back.
 */
import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { browserSupabase } from "@/lib/supabase/browser";

export type Landing = "done" | "refused";
const OPEN = new Set(["queued", "processing", "retry"]);
/** How often it looks (ms), and for how long at most before it reads the page again anyway. */
export const LANDING_POLL_MS = 1000;
const GIVE_UP_MS = 3 * 60_000;

/** One look at the queue: each key's state ("open", "done", "refused"), or null when it can't be read now. */
export type QueueLook = (packageId: string, keys: string[]) => Promise<Map<string, "open" | Landing> | null>;

export const lookAtQueue: QueueLook = async (packageId, keys) => {
  const { data, error } = await browserSupabase().from("write_queue").select("idem_key, status").eq("package_id", packageId).in("idem_key", keys);
  if (error) return null;
  const out = new Map<string, "open" | Landing>();
  for (const r of (data ?? []) as Array<{ idem_key: string; status: string }>) out.set(r.idem_key, OPEN.has(r.status) ? "open" : r.status === "done" ? "done" : "refused");
  return out;
};

/**
 * `watch(key, then)`: call `then` once the queued change `key` ("sync:<id>") has landed or was refused; the page is read
 * again (router.refresh) once per look in which anything landed.
 */
export function useLanding(packageId: string, look: QueueLook = lookAtQueue): (key: string, then: (state: Landing) => void) => void {
  const router = useRouter();
  const watched = useRef(new Map<string, { then: (s: Landing) => void; since: number }>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busy = useRef(false);

  const tick = useCallback(async () => {
    timer.current = null;
    if (busy.current || !watched.current.size) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") { timer.current = setTimeout(() => void tick(), LANDING_POLL_MS); return; }
    busy.current = true;
    let landed = false;
    try {
      const keys = [...watched.current.keys()];
      const states = await look(packageId, keys).catch(() => null);
      const now = Date.now();
      for (const k of keys) {
        const w = watched.current.get(k)!;
        const st = states?.get(k);
        if (st === "done" || st === "refused") { watched.current.delete(k); landed = true; w.then(st); }
        else if (now - w.since > GIVE_UP_MS) { watched.current.delete(k); landed = true; w.then("done"); }
      }
    } finally {
      busy.current = false;
    }
    if (landed) router.refresh();
    if (watched.current.size && !timer.current) timer.current = setTimeout(() => void tick(), LANDING_POLL_MS);
  }, [look, packageId, router]);

  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible" && watched.current.size && !timer.current) void tick(); };
    document.addEventListener("visibilitychange", back);
    return () => { document.removeEventListener("visibilitychange", back); if (timer.current) clearTimeout(timer.current); };
  }, [tick]);

  return useCallback((key: string, then: (state: Landing) => void) => {
    watched.current.set(key, { then, since: Date.now() });
    if (!timer.current) timer.current = setTimeout(() => void tick(), LANDING_POLL_MS);
  }, [tick]);
}
