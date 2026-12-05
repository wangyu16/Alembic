/** Pure (blind round 4 S4): page text as a teacher reads it, for comparisons and previews. */

/** A page's text without its settings header and markup-only lines (what a reader of the page sees as text). */
export function readable(text: string): string {
  const body = text.replace(/^\uFEFF?\{\{nyml\b[\s\S]*?\}\}[ \t]*(?:\r?\n)?/, "");
  return body.split(/\r?\n/).filter((l) => !/^\s*<!--[\s\S]*?-->\s*$/.test(l)).join("\n").replace(/^\n+/, "");
}
