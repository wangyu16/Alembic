import { NextResponse } from "next/server";
import { WORKER_RED_S } from "@alembic/notify";
import { createServiceClient } from "@/lib/supabase/service";
import { directDb } from "@/lib/db";
import { checkTemplates, TEMPLATE_CHECK_EVERY_MS } from "@/lib/setup-problems";

export const dynamic = "force-dynamic";

/** How long the database may take to answer before the site counts as down. */
export const DB_TIMEOUT_MS = 5_000;
/** How long the web's own direct database connection (DATABASE_URL) may take to answer `select 1`. */
export const WEB_DB_TIMEOUT_MS = 3_000;

/**
 * The web's own direct connection (lib/db.ts, DATABASE_URL: the v3 save path), checked separately because it can fail
 * (e.g. the pooler refusing its password) while the REST API above still answers. null where DATABASE_URL isn't set.
 */
async function webDbAlive(): Promise<boolean | null> {
  let db;
  try {
    db = directDb();
  } catch {
    return false;
  }
  if (!db) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), WEB_DB_TIMEOUT_MS); });
    await Promise.race([db.query("select 1"), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * For an outside uptime checker (C9, monitoring-v3 §3): when the server's own network is down, only something outside
 * can tell anyone. Public, and says nothing more than whether the site, its database and its worker are alive:
 * 200 {ok: true} when they are; 503 when the database doesn't answer, the web's direct database connection fails
 * (where it is configured), or the worker hasn't been seen for WORKER_RED_S seconds. Never cached.
 */
export async function GET() {
  // The template repositories (G9 critic 3): checked at the first health check after the server starts, then every
  // few hours; a problem shows red on the operator's health page. Never part of this answer, never waited for.
  void checkTemplates({ minGapMs: TEMPLATE_CHECK_EVERY_MS }).catch((e: unknown) => console.error("template check:", (e as Error).message));
  let db = false;
  let workerAge: number | null = null;
  const service = createServiceClient();
  const webDb = webDbAlive();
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
  const web_db = await webDb;
  const ok = db && web_db !== false && workerAge !== null && workerAge < WORKER_RED_S;
  return NextResponse.json({ ok, db, web_db, worker_age_s: workerAge }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
