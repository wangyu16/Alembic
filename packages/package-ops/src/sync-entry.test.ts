/**
 * The sync entry's bounds (file-drive-v3 D7): a change holds at most 50 entries that carry bytes (text or a new file),
 * and up to 1000 entries in all when the rest are moves by blob or deletes, so moving a folder of 500 files is one
 * change.
 */
import { describe, expect, it } from "vitest";
import { enqueueSync, MAX_SYNC_FILES, MAX_SYNC_TREE_ENTRIES, SyncRefused } from "./sync-entry";
import type { RowFile } from "./course-committer";
import type { SqlClient } from "./sql-queue-store";

const sql = (): SqlClient & { inserted: number } => {
  const s = {
    inserted: 0,
    async query<T>(text: string): Promise<{ rows: T[] }> {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] as T[] };
      if (text.includes("queue_insert")) { s.inserted++; return { rows: [{ id: "w1" }] as T[] }; }
      return { rows: [] };
    },
  };
  return s as unknown as SqlClient & { inserted: number };
};
const ID = "0b9c2f1e-7d3a-4c5b-9e8f-1a2b3c4d5e6f";
const move = (k: number): RowFile => ({ path: `private/files/B/f${k}.pdf`, baseVersion: null, text: null, movedFrom: `private/files/A/f${k}.pdf`, baseBlob: "a".repeat(40) });
const text = (k: number): RowFile => ({ path: `private/instructor/p${k}.md`, baseVersion: null, text: "x" });

describe("[D7] the sync entry's bounds", () => {
  it("takes up to 1000 entries when at most 50 carry bytes", async () => {
    const s = sql();
    await enqueueSync(s, { actorId: "u", packageId: "p", syncId: ID, files: Array.from({ length: MAX_SYNC_TREE_ENTRIES }, (_, k) => move(k)), fromOpenEditor: false });
    await enqueueSync(s, { actorId: "u", packageId: "p", syncId: ID, files: [...Array.from({ length: MAX_SYNC_FILES }, (_, k) => text(k)), ...Array.from({ length: 900 }, (_, k) => move(k))], fromOpenEditor: false });
    expect(s.inserted).toBe(2);
  });
  it("refuses more than 1000 entries, more than 50 that carry bytes, and none", async () => {
    for (const files of [
      Array.from({ length: MAX_SYNC_TREE_ENTRIES + 1 }, (_, k) => move(k)),
      Array.from({ length: MAX_SYNC_FILES + 1 }, (_, k) => text(k)),
      [],
    ]) await expect(enqueueSync(sql(), { actorId: "u", packageId: "p", syncId: ID, files, fromOpenEditor: false })).rejects.toBeInstanceOf(SyncRefused);
  });
});
