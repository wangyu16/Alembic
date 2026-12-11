/**
 * This semester's form changes that can't be made at once (2026-12-10 live re-check, F1/F3/F4). Pure: the editor's
 * text, typing into it and "may a change be made now" are passed in, so the rules are tested against the page editor's
 * own saving (own-landing.harness) without a browser.
 *
 * Before, a change made while a co-author's newer version was still on its way into the editor was answered "try again
 * in a moment" and kept only in its field; the status then said "Saved to the course", Save now sent nothing, and the
 * change never reached the course. Now:
 *
 * - **Queued, never dropped.** A change that can't be made now (a newer version is being read into the editor, the
 *   editor isn't open yet or takes no typing for a moment) is kept as a pending change, in order, and made as soon as it
 *   can be (`drain`: the newer version is in, so the change goes from it), then saved. A later change of the same field
 *   or entry (`key`) takes the queued one's place. Save now makes the pending changes first (`flush`).
 * - **Said honestly** (`formSaveWords`): never "Saved to the course" while a change is pending or a field holds text not
 *   yet taken; "Waiting to save…" / "Not saved yet" instead.
 * - **The same field changed meanwhile** (F4): the change is not made over the other person's value silently, nor
 *   dropped; it is a `conflict` the person decides (`force`: theirs replaced by mine; or discard), the typed text kept.
 */
import type { SaveStatus } from "@/lib/orz-editor/kit";
import { IN_COURSE } from "@/lib/orz-editor/device-status";
import type { FormEdit } from "./term-form-ops";

export interface FormOp {
  /** The field or entry it changes ("field:when", "cell:3:2"): a later change of it replaces a queued one. */
  key: string;
  /** The change, from the editor's text as it is when it is made (refused as "changed" if its field changed meanwhile). */
  change(text: string): FormEdit;
  /** The same change over whatever the field holds now (the person chose to replace a co-author's value). */
  force?(text: string): FormEdit;
}

export type OpResult =
  /** Made: typed into the page's editor (kept, then saved, as typing is). */
  | { kind: "done" }
  /** Nothing to change. */
  | { kind: "unchanged" }
  /** Not made: the page isn't in the form's shape any more, or the result wouldn't be; or the entry is gone. */
  | { kind: "refused"; why: Exclude<FormEdit, { ok: true }>["why"] }
  /** Its field was changed by someone else meanwhile: the person chooses (`force`), their text kept. */
  | { kind: "conflict" }
  /** Can't be made now: kept, and made as soon as it can be. */
  | { kind: "queued" };

export interface FormQueueDeps {
  /** The editor's text now (null: not open). */
  current(): string | null;
  /** Type a text into the editor (false: it takes no typing now). */
  type(text: string): boolean;
  /** May a change be made now: the editor is open and no newer version of the page is on its way into it. */
  canApply(): boolean;
}

interface Pending { op: FormOp; settle?: (r: OpResult) => void }

export class FormQueue {
  private queue: Pending[] = [];
  constructor(private readonly deps: FormQueueDeps) {}

  /** How many changes wait. */
  get pending(): number { return this.queue.length; }
  /** Is a change of this field or entry waiting? */
  waiting(key: string): boolean { return this.queue.some((q) => q.op.key === key); }

  /**
   * Make a change now, or keep it for later (`queued`): later also when other changes wait, so they are made in order.
   * `settle` hears how a queued change ended once it is made (or refused, or a conflict).
   */
  run(op: FormOp, settle?: (r: OpResult) => void): OpResult {
    if (this.queue.length === 0 && this.deps.canApply()) {
      const r = this.apply(op);
      if (r) return r;
    }
    const at = this.queue.findIndex((q) => q.op.key === op.key);
    const entry: Pending = settle ? { op, settle } : { op };
    if (at >= 0) {
      // The newer change of that field takes the older one's place (its text is the one the person has now).
      this.queue[at] = entry;
    } else this.queue.push(entry);
    return { kind: "queued" };
  }

  /**
   * Make the waiting changes, in order, while they can be made (`anyway`: also while a version is on its way, when the
   * page is being left: better sent from the older text, combined by the course, than lost). The changes made, with how
   * each ended (each one's `settle` told too).
   */
  drain(anyway = false): OpResult[] {
    const out: OpResult[] = [];
    while (this.queue.length && (anyway || this.deps.canApply())) {
      const q = this.queue[0]!;
      const r = this.apply(q.op);
      if (!r) break; // the editor takes no typing now: tried again later
      this.queue.shift();
      out.push(r);
      q.settle?.(r);
    }
    return out;
  }

  /** Drop a waiting change (Discard). */
  drop(key: string): void { this.queue = this.queue.filter((q) => q.op.key !== key); }

  /** Make a change over a co-author's value of its field (the person chose to replace it). */
  replace(op: FormOp, settle?: (r: OpResult) => void): OpResult {
    const forced: FormOp = { key: op.key, change: (t) => (op.force ?? op.change)(t) };
    return this.run(forced, settle);
  }

  /** null: can't be typed now. */
  private apply(op: FormOp): OpResult | null {
    const now = this.deps.current();
    if (now === null) return null;
    const r = op.change(now);
    if (!r.ok) {
      if (r.why === "unchanged") return { kind: "unchanged" };
      if (r.why === "changed" && op.force) return { kind: "conflict" };
      return { kind: "refused", why: r.why };
    }
    return this.deps.type(r.text) ? { kind: "done" } : null;
  }
}

/**
 * Save now's first part (F1): the waiting changes are made, after the newer version is in (waited for at most `waitMs`,
 * ~35 s: a version's read is tried for ~30 s), then anyway (sent from the older text, the course combines it). Returns
 * how the changes made ended; the caller then saves.
 */
export async function flushQueue(q: FormQueue, o: { sleep(ms: number): Promise<void>; now(): number; waitMs: number }): Promise<OpResult[]> {
  const out: OpResult[] = [];
  const until = o.now() + o.waitMs;
  while (q.pending) {
    out.push(...q.drain());
    if (!q.pending || o.now() >= until) break;
    await o.sleep(250);
  }
  if (q.pending) out.push(...q.drain(true));
  return out;
}

export const WAITING_TO_SAVE = "Waiting to save…";
export const NOT_SAVED_YET = "Not saved yet";

/**
 * What the form says about saving: the editor's words, unless a change waits (never "Saved to the course" then) or a
 * field holds text not taken yet (the person is typing, or their text met a co-author's change).
 */
export function formSaveWords(editor: SaveStatus | null, s: { pending: number; unsent: boolean }): SaveStatus | null {
  if (s.pending > 0) return { text: WAITING_TO_SAVE, tone: "pending" };
  if (s.unsent && (!editor || editor.text === IN_COURSE)) return { text: NOT_SAVED_YET, tone: "pending" };
  return editor;
}
