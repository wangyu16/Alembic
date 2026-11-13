import { NextResponse } from "next/server";
import { WORKER_RED_S } from "@alembic/notify";
import { createServiceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/** How long the database may take to answer before the site counts as down. */
export const DB_TIMEOUT_MS = 5_000;

/**
 * For an outside uptime checker (C9, monitoring-v3 §4): when the server's own network is down, only something outside
 * can tell anyone. Public, and says nothing more than whether the site, its database and its worker are alive:
 * 200 {ok: true} when they are; 503 when the database doesn't answer or the worker hasn't been seen for
 * WORKER_RED_S seconds. Never cached.
 */
export async function GET() {
  let db = false;
  let workerAge: number | null = null;
  const service = createServiceClient();
  if (service) {
    try {
      const { data, error } = await service.rpc("monitor_liveness").abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
      if (!error) {
        db = true;
        const n = data === null || data === undefined ? null : Number(data);
        workerAge = n !== null && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
      }
    } catch {
      db = false;
    }
  }
  const ok = db && workerAge !== null && workerAge < WORKER_RED_S;
  return NextResponse.json({ ok, db, worker_age_s: workerAge }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
