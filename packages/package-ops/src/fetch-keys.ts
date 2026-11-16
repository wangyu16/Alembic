/**
 * A job's fetch key and policy (C6; agent-runtime-v3 §23). The policy is assembled from data when the job starts —
 * the operator's list (`fetch_hosts`), the course type, the course, the course's own link sources the asker may use
 * with AI, and any hosts a job definition adds — and stored with the key, so the proxy needs nothing but the key.
 * Like the gateway key: a random token for the server, only its sha256 stored, good only while its job runs.
 */
import { createHash, randomBytes } from "node:crypto";
import { assembleFetchPolicy, linkSourcePage, type FetchHostRule, type FetchLimits, type JobFetchPolicy } from "@alembic/package-contract";
import type { SqlClient } from "./sql-queue-store";

export async function fetchPolicyForJob(sql: SqlClient, i: {
  packageId: string;
  invokerId: string;
  siteTypeKey: string;
  alembicHost: string;
  jobHosts?: readonly string[];
  limits?: Partial<FetchLimits>;
}): Promise<JobFetchPolicy> {
  const rules = (await sql.query<FetchHostRule>(`select host, rule, scope from public.fetch_hosts`)).rows;
  // The course's own link sources the asker could open themselves, AI use allowed, not removed (agent-runtime R.26),
  // each pinned to its page (never its whole host: C6 audit round 1).
  const links = (await sql.query<{ title: string }>(
    `select title from public.sources
      where package_id = $1 and kind = 'link' and ai_allowed and removed_at is null and (uploader_id = $2::uuid or shared_with_course)
      limit 500`, [i.packageId, i.invokerId])).rows;
  return assembleFetchPolicy({
    rules, siteTypeKey: i.siteTypeKey, packageId: i.packageId, alembicHost: i.alembicHost,
    sourcePages: links.map((l) => linkSourcePage(l.title)).filter((h): h is string => !!h),
    ...(i.jobHosts ? { jobHosts: i.jobHosts } : {}),
    ...(i.limits ? { limits: i.limits } : {}),
  });
}

/** Mint the job's fetch key (any earlier one of the job is revoked first): the token, for sealing; only its hash is stored. */
export async function mintFetchKey(sql: SqlClient, jobId: string, policy: JobFetchPolicy, minutes = 40): Promise<string> {
  const token = `afk_${randomBytes(32).toString("base64url")}`;
  await sql.query(`select public.fetch_revoke_job($1)`, [jobId]);
  await sql.query(`insert into public.fetch_keys (key_hash, job_id, policy, expires_at) values ($1, $2, $3::text::jsonb, now() + make_interval(mins => $4))`,
    [fetchKeyHash(token), jobId, JSON.stringify(policy), Math.max(1, Math.min(minutes, 24 * 60))]);
  return token;
}

export const fetchKeyHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** The associated data a job's fetch key is sealed under: never interchangeable with its gateway key. */
export const fetchSealId = (jobId: string) => `${jobId}/fetch`;

/** Operator overrides of the limits (`ALEMBIC_FETCH_LIMITS`, JSON); anything unreadable is ignored (defaults apply). */
export function fetchLimitsFromEnv(raw: string | undefined): Partial<FetchLimits> | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<FetchLimits>) : undefined;
  } catch {
    return undefined;
  }
}
