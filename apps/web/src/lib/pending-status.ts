/**
 * A page's status change is applied by the worker a few seconds after the person chose it. Until then the page
 * shows the change it is waiting for, read from the queue's keys (which members may read), so a reload never seems
 * to undo it. Pure.
 */
import type { FileStatus, StatusChange } from "@alembic/package-contract";

export const statusTag = (status: StatusChange, path: string) => `status:${status}:${encodeURIComponent(path)}`;

const KEY = /(?:^|:)status:(draft|completed|withdrawn|public):([^:]+):[0-9a-f-]{36}$/;

/** The status `path` will have once the waiting changes (oldest first) are applied, or null when none waits. */
export function pendingStatus(keys: readonly string[], path: string): FileStatus | null {
  let out: FileStatus | null = null;
  for (const k of keys) {
    const m = KEY.exec(k);
    if (!m) continue;
    let p: string;
    try { p = decodeURIComponent(m[2]!); } catch { continue; }
    if (p !== path) continue;
    out = (m[1] === "public" ? "draft" : m[1]) as FileStatus; // bringing back clears the status: a draft
  }
  return out;
}
