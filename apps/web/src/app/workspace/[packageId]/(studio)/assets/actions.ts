"use server";

import { randomUUID } from "node:crypto";
import { ABOUT_FIELDS, normalizePath, readAbout, writeAbout, type About, type AboutField } from "@alembic/package-contract";
import { enqueueSync, syncQueueKey, SyncRefused } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseRepo, freshHead, textVersion } from "@/lib/course-v3";
import { assetRoots } from "@/lib/assets-index";
import { assetContentType } from "@/lib/course-assets";

/**
 * Save an asset's description (contract draft 12): its `.about.json` beside it, through the course's one write
 * path (the sync queue: permissions per path, then the committer), like any edit. Unknown fields are kept.
 */
export async function saveAboutAction(packageId: string, assetPath: string, fields: About): Promise<{ ok: boolean; message?: string; pending?: boolean }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Please sign in again." };
  let path: string;
  try { path = normalizePath(assetPath); } catch { return { ok: false, message: "That asset can't be found." }; }
  if (!assetRoots().some((r) => path.startsWith(r)) || !assetContentType(path)) return { ok: false, message: "That isn't an asset of this course." };
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return { ok: false, message: "Saving isn't available right now." };
  const head = await freshHead(packageId, c);
  const now = await c.repo.readFile(head, `${path}.about.json`);
  const before = readAbout(now);
  if (now !== null && before === null) return { ok: false, message: "This asset's description file can't be read; it was left as it is." };
  const clean: About = {};
  for (const k of Object.keys(ABOUT_FIELDS) as AboutField[]) { const v = fields[k]; if (typeof v === "string") clean[k] = v; }
  const text = writeAbout(clean, before?.rest ?? {});
  if (now !== null && text === now) return { ok: true };
  try {
    const syncId = randomUUID();
    await enqueueSync(sql, { actorId: user.id, packageId, syncId, files: [{ path: `${path}.about.json`, baseVersion: now === null ? null : textVersion(now), text }], fromOpenEditor: false });
    // "Saved" means in the course (a reload right after then shows it): wait for the change to land, up to 20 s.
    for (let waited = 0; waited < 20_000; waited += 700) {
      await new Promise((r) => setTimeout(r, 700));
      const { rows } = await sql.query<{ status: string; last_error: string | null }>(`select status, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
      const st = rows[0]?.status;
      if (st === "done") return { ok: true };
      if (st === "failed" || st === "refused") return { ok: false, message: "The course didn't take this change; try again." };
    }
    return { ok: true, pending: true };
  } catch (e) {
    return { ok: false, message: e instanceof SyncRefused ? "You can't change this asset's description." : "Couldn't save; try again in a moment." };
  }
}
