"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  newQuestionTemplateId,
  questionTemplatePath,
  QuestionTemplateSchema,
  type Difficulty,
  type QuestionTemplate,
} from "@alembic/package-contract";
import {
  listQuestionItems,
  listQuestionTemplates,
  writeThrough,
  CommitFailedError,
  CommitUnavailableError,
} from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SupabaseSandboxStore } from "@/lib/sandbox-store";
import { committerFor } from "@/lib/committer";

async function requireUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  return { supabase, user };
}

export interface AssessmentActionResult {
  ok: boolean;
  error?: string;
  queued?: number;
}

/**
 * Create/replace a question TEMPLATE (the instructor's design — public-safe,
 * no answers). Saved directly (the educator's own authoring input, like the
 * planning layer) and synced to the public repo.
 */
export async function saveTemplateAction(
  packageId: string,
  fields: {
    prompt: string;
    difficulty: Difficulty;
    context?: string;
    conceptIds?: string[];
    objectiveIds?: string[];
    misconceptionTargets?: string[];
  },
): Promise<AssessmentActionResult> {
  const { supabase, user } = await requireUser();
  if (!fields.prompt.trim()) return { ok: false, error: "Describe what the template should ask." };
  const store = new SupabaseSandboxStore(supabase);
  try {
    const template: QuestionTemplate = {
      id: newQuestionTemplateId(),
      prompt: fields.prompt.trim(),
      context: fields.context?.trim() ?? "",
      conceptIds: fields.conceptIds ?? [],
      objectiveIds: fields.objectiveIds ?? [],
      difficulty: fields.difficulty,
      representations: [],
      parameters: [],
      misconceptionTargets: fields.misconceptionTargets ?? [],
    };
    // Schema-validated before any IO — a malformed template is rejected, never
    // repaired, and nothing is written anywhere.
    const parsed = QuestionTemplateSchema.parse(template);

    const resolved = await committerFor(supabase, store, user.id, packageId);
    if (resolved.kind === "unavailable") {
      return { ok: false, error: resolved.reason };
    }
    await writeThrough(
      store,
      resolved.kind === "github" ? resolved.committer : null,
      packageId,
      {
        changes: [
          {
            repo: "public",
            path: questionTemplatePath(parsed.id),
            content: JSON.stringify(parsed, null, 2),
          },
        ],
        summary: "Add question template (Alembic)",
      },
    );
    revalidatePath(`/workspace/${packageId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof CommitFailedError || e instanceof CommitUnavailableError) {
      return { ok: false, error: e.message };
    }
    return { ok: false, error: "Couldn't save the template. Please try again." };
  }
}

export interface AssessmentSummary {
  templates: { id: string; prompt: string; difficulty: Difficulty }[];
  itemCount: number;
}

/** Templates + accepted-item count for the Assessments panel. */
export async function listAssessmentsAction(packageId: string): Promise<AssessmentSummary> {
  const { supabase } = await requireUser();
  const store = new SupabaseSandboxStore(supabase);
  try {
    const templates = await listQuestionTemplates(store, packageId);
    const items = await listQuestionItems(store, packageId);
    return {
      templates: templates.map((t) => ({ id: t.id, prompt: t.prompt, difficulty: t.difficulty })),
      itemCount: items.length,
    };
  } catch {
    return { templates: [], itemCount: 0 };
  }
}
