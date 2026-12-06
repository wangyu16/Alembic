/** "Concept map, Assessment guide and Course map pages are working documents, shown plain, without a theme." (contract draft 16, owner 2026-12-04) */
export function plainKindsLine(labels: readonly string[]): string {
  const list = labels.length <= 1 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return `${list} pages are working documents, shown plain, without a theme.`;
}

/**
 * "The website's front page and About this course use the Study guide theme." (contract draft 17, owner 2026-12-05)
 */
export function websiteThemeLine(themeKind: string, frontLabels: readonly string[]): string {
  const list = frontLabels.length <= 1 ? (frontLabels[0] ?? "") : `${frontLabels.slice(0, -1).join(", ")} and ${frontLabels[frontLabels.length - 1]}`;
  return `The website's front page${list ? ` and ${list} use` : " uses"} the ${themeKind} theme.`;
}
