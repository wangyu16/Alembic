/**
 * The task sizes (docs/specs/v3/extension-seams-v3.md §2): how much an assistant job may use (the hold) and what such
 * a job usually costs (agent-runtime §14.3: the cost is shown first). The hold is the ceiling, not the price: the
 * person pays only what the job uses and the rest comes back. It must exceed one call's worst case at the gateway
 * (§17.4), hence no smaller size. The one table: the type package's tasks (`site-type/schema.ts`), the request form
 * and every job that starts read it. A new size is a new row; an unknown size is refused, never read as another. Pure.
 */
export const TASK_SIZE_IDS = ["small", "chapter", "large"] as const;
export type TaskSize = (typeof TASK_SIZE_IDS)[number];

export interface TaskSizeDef { id: TaskSize; label: string; hint: string; hold: number; usually: string }

export const TASK_SIZES = [
  // Haiku 5.5 by default (owner 2026-11-02): a small change measured at about 1–2 credits. Each hold still covers one
  // Sonnet 5.5 call's worst case (about 20 credits under the gateway's counted bound).
  // An estimate, said as "about" (G9 critic 4: a small change cost 5.6 credits beside "usually 1–5"); the hold is the ceiling.
  { id: "small", label: "A small change", hint: "one page: fix, add or reword something", hold: 40, usually: "about 1–10 credits" },
  { id: "chapter", label: "A chapter", hint: "work across one chapter's documents", hold: 120, usually: "about 5–40 credits" },
  { id: "large", label: "A larger task", hint: "several chapters or a long piece of work", hold: 300, usually: "about 30–150 credits" },
] as const satisfies readonly TaskSizeDef[];

/** The size's row, or null for a size this table doesn't have (callers refuse it). */
export function taskSize(id: unknown): (typeof TASK_SIZES)[number] | null {
  return TASK_SIZES.find((s) => s.id === id) ?? null;
}
