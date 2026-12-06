"use server";

import { redirect } from "next/navigation";
import {
  conceptMapPath,
  objectivesPath,
  ConceptMapSchema,
  ObjectivesSchema,
  type Concept,
  type Objective,
} from "@alembic/package-contract";
import {
  loadConceptMap,
  loadObjectives,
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

export interface PlanningData {
  concepts: Concept[];
  objectives: Objective[];
}

export interface PlanningResult {
  ok: boolean;
  data?: PlanningData;
  error?: string;
}

/** Load the course-level concept map + objectives (the hidden planning layer). */
export async function loadPlanningAction(packageId: string): Promise<PlanningResult> {
  const { supabase } = await requireUser();
  const store = new SupabaseSandboxStore(supabase);
  try {
    const { concepts } = await loadConceptMap(store, packageId, "course");
    const { objectives } = await loadObjectives(store, packageId, "course");
    return { ok: true, data: { concepts, objectives } };
  } catch {
    return { ok: false, error: "Couldn't load the concept map." };
  }
}

/**
 * Save the course-level concept map + objectives through the ONE validated
 * write path (`writeThrough`): for a published package the two files reach the
 * public repo BEFORE the projection is touched, so a failed commit leaves
 * nothing changed anywhere; for a trial package the store is the truth and the
 * DB write is all there is. (They live in the public repo and are adaptable,
 * but are not rendered on the student site.)
 */
export async function savePlanningAction(
  packageId: string,
  data: PlanningData,
): Promise<PlanningResult> {
  const { supabase, user } = await requireUser();
  const store = new SupabaseSandboxStore(supabase);
  try {
    // Zod-validated before any IO; an invalid map throws and writes nothing.
    const conceptMap = ConceptMapSchema.parse({
      scope: "course" as const,
      concepts: data.concepts,
    });
    const objectives = ObjectivesSchema.parse({
      scope: "course" as const,
      objectives: data.objectives,
    });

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
            path: conceptMapPath("course"),
            content: JSON.stringify(conceptMap, null, 2),
          },
          {
            repo: "public",
            path: objectivesPath("course"),
            content: JSON.stringify(objectives, null, 2),
          },
        ],
        summary: "Update concept map & objectives (Alembic)",
      },
    );
    return { ok: true, data: { concepts: conceptMap.concepts, objectives: objectives.objectives } };
  } catch (e) {
    if (e instanceof CommitFailedError || e instanceof CommitUnavailableError) {
      return { ok: false, error: e.message };
    }
    return { ok: false, error: "Couldn't save the concept map. Check the entries and try again." };
  }
}
