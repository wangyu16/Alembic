"use server";
/**
 * Course sharing (design §6.6, §8.6 #28–30): taking or keeping the original's updates, suggesting changes back, and
 * deciding suggestions received. The person is the signed-in user; every right is checked again by the database
 * functions (migration 0079) and the queue.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { taskSize } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { addOriginalChapter, acceptSuggestion, combineWithAssistant, declineSuggestion, keepMine, muteSuggestions, sendSuggestion, takeUpdates, withdrawSuggestion, type Decision } from "@/lib/upstream";
import { checkUserRateLimit } from "@/lib/rate-limit-server";

async function signedIn(): Promise<string> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  return user!.id;
}

const back = (to: string, d: Decision, hash = "", keep: Record<string, string> = {}): never => {
  revalidatePath(to);
  revalidatePath(to.replace(/\/[^/]+$/, "/needs-you"));
  // Shown in the section acted in (`at`), where the page lands (blind round 4 LOW: Keep mine said nothing visible).
  const q = new URLSearchParams({ m: d.message, ...(hash ? { at: hash.slice(1) } : {}), ...keep });
  redirect(`${to}?${q}${hash}`);
};

const keysOf = (form: FormData) => form.getAll("key").map(String).filter((k) => /^(uid|path|new):.{1,1100}$/.test(k)).slice(0, 200);

/** Update available: Take, Keep mine, or Let the assistant combine, for the ticked files. */
export async function decideUpdateAction(packageId: string, what: "take" | "keep" | "assistant", form: FormData): Promise<void> {
  const actor = await signedIn();
  const to = `/workspace/${packageId}/sharing`;
  const keys = keysOf(form);
  // One size table; an unknown size is an error, never the smallest (extension-seams-v3 §2).
  const hold = (size: string) => { const s = taskSize(size); if (!s) throw new Error(`unknown task size: ${size}`); return s.hold; };
  // Per-page choices where both changed the same passage (`c:<key>`), and the page version they were made on (`v:<key>`).
  const choices: Record<string, "ours" | "theirs"> = {};
  const previewed: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  // The original's version each listed update showed (`u:<key>`, audit round 6 H): Keep mine declines only that.
  const shown: Record<string, string> = {};
  for (const [k, v] of form.entries()) {
    if (k.startsWith("u:") && typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v)) shown[k.slice(2)] = v;
    if (k.startsWith("c:") && (v === "ours" || v === "theirs")) choices[k.slice(2)] = v;
    if (k.startsWith("v:") && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) previewed[k.slice(2)] = v;
    // The exact text each previewed option would write (`h:ours:<key>`, `h:theirs:<key>`, audit round 5 B1).
    if (k.startsWith("h:") && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) hashes[k.slice(2)] = v;
  }
  const d = what === "take" ? await takeUpdates(packageId, actor, keys, choices, previewed, hashes, shown)
    : what === "keep" ? await keepMine(packageId, actor, keys, shown)
    : what === "assistant" ? await combineWithAssistant(packageId, actor, keys, hold)
    : { ok: false as const, message: "Choose what to do with the updates." };
  back(to, d, "#updates");
}

/** A chapter the original added, with its pages, in one click (blind round 3 P3). */
export async function addChapterAction(packageId: string, slug: string): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/sharing`, await addOriginalChapter(packageId, actor, slug), "#updates");
}

/** Suggest back to the original: the ticked changed documents, with a note; confirmed on the form. */
export async function sendSuggestionAction(packageId: string, form: FormData): Promise<void> {
  const actor = await signedIn();
  const to = `/workspace/${packageId}/sharing`;
  // A refusal keeps what was typed and ticked (blind round A LOW): the form opens again with them.
  const note = String(form.get("note") ?? "").slice(0, 2000);
  const keep = (d: Decision): Record<string, string> => (d.ok ? {} : { suggest: "1", note, keys: keysOf(form).join("\n") });
  const refuse = (message: string) => back(to, { ok: false, message }, "#suggest", keep({ ok: false, message }));
  if (form.get("confirm") !== "on") refuse("Tick the box to confirm what the original's owner will see.");
  const gate = await checkUserRateLimit("suggest", actor);
  if (!gate.ok) refuse(`You've sent several suggestions just now. Please try again in ${Math.ceil(gate.retryAfterSeconds / 60)} minutes.`);
  const d = await sendSuggestion(packageId, actor, keysOf(form), note);
  back(to, d, "#suggest", keep(d));
}

export async function withdrawSuggestionAction(packageId: string, id: string): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/sharing`, await withdrawSuggestion(actor, id), "#sent");
}

export async function acceptSuggestionAction(packageId: string, id: string, choice: "ours" | "theirs" | "none" | "pages", form?: FormData): Promise<void> {
  const actor = await signedIn();
  // "pages": a choice per page from the form (`c:<path>` → ours | theirs).
  let byPage: Record<string, "ours" | "theirs"> | undefined;
  // The page version each choice was made on (`v:<path>`, audit round 4 A2).
  const previewed: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  if (form) {
    for (const [k, v] of form.entries()) {
      if (k.startsWith("c:") && (v === "ours" || v === "theirs") && choice === "pages") (byPage ??= {})[k.slice(2)] = v;
      if (k.startsWith("v:") && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) previewed[k.slice(2)] = v;
      if (k.startsWith("h:") && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) hashes[k.slice(2)] = v;
    }
  }
  back(`/workspace/${packageId}/suggestions`, await acceptSuggestion(packageId, actor, id, byPage ?? (choice === "ours" || choice === "theirs" ? choice : undefined), previewed, hashes));
}

export async function declineSuggestionAction(packageId: string, id: string, form: FormData): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/suggestions`, await declineSuggestion(packageId, actor, id, String(form.get("note") ?? "")));
}

export async function muteAction(packageId: string, userId: string, on: boolean): Promise<void> {
  const actor = await signedIn();
  back(`/workspace/${packageId}/suggestions`, await muteSuggestions(packageId, actor, userId, on));
}
