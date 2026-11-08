"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { takeBack } from "@/lib/handout";

/** Take it back without the computer (design §7.5 b): the owner ends the hand-out; the assistant goes on. */
export async function takeBackAction(packageId: string): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/course`)}`);
  // A banned or suspended account changes nothing (as the routes ask; a check that can't be made refuses).
  const { data: active, error } = await supabase.rpc("is_active_user");
  if (error || active !== true) redirect(`/workspace/${packageId}/course?m=${encodeURIComponent(error ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed.")}`);
  const r = await takeBack(packageId, user!.id);
  revalidatePath(`/workspace/${packageId}`, "layout");
  const msg = r.ok ? "The course is back in Alembic. If you bring that folder back later, only its page changes come in." : r.message;
  redirect(`/workspace/${packageId}/course?m=${encodeURIComponent(msg)}`);
}
