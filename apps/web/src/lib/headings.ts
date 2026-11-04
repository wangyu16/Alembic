/**
 * A course page's title and section headings, for Go to… (workspace UI v3 §4: search every document's title and
 * heading). Read from the source text: the FC-18 header's title or the first top heading; then `#`–`###` headings
 * outside code fences, as plain words (no attribute blocks, no math marks). Pure.
 */
import { plainMath } from "./plain-math";

// Markers a course type or carrier writes into a heading ("[anchor: x]", "{{attrs[#id]}}", "{#id}") are not its words.
const clean = (h: string) => plainMath(h
  .replace(/\{\{[^{}]*\}\}/g, "").replace(/\s*\[[a-z][a-z-]*:\s*[^\]]*\]/gi, "").replace(/\s*\{[#.][^}]*\}/g, "").replace(/\s*\{[^}]*\}\s*$/, "")
  .replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim());

export function headingsOf(text: string, max = 60): { title: string | null; sections: string[] } {
  const header = /^\{\{nyml[ \t]*\r?\n([\s\S]*?)\r?\n\}\}/.exec(text);
  let title = header ? (/^title:\s*(.+)$/m.exec(header[1]!)?.[1]?.replace(/^["']|["']$/g, "").trim() ?? null) : null;
  const body = header ? text.slice(header[0].length) : text;
  const sections: string[] = [];
  let fence: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) { fence = fence === f[1] ? null : fence ?? f[1]!; continue; }
    if (fence) continue;
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const h = clean(m[2]!);
    if (!h) continue;
    if (!title && m[1] === "#") { title = h; continue; }
    if (h === title || sections.includes(h)) continue;
    sections.push(h);
    if (sections.length >= max) break;
  }
  return { title: title ? clean(title) : null, sections };
}
