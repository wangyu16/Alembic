/**
 * The marks of a course's pages (course-map-v3 §2: one set, everywhere): ● completed, ○ draft, dashed ○ not started
 * (expected by the course type), the eye-off mark always with the words "public, not listed" (V7), and the lock for
 * Private. No state: used by the panel and by the section pages alike.
 */
import { EyeOff, Lock } from "lucide-react";
import { markWords, NOT_LISTED_WORDS, type PanelMark } from "@/lib/course-panel";

/** The dot; its words for a screen reader (`said`: false where the words are written beside it). */
export function MarkDot({ mark, said = true }: { mark: PanelMark; said?: boolean }) {
  const cls = mark === "completed" ? "bg-ok border-ok" : mark === "withdrawn" ? "bg-warn border-warn" : mark === "missing" ? "border-dashed border-muted opacity-70" : "border-muted";
  return (
    <span className="inline-flex shrink-0 items-center" title={markWords(mark)} data-mark={mark}>
      <span aria-hidden className={`inline-block size-2 rounded-full border-[1.5px] ${cls}`} />
      {said ? <span className="sr-only">{markWords(mark)}</span> : null}
    </span>
  );
}

/**
 * Public, not listed: the eye-off mark with its words. `compact` (the panel): the words as the mark's tooltip and
 * accessible name (the panel's legend says them too); otherwise written out.
 */
export function NotListed({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted" title={NOT_LISTED_WORDS} data-testid="not-listed">
      <EyeOff aria-hidden className="size-3.5" strokeWidth={1.75} />
      <span className={compact ? "sr-only" : ""}>{NOT_LISTED_WORDS}</span>
    </span>
  );
}

/** Private: the lock (with its word for a screen reader). */
export function PrivateMark({ words = false }: { words?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted" title="private">
      <Lock aria-hidden className="size-3.5" strokeWidth={1.75} />
      <span className={words ? "" : "sr-only"}>private</span>
    </span>
  );
}

/** The rule, where Private is (course-map-v3 §1 slogan). */
export const RULE_LINE = "Only Private is private; everything else is public.";
