/**
 * The worker's background half (no HTTP server, no file generation): the
 * write-queue committer and the scheduled jobs. The testing VM runs this;
 * the generators (0.x carriers) aren't needed where documents are edited in
 * the browser with the 1.x editors.
 */
import { hostname } from "node:os";
import postgres from "postgres";
import { ResendMailer } from "@alembic/notify";
import { SCHEDULES, postgrestRpc, startSchedules, type Schedule } from "./schedules";
import { runDigests } from "./digest-job";
import { pushSchedule } from "./push-job";
import { queueCompactSchedule } from "./queue-compact-job";
import { providerFromEnv } from "@alembic/ai-assist";
import { TRIAGE_EVERY_MS, dailyCapFromEnv, runContactTriage } from "./contact-triage-job";
import { committerPass } from "./committer-loop";
import { oneAtATime, startQueueWake, WAKE_CHANNEL } from "./queue-wake";
import { releaseAgentLeases } from "@alembic/package-ops";
import { doorCPass, doorCSweep } from "./door-c-loop";
import { publishPass } from "./publish-loop";
import { siteBuildPass } from "./site-build-loop";
import { agentKeysFromEnv, agentPass, agentQuickPass, instaboxSandbox } from "./agent-loop";
import { handoutLogPass } from "./handout-loop";
import { childProcessBuilder } from "./orz-site-builder";
import { monitorSchedules } from "./monitor-job";
import { fileURLToPath } from "node:url";

const log = (m: string) => console.log(`[alembic-worker] ${m}`);

const dbUrl = process.env["SUPABASE_URL"]?.trim();
const dbKey = process.env["SUPABASE_SECRET_KEY"]?.trim();
if (dbUrl && dbKey) {
  const schedules: Schedule[] = [...SCHEDULES];
  // Finished saves keep a small stub of what they carried after a few days (write queue retention, migration 0104).
  schedules.push(queueCompactSchedule(log));
  const resendKey = process.env["RESEND_API_KEY"]?.trim();
  const from = process.env["EMAIL_FROM"]?.trim();
  const appUrl = process.env["APP_URL"]?.trim();
  const mailer = resendKey && from && appUrl ? new ResendMailer(resendKey, from) : null;
  if (mailer && appUrl) {
    schedules.push({ name: "needs-you-email", everyMs: 60 * 60_000, run: (rpc) => runDigests(rpc, { mailer, appUrl, actionSecret: process.env["ACTION_LINK_SECRET"]?.trim() || undefined }) });
  }
  // Monitoring (C9): this worker's heartbeat, and the health check that emails the operators (when email is set up).
  schedules.push(...monitorSchedules(`background@${hostname()}`.replace(/[^A-Za-z0-9._:@-]/g, "-").slice(0, 100), { mailer, appUrl: appUrl ?? null, log }));
  // Web push for Needs you (C8): only with the VAPID keys; every 5 minutes, at most one per course per hour.
  const push = pushSchedule(process.env);
  if (push) schedules.push(push);
  // Sorting contact-form messages: only with an AI provider configured; without one they stay unsorted (still
  // shown). (It was registered only in index.ts, which this deployment doesn't run.)
  const ai = providerFromEnv(process.env);
  if (ai) {
    const dailyCap = dailyCapFromEnv(process.env["CONTACT_TRIAGE_DAILY_CAP"]);
    schedules.push({ name: "contact-triage", everyMs: TRIAGE_EVERY_MS, run: (rpc) => runContactTriage(rpc, { ...ai, dailyCap }) });
  }
  startSchedules(postgrestRpc(dbUrl, dbKey), { schedules });
  log(`schedules on: ${schedules.map((s) => s.name).join(", ")}`);
} else {
  log("schedules off (SUPABASE_URL / SUPABASE_SECRET_KEY not set)");
}

