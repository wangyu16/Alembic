"use server";

import type { DigestQuestion } from "@alembic/package-ops";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { can, genericAnswer, rendersGeneric, type Role } from "@alembic/package-contract";
import { MAX_STATUS_PATHS, parseCourseOp, relicenceCheck } from "@alembic/package-ops";
import { normalizePath } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { queueCourseOp } from "@/lib/course-op";
import { directDb } from "@/lib/db";
import { digestAnswersFrom, keptOpenLine, needChoiceLine, needWordsLine, recordDigestAnswers } from "@/lib/digest-answers";

/** Answer an item through needs_you_answer (the role checks live there). */
export async function answerItemAction(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const packageId = String(formData.get("packageId") ?? "");
  const id = String(formData.get("id") ?? "");
  // The kind comes from the item itself, never from the form.
  const { data: item } = await supabase.from("needs_you").select("kind, payload").eq("id", id).eq("package_id", packageId).maybeSingle();
  const kind = item?.kind as string | undefined;
  const payload = (item as { payload?: { v?: unknown; choices?: unknown } | null } | null)?.payload ?? null;
  // A kind this build doesn't know (or a newer payload): the generic card's {choice}, one of the item's own choices,
  // checked here and again in needs_you_answer. Never dropped silently: a refusal says why (extension-seams-v3 §1).
  if (kind && rendersGeneric(kind, payload)) {
    const back = (m: string) => redirect(`/workspace/${packageId}/needs-you?m=${encodeURIComponent(m)}`);
    const generic = genericAnswer(payload, String(formData.get("choice") ?? ""));
    if (!generic) return back("That answer isn't one of the choices.");
    const { error } = await supabase.rpc("needs_you_answer", { p_id: id, p_answer: generic });
    if (error) return back(error.message.slice(0, 200));
    revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
    return;
  }
  let answer: Record<string, unknown>;
  if (kind === "question") {
    const text = String(formData.get("text") ?? "").trim().slice(0, 2000);
    if (!text) return;
    answer = { text };
  } else if (kind === "to-confirm") {
    answer = { decision: "confirmed" };
  } else if (kind === "update" || kind === "suggestion") {
    answer = { decision: "dismissed" };
  } else if (kind === "both-changed") {
    answer = { decision: "seen" }; // both versions are already kept; "Restore the chapter" has its own action
  } else if (kind === "review") {
    answer = { decision: "checked" }; // "I checked it": the pages that came back late were looked at (cleanup K2)
  } else if (kind === "edited-elsewhere") {
    answer = { decision: "kept" }; // "Keep it as it is": the change made outside Alembic stays (cleanup K3)
  } else {
    return; // decided elsewhere (approvals, conflicts…), not from this page
  }
  await supabase.rpc("needs_you_answer", { p_id: id, p_answer: answer });
  revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
}

/**
 * "Restore the chapter" on a both-changed item (contract v3 §13.4): the operation comes from the item the
 * platform raised, never from the form; the person's right is checked here and again when it runs.
 */
export async function restoreChapterFromItemAction(packageId: string, id: string): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!can((role ?? "none") as Role, "edit.course-files")) return;
  // Still open: a stale page can't restore after someone chose to leave it removed (audit r3 LOW-1).
  const { data: item } = await supabase.from("needs_you").select("kind, payload").eq("id", id).eq("package_id", packageId).in("state", ["waiting", "shown"]).maybeSingle();
  const action = (item?.payload as { action?: unknown } | null)?.action;
  const op = item?.kind === "both-changed" ? parseCourseOp(action) : null;
  if (!op || op.op !== "restoreChapter") return;
  // Queue under a key from the item, then answer: two clicks are one restore (round 1 M2), and a failed queue
  // leaves the item open to try again (round 2 L5). Only the first person's row is accepted for that key.
  try {
    if (!(await queueCourseOp(packageId, user.id, op, "restoreChapter", `item-${id}`))) return;
  } catch {
    return; // e.g. the same key queued by the other decider: their restore stands
  }
  await supabase.rpc("needs_you_answer", { p_id: id, p_answer: { decision: "restored" } });
  revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
}

/**
 * Answers to the assistant's question digest (agent-runtime §14.1, §22): only a person it is addressed to answers;
 * each question on its own (a chosen answer one of its choices; the person's own words where the question asks for
 * them), and the digest stays open until every question has an answer. "Accept all suggested" takes each suggestion
 * (with its suggested words where words are needed). A question answered keeps its first answer. Alembic acts on
 * none of it: the assistant reads the answers, with who gave them, when it catches up.
 */
export async function answerDigestAction(formData: FormData): Promise<string | undefined> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const packageId = String(formData.get("packageId") ?? "");
  const id = String(formData.get("id") ?? "");
  const { data: item } = await supabase.from("needs_you").select("kind, origin, payload, addressed_to").eq("id", id).eq("package_id", packageId).in("state", ["waiting", "shown"]).maybeSingle();
  const payload = item?.payload as { digest?: boolean; questions?: DigestQuestion[] } | null;
  if (item?.kind !== "question" || item.origin !== "agent" || !payload?.digest || !(item.addressed_to as string[]).includes(user.id)) return;
  const acceptAll = formData.get("acceptAll") === "1";
  const { answers, needWords, needChoice, keptOpen } = digestAnswersFrom(payload.questions ?? [], formData, { userId: user.id, at: new Date().toISOString(), acceptAll });
  const sent = Object.keys(answers).length;
  // Each kind of answer not taken is said, never dropped (needWords: G9 critic 4; needChoice: a grouped question's
  // exceptions without an answer for all, family FC-16 v1 §3; keptOpen: a grouped question with an exception set,
  // left open by "Accept all suggested", audit 2026-11-19 L-3). The others sent are said once, by the first line.
  const lines = [[needWords.length, needWordsLine], [needChoice.length, needChoiceLine], [keptOpen.length, keptOpenLine]] as const;
  const first = lines.findIndex(([n]) => n > 0);
  const said = lines.map(([n, f], k) => f(n, k === first ? sent : 0)).filter(Boolean).join(" ") || undefined;
  if (!Object.keys(answers).length) return said;
  const sql = directDb();
  if (!sql) return said;
  await recordDigestAnswers(sql, { id, packageId, userId: user.id, answers });
  revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
  return said;
}

