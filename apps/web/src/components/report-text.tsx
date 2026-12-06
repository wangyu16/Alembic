/**
 * An assistant's report, written in light markdown (paragraphs, "- " lists, **bold**, `code`), shown as text: never
 * the marks themselves, and never HTML from the report (React escapes everything).
 */
import { Fragment } from "react";

function inline(s: string, key: string): React.ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean).map((part, k) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={`${key}-${k}`}>{part.slice(2, -2)}</strong>
      : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <span key={`${key}-${k}`} className="rounded bg-elevated px-1">{part.slice(1, -1)}</span>
      : <Fragment key={`${key}-${k}`}>{part}</Fragment>);
}

export function ReportText({ text, className = "" }: { text: string; className?: string }) {
  const blocks: React.ReactNode[] = [];
  let list: Array<{ depth: number; text: string }> = [];
  const flush = () => {
    if (!list.length) return;
    const items = list;
    list = [];
    blocks.push(<ul key={`l${blocks.length}`} className="my-1 list-disc space-y-0.5 pl-5">{items.map((it, k) => <li key={k} style={{ marginLeft: `${it.depth * 1.1}rem` }}>{inline(it.text, `li${blocks.length}-${k}`)}</li>)}</ul>);
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (m) { list.push({ depth: Math.min(3, Math.floor(m[1]!.length / 2)), text: m[2]! }); continue; }
    flush();
    if (line.trim()) blocks.push(<p key={`p${blocks.length}`} className="my-1">{inline(line.replace(/^#+\s*/, ""), `p${blocks.length}`)}</p>);
  }
  flush();
  return <div className={className}>{blocks}</div>;
}