const databaseUrl = process.env["DATABASE_URL"]?.trim();
const appId = process.env["GITHUB_APP_ID"]?.trim();
const appKey = process.env["GITHUB_APP_PRIVATE_KEY"]?.replace(/\\n/g, "\n");
if (databaseUrl && appId && appKey) {
  // The pool, rebuilt when a statement stops answering: a statement that gets no answer within 60 s fails, is logged by its
  // first words (never its values), and the whole pool is thrown away so the next pass connects afresh (2026-11-25:
  // on production every pass waited for ever on connections that no longer answered, with nothing logged).
  const openPool = () => postgres(databaseUrl, { ssl: "require", max: 3, idle_timeout: 30, connect_timeout: 15, prepare: false, onnotice: () => {} });
  let pg = openPool();
  const QUERY_LIMIT_MS = 60_000;
  const sql = { query: async <T,>(text: string, params?: unknown[]) => {
    const t = Date.now();
    const words = text.replace(/\s+/g, " ").trim().slice(0, 80);
    const pool = pg;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const rows = await Promise.race([
        pool.unsafe(text, (params ?? []) as never[]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${QUERY_LIMIT_MS / 1000} s`)), QUERY_LIMIT_MS); }),
      ]);
      return { rows: rows as unknown as T[] };
    } catch (e) {
      if ((e as Error).message.startsWith("no answer within") && pg === pool) {
        log(`query got no answer within ${QUERY_LIMIT_MS / 1000} s, the pool is rebuilt: ${words}`);
        pg = openPool();
        void pool.end({ timeout: 0 }).catch(() => {});
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - t; if (ms > 15_000) log(`slow query (${Math.round(ms / 1000)} s): ${words}`);
    }
  } };
  const templateOwner = process.env["GITHUB_TEMPLATE_OWNER"]?.trim();
  const publicTemplate = process.env["GITHUB_PUBLIC_TEMPLATE"]?.trim();
  const site = childProcessBuilder(fileURLToPath(new URL("./site-child.mjs", import.meta.url)));
  const holder = `worker-${hostname()}-${process.pid}`;
  const ibKey = process.env["INSTABOX_API_KEY"]?.trim();
  const ibMachine = process.env["INSTABOX_SANDBOX_ID"]?.trim();
  const rawSandbox = ibKey && ibMachine ? instaboxSandbox(ibKey, ibMachine) : null;
  // A sandbox call slower than 15 s is logged by the command's first words (the same reason as the slow queries).
  const agentSandbox = rawSandbox ? { ...rawSandbox, async exec(i: Parameters<typeof rawSandbox.exec>[0]) {
    const t = Date.now();
    try { return await rawSandbox.exec(i); }
    finally { const ms = Date.now() - t; if (ms > 15_000) log(`slow sandbox call (${Math.round(ms / 1000)} s): ${i.cmd.replace(/\s+/g, " ").trim().slice(0, 60)}`); }
  } } : null;
  const agentKeys = agentKeysFromEnv(process.env["ALEMBIC_AGENT_KEYS"]);
  const agentHost = process.env["ALEMBIC_AGENT_HOST"]?.trim();
  // One committer pass at a time, whether the poll or a queued change's notification started it (save speed,
  // 2026-12-08): a change queued during a pass gets one more pass right after it.
  const committer = oneAtATime(async () => {
    const n = await committerPass({ sql, appId, privateKey: appKey, holder, log });
    if (n > 0) log(`committer: ${n}`);
    return n;
  });
  startSchedules(async () => null, {
    schedules: [
      // The fallback: every 3 s, as before; normally a queued change wakes the committer at once (below).
      { name: "committer", everyMs: 3000, run: async () => { await committer.run(); } },
      { name: "door-c", everyMs: 5000, run: () => doorCPass({ sql, appId, privateKey: appKey, log }) },
      // Pushes no webhook reported: a few courses a minute, each every 15 minutes (door-c-v3 §4).
      { name: "door-c-sweep", everyMs: 60_000, run: () => doorCSweep({ sql, appId, privateKey: appKey, log }) },
      ...(templateOwner && publicTemplate
        ? [{ name: "publish", everyMs: 4000, run: () => publishPass({ sql, appId, privateKey: appKey, templateOwner, publicTemplate, log }) }]
        : []),
      // Each website build runs in its own child process (bundled next to this file as site-child.mjs).
      { name: "site-build", everyMs: 10_000, run: () => siteBuildPass({ sql, appId, privateKey: appKey, log, site }) },
      // Alembic's own log entries queued while a course was on a computer, appended after the computer's (hand-out-v3 §5).
      { name: "handout-log", everyMs: 60_000, run: () => handoutLogPass({ sql, appId, privateKey: appKey, log }) },
      // The course assistant (C4): on only where a sandbox, the agent keys and the public host are set.
      ...(agentSandbox && agentKeys.length && agentHost
        ? [{ name: "agent", everyMs: 15_000, run: () => agentPass({ sql, sandbox: agentSandbox, keys: agentKeys, host: agentHost, holder, log }) },
           // A conversation waiting for a free box starts within about 2 s (assistant-sessions-v3 §9).
           { name: "agent-quick", everyMs: 2_000, run: () => agentQuickPass({ sql, sandbox: agentSandbox, keys: agentKeys, host: agentHost, holder, log }) }]
        : []),
    ],
    log,
  });
  log(`committer, door C${templateOwner && publicTemplate ? " and publish" : ""}${agentSandbox && agentKeys.length && agentHost ? ", agent" : ""} on (${holder})`);
  // A queued change wakes the committer at once (migration 0115's notification), on one listening connection of its
  // own: LISTEN needs a session, which production's session pooler (5432) gives; the 3 s poll stays the fallback.
  const wake = startQueueWake({
    connect: () => {
      const pgListen = postgres(databaseUrl, { ssl: "require", max: 1, connect_timeout: 15, prepare: false, onnotice: () => {} });
      return { listen: (channel, onNotify, onListen) => pgListen.listen(channel, onNotify, onListen), end: () => pgListen.end({ timeout: 0 }) };
    },
    notify: async (payload) => { await sql.query(`select pg_notify($1, $2)`, [WAKE_CHANNEL, payload]); },
    wake: () => {
      void committer.run().catch((e) => log(`committer failed: ${(e as Error).message}`));
    },
    log,
  });
  // An orderly stop (a deploy): give the sandbox lease back so the next worker starts jobs at once, then exit.
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    void wake.stop().catch(() => {});
    void releaseAgentLeases(sql, holder)
      .then((n) => log(`${signal}: stopping${n ? `, sandbox lease given back` : ""}`))
      .catch((e) => log(`${signal}: stopping (lease not given back: ${e instanceof Error ? e.message : String(e)})`))
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
} else {
  log("committer off (DATABASE_URL / GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY not set)");
}
