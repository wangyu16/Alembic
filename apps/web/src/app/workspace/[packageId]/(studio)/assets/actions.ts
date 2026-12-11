"use server";

import { randomUUID } from "node:crypto";
import { ABOUT_FIELDS, normalizePath, readAbout, writeAbout, type About, type AboutField } from "@alembic/package-contract";
import { enqueueSync, syncQueueKey, SyncRefused } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseRepo, freshHead, textVersion } from "@/lib/course-v3";
import { assetsIndex, courseAssetRoots } from "@/lib/assets-index";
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
  try { path = normalizePath(assetPath); } catch { return { ok: false, message: "That file can't be found." }; }
  if (!(await courseAssetRoots(packageId)).some((r) => path.startsWith(r)) || !assetContentType(path)) return { ok: false, message: "That isn't one of this course's pictures or media." };
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return { ok: false, message: "Saving isn't available right now." };
  const head = await freshHead(packageId, c);
  const now = await c.repo.readFile(head, `${path}.about.json`);
  const before = readAbout(now);
  if (now !== null && before === null) return { ok: false, message: "This file's description can't be read; it was left as it is." };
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
    return { ok: false, message: e instanceof SyncRefused ? "You can't change this file's description." : "Couldn't save; try again in a moment." };
  }
}

/**
 * Remove an asset no page shows (and its description), through the same write path as any person's change: the
 * committer applies the delete rules (who may delete where). One that a page still shows is never removed here.
 */
export async function removeAssetAction(packageId: string, assetPath: string): Promise<{ ok: boolean; message?: string; pending?: boolean }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Please sign in again." };
  let path: string;
  try { path = normalizePath(assetPath); } catch { return { ok: false, message: "That file can't be found." }; }
  if (!(await courseAssetRoots(packageId)).some((r) => path.startsWith(r)) || !assetContentType(path)) return { ok: false, message: "That isn't one of this course's pictures or media." };
  const sql = directDb();
  if (!sql) return { ok: false, message: "Removing isn't available right now." };
  const idx = await assetsIndex(packageId);
  const item = idx?.items.find((i) => i.path === path);
  if (!item) return { ok: false, message: "That asset is already gone." };
  if (item.usedBy.length) return { ok: false, message: "A page still shows this asset; take it out of the page first." };
  // A picture is removed by its blob (the version shown here), never through the text rule.
  const files: Array<{ path: string; baseVersion: string | null; text: string | null; baseBlob?: string | null }> = [{ path, baseVersion: null, text: null, baseBlob: item.sha }];
  if (item.aboutVersion) files.push({ path: `${path}.about.json`, baseVersion: item.aboutVersion, text: null });
  try {
    const syncId = randomUUID();
    await enqueueSync(sql, { actorId: user.id, packageId, syncId, files, fromOpenEditor: false });
    for (let waited = 0; waited < 20_000; waited += 700) {
      await new Promise((r) => setTimeout(r, 700));
      const { rows } = await sql.query<{ status: string; last_error: string | null }>(`select status, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
      const st = rows[0]?.status;
      if (st === "done") return { ok: true };
      if (st === "failed" || st === "refused") return { ok: false, message: rows[0]?.last_error ?? "The course didn't take this change." };
    }
    return { ok: true, pending: true };
  } catch (e) {
    return { ok: false, message: e instanceof SyncRefused ? "You can't remove this asset." : "Couldn't remove it; try again in a moment." };
  }
}
