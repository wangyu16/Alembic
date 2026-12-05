import "server-only";
/**
 * What a person sees before starting any assistant job (owner 2026-12-01, one meter, one rule): the most it can use,
 * N = the operator's ceiling for one job or the person's free credit when lower, said in one plain line. The rule
 * itself is package-ops' `jobLimit`; the job is held at exactly this N when it is queued (`queueAssistantJob`).
 */
import { DEFAULT_JOB_CEILING, jobCostLine, jobLimit, MIN_JOB_CREDITS } from "@alembic/package-ops";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface JobCredit {
  /** The person's free credit now. */
  balance: number;
  /** The most one job may set aside for them now, or null when they have too little to start one. */
  limit: number | null;
  /**
   * The line to show: "You pay only for what it uses, up to N credits; you can stop it at any time.", or why it can't
   * start (the page adds its "Add credit" link after it).
   */
  line: string;
}

/** The person's free credit, read as they may (their own lots and debt). */
export async function freeCreditOf(supabase: Supabase, userId: string): Promise<number> {
  const { data: account } = await supabase.from("ledger_accounts").select("id, debt").eq("kind", "user").eq("user_id", userId).maybeSingle();
  if (!account) return 0;
  const { data: lots } = await supabase.from("credit_lots").select("remaining, expires_at").eq("account_id", account.id).gt("remaining", 0);
  const now = Date.now();
  return (lots ?? []).filter((l) => !l.expires_at || new Date(l.expires_at).getTime() > now).reduce((n, l) => n + Number(l.remaining), 0) - Number(account.debt ?? 0);
}

/** The ceiling in force (Admin → Credit), or the default while none is readable. */
export async function ceilingOf(supabase: Supabase): Promise<number> {
  const { data, error } = await supabase.rpc("max_job_credits");
  const c = Math.floor(Number(data));
  return !error && Number.isFinite(c) && c >= 1 ? c : DEFAULT_JOB_CEILING;
}

export async function jobCreditFor(supabase: Supabase, userId: string, balance?: number): Promise<JobCredit> {
  const [b, ceiling] = await Promise.all([balance === undefined ? freeCreditOf(supabase, userId) : Promise.resolve(balance), ceilingOf(supabase)]);
  const limit = jobLimit(ceiling, b);
  return { balance: b, limit, line: limit === null ? `The assistant needs at least ${MIN_JOB_CREDITS} credits free to start, and you have ${Math.max(0, Math.floor(b))}.` : jobCostLine(limit) };
}
