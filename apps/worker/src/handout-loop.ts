/**
 * Queued decision-log entries of hand-outs that have ended (hand-out-v3 §5, §11): appended after the computer's entries
 * by the worker when the web server didn't (or couldn't) finish it. Each entry exactly once (appendQueued); the
 * records are built by Coursewerk's own `nextRecord` from the pinned release.
 */
import { GitHubClient, installationTokenSource, workingRepo } from "@alembic/github-bridge";
import { assistantReleaseFor, siteTypeKeyOf } from "@alembic/package-contract";
import { appendQueuedSql, handoutsWithQueuedEntries, type SqlClient } from "@alembic/package-ops";
import { bucketRelease, buildLogLines, ensureRelease } from "@alembic/package-ops/coursewerk-release";

export interface HandoutLogConfig {
  sql: SqlClient;
  appId: string;
  privateKey: string;
  log?: (m: string) => void;
  env?: NodeJS.ProcessEnv;
}

export async function handoutLogPass(cfg: HandoutLogConfig): Promise<number> {
  const due = await handoutsWithQueuedEntries(cfg.sql);
  if (!due.length) return 0;
  const env = cfg.env ?? process.env;
  const url = env["SUPABASE_URL"]?.trim(), key = env["SUPABASE_SECRET_KEY"]?.trim();
  // Each course's own type's release (its projected settings; none recorded: the default type), unpacked once.
  const dirs = new Map<string, Promise<string> | null>();
  const dirFor = (typeKey: string): Promise<string> | null => {
    if (!dirs.has(typeKey)) {
      const release = assistantReleaseFor(typeKey, env["ALEMBIC_ASSISTANT_PINS"]);
      dirs.set(typeKey, release && url && key ? ensureRelease(release, bucketRelease(url, key, release.sha256)) : null);
    }
    return dirs.get(typeKey)!;
  };
  let n = 0;
  for (const h of due) {
    try {
      const { rows } = await cfg.sql.query<{ installation_id: string; private_repo: unknown; type: string | null }>(
        `select i.installation_id, p.private_repo, p.manifest->>'type' as type from public.packages p join public.course_installations i on i.package_id = p.id where p.id = $1`, [h.packageId]);
      const pending = dirFor(siteTypeKeyOf(rows[0]));
      if (!pending) { cfg.log?.("handout log: no release of this course's type here; queued entries wait"); continue; }
      const dir = await pending;
      const raw = rows[0]?.private_repo;
      const pr = (typeof raw === "string" ? JSON.parse(raw) : raw) as { owner?: unknown; name?: unknown } | null | undefined;
      if (!rows[0] || typeof pr?.owner !== "string" || typeof pr?.name !== "string") continue;
      const coords = { owner: pr.owner, repo: pr.name };
      const client = new GitHubClient(installationTokenSource({ appId: cfg.appId, privateKey: cfg.privateKey, installationId: Number(rows[0].installation_id), repositories: [coords.repo] }));
      const out = await appendQueuedSql(cfg.sql, h.id, h.packageId, workingRepo(client, coords), (log, entries) => buildLogLines(dir, log, entries));
      if (out === "queued") n++;
    } catch (e) {
      cfg.log?.(`handout log ${h.packageId}: ${(e as Error).message}`);
    }
  }
  return n;
}
