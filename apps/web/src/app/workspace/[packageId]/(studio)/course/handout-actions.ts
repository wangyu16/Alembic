"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { takeBack } from "@/lib/handout";

/**
 * Take it back without the computer (design §7.5 b): the owner ends the hand-out (also while it is being brought back:
 * that return stops); the assistant goes on. Answers with what happened, said on the page at once.
 */
export async function takeBackAction(packageId: string): Promise<{ ok: boolean; message: string }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/course`)}`);
  // A banned or suspended account changes nothing (as the routes ask; a check that can't be made refuses).
  const { data: active, error } = await supabase.rpc("is_active_user");
  if (error || active !== true) return { ok: false, message: error ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." };
  const r = await takeBack(packageId, user!.id);
  revalidatePath(`/workspace/${packageId}`, "layout");
  if (!r.ok) return { ok: false, message: r.message };
  return {
    ok: true,
    message: r.stopped
      ? "Taken back. Bringing it back was stopped; what had already come in stays. The course stays as it is here."
      : "Taken back. The course stays as it is here. If you bring that folder back later, only its page changes come in.",
  };
}
