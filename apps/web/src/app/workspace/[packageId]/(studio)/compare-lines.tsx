/**
 * Comparisons and page text as a teacher reads them (blind round 4 S4): the page's settings header and lines that are
 * only markup (slide templates, comments) are hidden, the two sides are named in words, and nothing is raw source.
 */
import { diffLines } from "@alembic/package-ops";
import { readable } from "@/lib/readable-text";

export { readable };

const removed = "bg-[color-mix(in_oklab,var(--danger)_14%,transparent)] text-ink line-through";
const added = "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)] text-ink";

/** Two versions line by line: `before` struck through, `after` highlighted, each named in words. */
export function CompareLines({ before, after, beforeLabel, afterLabel, tall = false }: { before: string; after: string; beforeLabel: string; afterLabel: string; tall?: boolean }) {
  const a = readable(before);
  const b = readable(after);
  const box = `mt-1 ${tall ? "max-h-[60vh]" : "max-h-[50vh]"} overflow-auto whitespace-pre-wrap text-xs leading-5`;
  if (a === b) return <p className="mt-1 text-xs text-muted">{before === after ? "No difference." : "Only the page's settings differ; nothing a reader sees changes."}</p>;
  const x = diffLines(a, b);
  // A run of added or removed lines is named once, at its first line with writing; blank lines carry no label.
  const labelled = new Set<number>();
  if (x.ok) {
    let run: string | null = null;
    let named = false;
    x.lines.forEach((l, k) => {
      const op = l.op === "add" || l.op === "remove" ? l.op : null;
      if (op !== run) { run = op; named = false; }
      if (op && !named && "text" in l && l.text.trim()) { labelled.add(k); named = true; }
    });
  }
  return (
    <>
      <p className="mt-1 text-xs text-muted">
        <span className={`px-1 ${removed}`}>struck through</span>: {beforeLabel} · <span className={`px-1 ${added}`}>highlighted</span>: {afterLabel}
      </p>
      {x.ok ? (
        <pre className={box}>
          {x.lines.map((l, k) => l.op === "fold"
            ? <div key={k} className="text-muted">… {l.count} unchanged {l.count === 1 ? "line" : "lines"} …</div>
            : <div key={k} className={l.op === "add" ? added : l.op === "remove" ? removed : ""}>{labelled.has(k) ? <span className="sr-only">{l.op === "add" ? afterLabel : beforeLabel}: </span> : null}{l.text || " "}</div>)}
        </pre>
      ) : (
        <>
          <p className="mt-1 text-xs text-muted">Too different or too large to compare line by line: {afterLabel}, in full.</p>
          <pre className={box}>{b}</pre>
        </>
      )}
    </>
  );
}

/** A page's or passage's text, readable (no header, no markup lines). */
export function ReadableText({ text, className = "max-h-[50vh]", empty = "(nothing)" }: { text: string; className?: string; empty?: string }) {
  const t = readable(text);
  return <pre className={`${className} overflow-auto whitespace-pre-wrap text-xs leading-5`}>{t.trim() ? t : text.trim() ? "(layout only: nothing a reader sees)" : empty}</pre>;
}
