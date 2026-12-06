"use server";

import { revalidatePath } from "next/cache";
import { gitBlobSha } from "@alembic/github-bridge";
import { can, newDocId, privatePagePath, privatePageText, type Role } from "@alembic/package-contract";
import { enqueueSync, privateFileLimitBytes, syncQueueKey } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseDefinition } from "@/lib/course-type";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { storePrivateFile } from "@/lib/private-file-store";
import { downloadNameOf, r2FromEnv } from "@/lib/r2-source-store";
import { writePointer } from "@/lib/sources";
import { moveMySources, moveSourcesMessage } from "@/lib/move-sources";

export interface MoveSourcesState { ok?: boolean; message?: string; at?: number }

/** Wait (up to `ms`) for a queued change to land: "done", "refused" (with why) or "waiting". */
async function landed(packageId: string, syncId: string, ms: number): Promise<{ state: "done" | "waiting" } | { state: "refused"; why: string }> {
  const sql = directDb();
  if (!sql) return { state: "waiting" };
  for (let waited = 0; waited < ms; waited += 700) {
    await new Promise((r) => setTimeout(r, 700));
    const { rows } = await sql.query<{ status: string; last_error: string | null }>(`select status, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, syncQueueKey(syncId)]);
    const st = rows[0]?.status;
    if (st === "done") return { state: "done" };
    if (st === "failed" || st === "refused" || st === "bounced") return { state: "refused", why: rows[0]?.last_error ?? "" };
  }
  return { state: "waiting" };
}

/**
 * "Move my sources to Private → Files" (owner 2026-12-05: the Sources page is retired): the person's own rows of the
 * old sources table, their files through the private files' store path, their links and books onto one private page
 * through the one write path, then each row marked removed (lib/move-sources.ts: idempotent, safe to re-run).
 */
export async function moveMySourcesAction(_prev: MoveSourcesState, form: FormData): Promise<MoveSourcesState> {
  const packageId = String(form.get("packageId") ?? "");
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Sign in again, then move them.", at: Date.now() };
  const { data: roleRaw } = await supabase.rpc("course_role", { p: packageId });
  const role = (roleRaw ?? "none") as Role;
  if (!can(role, "edit.private")) return { ok: false, message: "Only the people working on this course can keep files in its private part.", at: Date.now() };
  const sql = directDb();
  const store = r2FromEnv();
  const c = await courseRepo(packageId);
  const def = await courseDefinition(packageId);
  if (!sql || !c || !def) return { ok: false, message: "That can't be done right now; nothing was moved. Try again in a few minutes.", at: Date.now() };
  const limitBytes = await privateFileLimitBytes(sql);
  const at = async () => freshHead(packageId, c);
  try {
    const result = await moveMySources({
      sql, limitBytes,
      pagePath: privatePagePath(def, "md", "Links and books", new Set()),
      blobSha: gitBlobSha,
      readFile: async (r) => {
        if (!store || !r.storage_key) return null;
        const kept = await store.head(r.storage_key).catch(() => null);
        const bytes = await store.read(r.storage_key, limitBytes);
        return bytes ? { bytes, name: downloadNameOf(r.title, kept) } : null;
      },
      storeFile: async (f) => {
        const s = await storePrivateFile({ sql, packageId, uploader: user.id, role, name: f.name, folder: f.folder, replace: null, baseBlob: null, bytes: f.bytes, limitBytes });
        return s.ok ? { ok: true, path: s.path } : { ok: false, message: s.message };
      },
      privateFiles: async () => {
        try {
          const { entries } = await c.client.listTreeEntries({ owner: c.owner, repo: c.name }, await at());
          return entries.filter((e) => e.type === "blob" && e.path.startsWith("private/files/")).map((e) => ({ path: e.path, sha: e.sha }));
        } catch { return null; }
      },
      readPage: async (path) => c.repo.readFile(await at(), path),
      newPageText: (title) => privatePageText("md", title, newDocId()),
      writePage: async (w) => {
        await enqueueSync(sql, { actorId: user.id, packageId, syncId: w.syncId, files: [{ path: w.path, baseVersion: w.baseVersion, text: w.text }], fromOpenEditor: false, summary: "Moved links and books from Sources to a private page" });
        return landed(packageId, w.syncId, 15_000);
      },
      mirror: (id) => writePointer(sql, packageId, id),
    }, { packageId, actorId: user.id });
    revalidatePath(`/workspace/${packageId}/sources`);
    revalidatePath(`/workspace/${packageId}/course`);
    return { ok: !result.failed.length && !result.waiting, message: moveSourcesMessage(result), at: Date.now() };
  } catch {
    return { ok: false, message: "Something went wrong part way; what was moved stays moved. Press the button again: nothing is moved twice.", at: Date.now() };
  }
}
