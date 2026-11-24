/**
 * Worker entry point. Runs the HTTP service (self-contained file generation
 * today; the async job queue for site builds / agent runs arrives with M6).
 * The web app reaches generation here because the Node-only, asset-reading
 * generators can't run in Vercel serverless.
 */

import { rendererVersion } from "@alembic/renderer";
import { createWorkerServer } from "./server";
import { ResendMailer } from "@alembic/notify";
import { SCHEDULES, postgrestRpc, startSchedules, type Schedule } from "./schedules";
import { runDigests } from "./digest-job";
import { pushSchedule } from "./push-job";
import { queueCompactSchedule } from "./queue-compact-job";
import { providerFromEnv } from "@alembic/ai-assist";
import { TRIAGE_EVERY_MS, dailyCapFromEnv, runContactTriage } from "./contact-triage-job";

const port = Number(process.env["WORKER_PORT"] ?? process.env["PORT"] ?? 8787);

if (!process.env["WORKER_TOKEN"]?.trim()) {
  // Fail closed (P5.S.11): the server refuses every request without it; say why.
  console.error("[alembic-worker] WORKER_TOKEN is not set: every request will be refused (503).");
}

createWorkerServer().listen(port, () => {
  console.log(`[alembic-worker] listening on :${port} (renderer: ${rendererVersion()})`);
  console.log("[alembic-worker] POST /generate · GET /health");
});

// Periodic ledger jobs (A15): only when the worker is given database access.
const dbUrl = process.env["SUPABASE_URL"]?.trim();
const dbKey = process.env["SUPABASE_SECRET_KEY"]?.trim();
if (dbUrl && dbKey) {
  const schedules: Schedule[] = [...SCHEDULES];
  // Finished saves keep a small stub of what they carried after a few days (write queue retention, migration 0104).
  schedules.push(queueCompactSchedule());
  // The Needs-you email (C8): only with an email service and the app's address.
  const resendKey = process.env["RESEND_API_KEY"]?.trim();
  const from = process.env["EMAIL_FROM"]?.trim();
  const appUrl = process.env["APP_URL"]?.trim();
  if (resendKey && from && appUrl) {
    const mailer = new ResendMailer(resendKey, from);
    schedules.push({ name: "needs-you-email", everyMs: 60 * 60_000, run: (rpc) => runDigests(rpc, { mailer, appUrl, actionSecret: process.env["ACTION_LINK_SECRET"]?.trim() || undefined }) });
  }
  // Web push for Needs you (C8): only with the VAPID keys; every 5 minutes, at most one per course per hour.
  const push = pushSchedule(process.env);
  if (push) schedules.push(push);
  // Sorting contact-form messages: only with an AI provider configured; without one they stay unsorted (still shown).
  const ai = providerFromEnv(process.env);
  if (ai) {
    const dailyCap = dailyCapFromEnv(process.env["CONTACT_TRIAGE_DAILY_CAP"]);
    schedules.push({ name: "contact-triage", everyMs: TRIAGE_EVERY_MS, run: (rpc) => runContactTriage(rpc, { ...ai, dailyCap }) });
  }
  startSchedules(postgrestRpc(dbUrl, dbKey), { schedules });
  console.log(`[alembic-worker] schedules on: ${schedules.map((s) => s.name).join(", ")}`);
} else {
  console.log("[alembic-worker] schedules off (SUPABASE_URL / SUPABASE_SECRET_KEY not set)");
}
