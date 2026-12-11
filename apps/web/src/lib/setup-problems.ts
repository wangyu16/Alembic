import "server-only";
/**
 * Setup problems on Alembic's side (migration 0100; G9 critic 3), shown red on the operator's health page, which
 * emails the operators: raised when a course couldn't be made because its template can't be reached, and by the
 * template check (at start, every few hours, and when the health page is opened); resolved when the check passes or
 * a course is made. Never breaks a teacher's workflow: a failure here is only logged.
 */
import { publicTemplateState, type TemplateState } from "@alembic/github-bridge";
import { githubConfig } from "@/lib/github";
import { createServiceClient } from "@/lib/supabase/service";

export type SetupProblemKind = "course_template" | "publish_template";

export async function recordSetupProblem(kind: SetupProblemKind, detail: string): Promise<void> {
  console.error(`setup problem (${kind}): ${detail}`);
  try {
    const admin = createServiceClient();
    const r = await admin?.rpc("setup_problem_record", { p_kind: kind, p_detail: detail.slice(0, 500) });
    if (r?.error) console.error("recordSetupProblem:", r.error.message);
  } catch (e) {
    console.error("recordSetupProblem:", (e as Error).message);
  }
}

export async function resolveSetupProblem(kind: SetupProblemKind): Promise<void> {
  try {
    const admin = createServiceClient();
    const r = await admin?.rpc("setup_problem_resolve", { p_kind: kind });
    if (r?.error) console.error("resolveSetupProblem:", r.error.message);
    else if (r?.data === true) console.log(`setup problem (${kind}): found fixed`);
  } catch (e) {
    console.error("resolveSetupProblem:", (e as Error).message);
  }
}

const WORDS: Record<Exclude<TemplateState, "ok">, string> = {
  "not-public": "isn't public (or doesn't exist): make it public",
  "not-template": "is public but not marked as a template repository: tick Template repository in its settings",
};

/**
 * How often /api/health (an outside uptime checker's, every minute or so) checks: the first call after the server
 * starts, then every few hours. The operator's health page checks at most once a minute (GitHub limits anonymous
 * requests to 60 an hour).
 */
export const TEMPLATE_CHECK_EVERY_MS = 6 * 60 * 60_000;
export const TEMPLATE_CHECK_MIN_GAP_MS = 60_000;
let lastAt = 0;
let running: Promise<unknown> | null = null;

/** Forget when the last check ran (tests). */
export function forgetTemplateCheck(): void {
  lastAt = 0;
  running = null;
}

/**
 * Check the configured template repositories (public, marked as template) and raise or resolve their problems.
 * GitHub not answering leaves things as they are. Returns what was found (null: skipped or not configured).
 */
export async function checkTemplates(opts: { now?: number; minGapMs?: number } = {}): Promise<Array<{ kind: SetupProblemKind; state: TemplateState | "unknown" }> | null> {
  const cfg = githubConfig();
  if (!cfg) return null;
  const now = opts.now ?? Date.now();
  if (running || (lastAt && now - lastAt < (opts.minGapMs ?? TEMPLATE_CHECK_MIN_GAP_MS))) return null;
  lastAt = now;
  const p = checkAll(cfg);
  running = p;
  try { return await p; } finally { running = null; }
}

async function checkAll(cfg: NonNullable<ReturnType<typeof githubConfig>>): Promise<Array<{ kind: SetupProblemKind; state: TemplateState | "unknown" }>> {
  const out: Array<{ kind: SetupProblemKind; state: TemplateState | "unknown" }> = [];
  for (const [kind, repo] of [["course_template", cfg.privateTemplate], ["publish_template", cfg.publicTemplate]] as const) {
    let state: TemplateState | "unknown";
    try {
      state = await publicTemplateState({ owner: cfg.templateOwner, repo });
    } catch (e) {
      console.warn(`template check (${cfg.templateOwner}/${repo}): GitHub didn't answer: ${(e as Error).message}`);
      state = "unknown";
    }
    if (state === "ok") await resolveSetupProblem(kind);
    else if (state !== "unknown") await recordSetupProblem(kind, `${cfg.templateOwner}/${repo} ${WORDS[state]}`);
    out.push({ kind, state });
  }
  return out;
}
