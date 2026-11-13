import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import Anthropic from "@anthropic-ai/sdk";
import {
  quickAskBody,
  quickAskMaxTokens,
  quickAskModel,
  quickAskWorstMs,
  quickAskWorstUsd,
  QUICK_ASK_ACTION_MS,
  type AIProvider,
  type GenerateOptions,
  type GenerateResult,
} from "@alembic/ai-assist";
import { mintGatewayKey } from "@alembic/package-ops";
import { can } from "./entitlements";
import { directDb } from "./db";
import { callTracker } from "./try/calls";

/**
 * Workspace AI actions ("quick asks") on the credit ledger (ledger-v3 §4, §11).
 *
 * Every model call is one quick ask: a `quick-ask` job paid by the person who
 * asked, a hold of the call's worst case (`quick_ask_start`, migration 0093),
 * a per-job gateway key for that one model, the call through Alembic's
 * metered gateway (which charges the real cost to the hold), then
 * `quick_ask_finish`: released at once when the call came back normally,
 * otherwise after the settle delay (the try-mode rule, L.26).
 *
 * Fails closed (L.16): no ledger, no gateway, no price, no credit or a
 * balance owed → no key and no call. The old governor's rate limit and token
 * budget (which failed open) are gone; the ledger bounds what anyone spends.
 * Prompts and answers are never stored.
 */

/** Where a person adds credit (one click from any "out of credit" message). */
export const CREDIT_HREF = "/workspace/credit";

/** An error whose message is written for the person who asked: callers show it as it is. */
export class AIPlainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIPlainError";
  }
}

/** The asker can't pay for this ask: the message comes with a link to their Credit page. */
export class AICreditError extends AIPlainError {
  readonly creditHref = CREDIT_HREF;
}

export class NotEnoughCreditError extends AICreditError {
  constructor() {
    super("You're out of AI credit. Add credit to keep asking.");
    this.name = "NotEnoughCreditError";
  }
}

export class BalanceOwedError extends AICreditError {
  constructor() {
    super("Your account has a balance owed. Add credit to keep asking.");
    this.name = "BalanceOwedError";
  }
}

/** The ask can't finish within one action's time, or its answer was cut off at max_tokens (§11.6). */
export class AITooLongError extends AIPlainError {
  constructor() {
    super("That request was too long for one ask. Try a smaller selection.");
    this.name = "AITooLongError";
  }
}

/** The person already has the most asks running at once (L.33). */
export class AITooManyAsksError extends AIPlainError {
  constructor() {
    super("You have several AI asks running. Wait for them to finish, then ask again.");
    this.name = "AITooManyAsksError";
  }
}

export class AINotConfiguredError extends AIPlainError {
  constructor() {
    super("The AI assistant isn't available on this site right now.");
    this.name = "AINotConfiguredError";
  }
}

export class AINotEntitledError extends AIPlainError {
  constructor() {
    super("AI assist isn't available on your account.");
    this.name = "AINotEntitledError";
  }
}

/**
 * The AI assistant is off until an admin approves the account
 * (docs/specs/user-governance.md). Distinct from AINotEntitledError so the UI
 * can offer "Request access" rather than a dead end.
 */
export class AINotApprovedError extends AIPlainError {
  constructor() {
    super("The AI assistant hasn't been approved for your account yet.");
    this.name = "AINotApprovedError";
  }
}

/** A refusal from the ledger's own words (ledger_hold, quick_ask_start) the person can act on, else null. */
function startError(message: string): AIPlainError | null {
  if (/Not enough credit/i.test(message)) return new NotEnoughCreditError();
  if (/outstanding balance/i.test(message)) return new BalanceOwedError();
  if (/Too many quick asks running/i.test(message)) return new AITooManyAsksError();
  return null;
}

class LedgerProvider implements AIProvider {
  readonly name = "gateway";
  /** All of this action's asks end by then (§11.6, L.34): one budget across its calls, inside the page's 300 s. */
  private readonly deadline = Date.now() + QUICK_ASK_ACTION_MS;
  constructor(
    private readonly supabase: SupabaseClient,
    private readonly ctx: { userId: string; packageId: string; kind: string },
  ) {}

