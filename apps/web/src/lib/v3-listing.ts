import type { SupabaseClient } from "@supabase/supabase-js";

/** What the old "List publicly" step answers for a v3 course (discover-v3 §3; audit r1 L6). */
export const V3_LISTED_BY_PUBLISH =
  "This course is listed on Discover when you publish it with an open licence; there is no separate listing step.";

/**
 * Whether a course is a v3 course (its settings say schemaVersion 3). The old listing step refuses one: a consent
 * row must never be written for it. A read error counts as v3 (refuse, never list by mistake).
 */
export async function isV3Course(supabase: Pick<SupabaseClient, "from">, packageId: string): Promise<boolean> {
  const { data, error } = await supabase.from("packages").select("manifest").eq("id", packageId).maybeSingle();
  if (error) return true;
  const m = (data as { manifest?: unknown } | null)?.manifest;
  return !!m && typeof m === "object" && (m as { schemaVersion?: unknown }).schemaVersion === 3;
}
