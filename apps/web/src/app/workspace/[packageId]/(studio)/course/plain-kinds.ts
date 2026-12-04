/** "Concept map, Assessment guide and Course map pages are working documents, shown plain, without a theme." (contract draft 16, owner 2026-12-04) */
export function plainKindsLine(labels: readonly string[]): string {
  const list = labels.length <= 1 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return `${list} pages are working documents, shown plain, without a theme.`;
}