/**
 * The assistant's proposed course change (§11.2): approving queues it as the approver's own operation, so the usual
 * check runs again when it is applied; the licence is the owner's only. Declining closes the item.
 */
export async function decideProposalAction(packageId: string, id: string, approve: boolean): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  const { data: item } = await supabase.from("needs_you").select("kind, payload, addressed_to").eq("id", id).eq("package_id", packageId).in("state", ["waiting", "shown"]).maybeSingle();
  const payload = item?.payload as { from?: string; action?: unknown } | null;
  const op = item?.kind === "approve" && payload?.from === "assistant" ? parseCourseOp(payload.action) : null;
  // A course's themes and front page are chosen in Course options, never from a proposal (the assistant's hand-in refuses them too).
  if (!op || op.op === "applyTheme" || op.op === "setFrontPage") return;
  // Only the people it was addressed to decide it (C4 attack round A L7).
  const to = (item?.addressed_to ?? []) as string[];
  if (to.length && !to.includes(user.id)) return;
  const may = op.op === "setLicense" ? can((role ?? "none") as Role, "license.change") : can((role ?? "none") as Role, "edit.course-files");
  if (!may) return;
  // A course adapted from another keeps a licence the original's allows (adapt-suggest-update-v3 §4, canAdapt).
  if (approve && op.op === "setLicense") {
    // Against the licence it was adapted under and the original's now (audit r2 M-C: fail-closed).
    const { rows } = (await directDb()?.query<{ a: string; l: string }>(`select adopted_licence as a, licence as l from public.course_upstreams where package_id = $1`, [packageId])) ?? { rows: [] };
    const check = rows[0] ? [rows[0].a, rows[0].l].map((x) => relicenceCheck(x, op.license)).find((c) => !c.ok) ?? null : null;
    // Said, not silently dropped (audit r1 L7); the committer checks it again when it is applied.
    if (check && !check.ok) redirect(`/workspace/${packageId}/needs-you?m=${encodeURIComponent(check.reason)}`);
  }
  // Answer first: the item's own lock decides between an Approve and a Decline at the same moment (attack round B L3);
  // only the answer that won queues the change.
  const { error } = await supabase.rpc("needs_you_answer", { p_id: id, p_answer: { decision: approve ? "approved" : "declined" } });
  if (error) return;
  if (approve) {
    let queued = false;
    try {
      queued = await queueCourseOp(packageId, user.id, op, op.op, `item-${id}`);
    } catch (e) {
      console.error("decideProposal: approved but not queued", (e as Error).message);
    }
    // Not queued: the item opens again, so the approval isn't silently lost (round 2, L2).
    if (!queued) await directDb()?.query(`update public.needs_you set state = 'waiting', answer = null, answered_by = null, answered_at = null where id = $1::uuid and package_id = $2`, [id, packageId]);
  }
  revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
}

/**
 * "Mark them completed" on a course brought in from a computer (design §7.5a): the pages that computer had marked
 * completed, offered as a suggestion when the course arrived and only now applied, by the owner (or deputy). The
 * pages come from the item Alembic raised, never from the form; each is queued as the person's own status change, so
 * the usual check runs again when it is applied.
 */
export async function markBroughtInReadyAction(packageId: string, id: string): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!can((role ?? "none") as Role, "edit.course-files")) return;
  const { data: item } = await supabase.from("needs_you").select("kind, origin, payload").eq("id", id).eq("package_id", packageId).in("state", ["waiting", "shown"]).maybeSingle();
  const payload = item?.payload as { from?: string; paths?: unknown } | null;
  if (item?.kind !== "suggestion" || item.origin !== "platform" || payload?.from !== "bring-in" || !Array.isArray(payload.paths)) return;
  const paths: string[] = [];
  for (const p of payload.paths) { if (typeof p !== "string") continue; try { paths.push(normalizePath(p)); } catch { /* skipped */ } }
  // Queue under keys from the item, then answer: two clicks are one change, and a failed queue leaves the item open.
  try {
    for (let k = 0; k < paths.length; k += MAX_STATUS_PATHS) {
      if (!(await queueCourseOp(packageId, user.id, { op: "setStatus", paths: paths.slice(k, k + MAX_STATUS_PATHS), status: "completed" }, "status:completed", `item-${id}-${k}`))) return;
    }
  } catch {
    return; // the same key queued already by another click: that change stands
  }
  await supabase.rpc("needs_you_answer", { p_id: id, p_answer: { decision: "completed" } });
  revalidatePath(`/workspace/${packageId}`, "layout"); // the list and the bar's count (G9)
  revalidatePath(`/workspace/${packageId}/course`);
}