  async generateText(options: GenerateOptions): Promise<GenerateResult> {
    // Account approval (user-governance §2.3): fail closed.
    const { data: approved, error: approvalError } = await this.supabase.rpc("can_use_ai");
    if (approvalError) {
      console.error(`[ai] approval check failed, DENYING request: ${approvalError.message}`);
      throw new AINotApprovedError();
    }
    if (approved !== true) throw new AINotApprovedError();

    const sql = directDb();
    const gateway = process.env["TRY_GATEWAY_URL"];
    if (!sql || !gateway) throw new AINotConfiguredError();

    const model = quickAskModel(this.ctx.kind);
    const body = quickAskBody(model, quickAskMaxTokens(this.ctx.kind, options.maxOutputTokens), options);

    // An ask that might not finish in the time left is refused before anything is held (L.34): a call cut off by the
    // page's limit would still be charged at the gateway, and asking again would be charged again.
    const left = this.deadline - Date.now();
    if (quickAskWorstMs(body) > left) throw new AITooLongError();

    // The hold first: refused → no key, no call (L.31). The payer is the session's user, never the request's (L.11).
    let job: string;
    try {
      const { rows } = await sql.query<{ job: string }>(
        `select job::text from public.quick_ask_start($1::uuid, $2, $3::numeric)`,
        [this.ctx.userId, this.ctx.packageId, quickAskWorstUsd(body).toFixed(10)],
      );
      job = rows[0]!.job;
    } catch (e) {
      const msg = (e as Error).message;
      const plain = startError(msg);
      if (plain) throw plain;
      console.error(`[ai] quick ask not started: ${msg}`);
      throw new AINotConfiguredError();
    }

    const calls = callTracker();
    let settled = false;
    const cutOff = new AbortController();
    const timer = setTimeout(() => cutOff.abort(), Math.max(1, this.deadline - Date.now()));
    try {
      const key = await mintGatewayKey(sql, job, [model], 15);
      // No retries: one key, one job, one call (a retry would be a second call on a hold sized for one).
      // Streamed (L.34): the gateway charges a streamed call before it ends the stream, so a stream read to its end is
      // charged. The guard spans the whole stream, so the settle rule sees the call end, not just its headers. The
      // deadline is what is left of the action's time; a call cut off by it keeps the settle delay.
      const client = new Anthropic({ apiKey: key, baseURL: gateway.replace(/\/$/, ""), maxRetries: 0, timeout: left, fetch: calls.fetch });
      const m = await calls.guard(() => client.messages.stream(body, { signal: cutOff.signal }).finalMessage());
      settled = calls.clean();
      const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
      // Usage row for /admin (who, what kind, which model, how many tokens; no prompt or answer). Best-effort.
      const { error: logError } = await this.supabase.from("ai_invocations").insert({
        user_id: this.ctx.userId,
        package_id: this.ctx.packageId,
        kind: this.ctx.kind,
        provider: "gateway",
        model: m.model,
        prompt: null,
        output: null,
        input_tokens: m.usage.input_tokens,
        output_tokens: m.usage.output_tokens,
      });
      if (logError) console.error(`[ai] usage log insert failed: ${logError.message}`);
      // Cut off at max_tokens: a partial answer is no answer (L.35). Charged and released like any finished call.
      if (m.stop_reason === "max_tokens") throw new AITooLongError();
      return { text, model: m.model, usage: { inputTokens: m.usage.input_tokens, outputTokens: m.usage.output_tokens } };
    } finally {
      clearTimeout(timer);
      // Released at once when the call came back normally; otherwise after the settle delay (or the orphan sweep).
      await sql.query(`select public.quick_ask_finish($1::uuid, $2)`, [job, settled])
        .catch((e) => console.error(`[ai] quick_ask_finish: ${(e as Error).message}`));
    }
  }
}

/** Build the AI provider for one workspace action: each of its calls is a quick ask paid by `ctx.userId`. */
export function governedProvider(
  supabase: SupabaseClient,
  ctx: { userId: string; packageId: string; kind: string },
): AIProvider {
  // The `ai` entitlement at the single seam (G8). A userId means an authenticated identity.
  if (!can({ kind: "user", userId: ctx.userId }, "ai")) {
    throw new AINotEntitledError();
  }
  return new LedgerProvider(supabase, ctx);
}
