/**
 * AI usage for the admin page: the old assistant's calls (`ai_invocations`,
 * M36) and the v3 assistant's calls (`gateway_usage`, 0052: every call the
 * gateway forwards, written before it is charged to the ledger) in one
 * summary. Token and credit numbers only, never prompts or answers.
 *
 * Pure apart from `gatewayUsageGroups`, which reads through the injected
 * direct connection.
 */

import type { InvocationRow } from "@alembic/research-events";
import type { SqlClient } from "@alembic/package-ops";

/** Calls of one person (null: a visitor in try mode) and one kind of task. */
export interface UsageGroup {
  userId: string | null;
  kind: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Credits charged (v3 only; the old assistant charged none). */
  credits: number;
}

export interface UsageTotals {
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalCredits: number;
  byKind: { kind: string; calls: number; tokens: number; credits: number }[];
  byUser: { userId: string | null; calls: number; tokens: number; credits: number }[];
}

/** The old assistant's rows, one call each. */
export function groupsFromInvocations(rows: InvocationRow[]): UsageGroup[] {
  return rows.map((r) => ({ userId: r.user_id, kind: r.kind, calls: 1, inputTokens: r.input_tokens ?? 0, outputTokens: r.output_tokens ?? 0, credits: 0 }));
}

/**
 * The gateway's calls per person and task kind. Input tokens count every
 * input the model read: plain, read from the cache and written to it (the
 * gateway's usage object, apps/gateway/src/pricing.ts).
 */
export const GATEWAY_USAGE_SQL = `
  select coalesce(j.invoker_id, a.user_id)::text as user_id, j.kind, count(*)::int as calls,
         coalesce(sum(coalesce((u.usage->>'input_tokens')::numeric, 0)
                    + coalesce((u.usage->>'cache_read_input_tokens')::numeric, 0)
                    + coalesce((u.usage->>'cache_creation_input_tokens')::numeric, 0)), 0)::float8 as input_tokens,
         coalesce(sum(coalesce((u.usage->>'output_tokens')::numeric, 0)), 0)::float8 as output_tokens,
         coalesce(sum(u.credits), 0)::float8 as credits
    from public.gateway_usage u
    join public.ai_jobs j on j.id = u.job_id
    left join public.ledger_accounts a on a.id = j.payer_account_id and a.kind = 'user'
   group by 1, 2`;

interface GatewayRow {
  user_id: string | null;
  kind: string;
  calls: number | string;
  input_tokens: number | string;
  output_tokens: number | string;
  credits: number | string;
}

export function groupsFromGatewayRows(rows: GatewayRow[]): UsageGroup[] {
  return rows.map((r) => ({
    userId: r.user_id,
    kind: r.kind,
    calls: Number(r.calls) || 0,
    inputTokens: Number(r.input_tokens) || 0,
    outputTokens: Number(r.output_tokens) || 0,
    credits: Number(r.credits) || 0,
  }));
}

export async function gatewayUsageGroups(db: SqlClient): Promise<UsageGroup[]> {
  return groupsFromGatewayRows((await db.query<GatewayRow>(GATEWAY_USAGE_SQL)).rows);
}

/** Totals plus per-kind and per-person lists, each by tokens, most first. */
export function summarizeUsageGroups(groups: UsageGroup[]): UsageTotals {
  const t: UsageTotals = { totalCalls: 0, totalInputTokens: 0, totalOutputTokens: 0, totalTokens: 0, totalCredits: 0, byKind: [], byUser: [] };
  const kind = new Map<string, { calls: number; tokens: number; credits: number }>();
  const user = new Map<string | null, { calls: number; tokens: number; credits: number }>();
  for (const g of groups) {
    const tokens = g.inputTokens + g.outputTokens;
    t.totalCalls += g.calls;
    t.totalInputTokens += g.inputTokens;
    t.totalOutputTokens += g.outputTokens;
    t.totalCredits += g.credits;
    const k = kind.get(g.kind) ?? { calls: 0, tokens: 0, credits: 0 };
    k.calls += g.calls;
    k.tokens += tokens;
    k.credits += g.credits;
    kind.set(g.kind, k);
    const u = user.get(g.userId) ?? { calls: 0, tokens: 0, credits: 0 };
    u.calls += g.calls;
    u.tokens += tokens;
    u.credits += g.credits;
    user.set(g.userId, u);
  }
  t.totalTokens = t.totalInputTokens + t.totalOutputTokens;
  const byTokens = <T extends { tokens: number }>(a: T, b: T) => b.tokens - a.tokens;
  t.byKind = [...kind.entries()].map(([k, v]) => ({ kind: k, ...v })).sort(byTokens);
  t.byUser = [...user.entries()].map(([userId, v]) => ({ userId, ...v })).sort(byTokens);
  return t;
}

/** Plain names for the v3 task kinds (ai_jobs.kind); other kinds as they are. */
const KIND_LABEL: Record<string, string> = {
  request: "Asked the assistant",
  automatic: "Automatic work",
  checkpoint: "Checkpoint",
  "deputy-draft": "Deputy draft",
  "quick-ask": "Quick question",
  try: "Try mode",
};
export const usageKindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind;
