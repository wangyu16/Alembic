"use server";
/**
 * Course sharing (design §6.6, §8.6 #28–30): taking or keeping the original's updates, suggesting changes back, and
 * deciding suggestions received. The person is the signed-in user; every right is checked again by the database
 * functions (migration 0079) and the queue.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { acceptSuggestion, combineWithAssistant, declineSuggestion, keepMine, muteSuggestions, sendSuggestion, takeUpdates, withdrawSuggestion, type Decision } from "@/lib/upstream";
import { JOB_SIZES } from "../assistant/sizes";
import { checkUserRateLimit } from "@/lib/rate-limit-server";

async function signedIn(): Promise<string> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  return user!.id;
}

const back = (to: string, d: Decision, hash = ""): never => {
  revalidatePath(to);
  revalidatePath(to.replace(/\/[^/]+$/, "/needs-you"));
  redirect(`${to}?m=${encodeURIComponent(d.message)}${hash}`);
};

const keysOf = (form: FormData) => form.getAll("key").map(String).filter((k) => /^(uid|path):.{1,1100}$/.test(k)).slice(0, 200);

/** Update available: Take, Keep mine, or Let the assistant combine, for the ticked files. */
export async function decideUpdateAction(packageId: string, what: "take" | "keep" | "assistant", form: FormData): Promise<void> {
  const actor = await signedIn();
  const to = `/workspace/${packageId}/sharing`;
  const keys = keysOf(form);
  const hold = (size: string) => JOB_SIZES.find((s) => s.id === size)?.hold ?? JOB_SIZES[0].hold;
  const d = what === "take" ? await takeUpdates(packageId, actor, keys)
    : what === "keep" ? await keepMine(packageId, actor, keys)
    : what === "assistant" ? await combineWithAssistant(packageId, actor, keys, hold)
    : { ok: false as const, message: "Choose what to do with the updates." };
  back(to, d, "#updates");
}

/** Suggest back to the original: the ticked changed documents, with a note; confirmed on the form. */
export async function sendSuggestionAction(packageId: string, form: FormData): Promise<void> {
  const actor = await signedIn();
  const to = `/workspace/${packageId}/sharing`;
  if (form.get("confirm") !== "on") back(to, { ok: false, message: "Tick the box to confirm what the original's owner will see." }, "#suggest");
  const gate = await checkUserRateLimit("suggest", actor);
  if (!gate.ok) back(to, { ok: false, message: `You've sent several suggestions just now. Please try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minutes.` }, "#suggest");
  back(to, await sendSuggestion(packageId, actor, keysOf(form), String(form.get("note") ?? "")), "#suggest");
}

export async function withdrawSuggestionAction(packageId: string, id: string): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/sharing`, await withdrawSuggestion(actor, id), "#sent");
}

export async function acceptSuggestionAction(packageId: string, id: string): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/suggestions`, await acceptSuggestion(packageId, actor, id));
}

export async function declineSuggestionAction(packageId: string, id: string, form: FormData): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/suggestions`, await declineSuggestion(packageId, actor, id, String(form.get("note") ?? "")));
}

export async function muteAction(packageId: string, userId: string, on: boolean): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/suggestions`, await muteSuggestions(packageId, actor, userId, on));
}
