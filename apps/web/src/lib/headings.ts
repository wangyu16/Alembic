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
    // Up to three spaces before it is still a heading (CommonMark; the editor indents a line after an indented one).
    const m = /^ {0,3}(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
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

/**
 * Where a Go to… section is in a document's source text: the range of its heading's line (exact offsets, CR LF
 * counted), matched with the same words Go to… lists (`headingsOf`), so a heading with math or markers is found
 * too; any case; else the first heading starting with the words. Null when none. Pure.
 */
export function sectionRange(text: string, section: string): { from: number; to: number } | null {
  const want = section.replace(/\s+/g, " ").trim().toLowerCase();
  if (!want) return null;
  const header = /^\{\{nyml[ \t]*\r?\n([\s\S]*?)\r?\n\}\}/.exec(text);
  let at = header ? header[0].length : 0;
  let fence: string | null = null;
  let prefix: { from: number; to: number } | null = null;
  while (at <= text.length) {
    const nl = text.indexOf("\n", at);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(at, end).replace(/\r$/, "");
    const range = { from: at, to: at + line.length };
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) fence = fence === f[1] ? null : fence ?? f[1]!;
    else if (!fence) {
      const m = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) {
        const h = clean(m[1]!).toLowerCase();
        if (h === want) return range;
        if (!prefix && h.startsWith(want)) prefix = range;
      }
    }
    if (nl < 0) break;
    at = nl + 1;
  }
  return prefix;
}
