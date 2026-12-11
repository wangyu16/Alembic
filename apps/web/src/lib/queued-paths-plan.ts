/**
 * The course's paths as the changes still on its way leave them (pure): each change in order, a file added or written
 * takes its path, a move frees its old one, a delete frees its path. An upload's name check reads this, so a file moved
 * away (or about to be) never keeps its old name taken.
 */
export interface QueuedPathChange { path: string; gone: boolean; movedFrom?: string }

export function applyQueuedPaths(paths: Iterable<string>, changes: readonly QueuedPathChange[]): string[] {
  const out = new Set(paths);
  for (const c of changes) {
    if (c.movedFrom) out.delete(c.movedFrom);
    if (c.gone) out.delete(c.path);
    else out.add(c.path);
  }
  return [...out];
}
