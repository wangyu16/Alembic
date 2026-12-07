import "server-only";
import { randomUUID } from "node:crypto";
import { gitBlobSha } from "@alembic/github-bridge";
import { termsWithItems, WorkingManifestV3Schema, type Role } from "@alembic/package-contract";
import { SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { checkPackageRateLimit, checkUserRateLimit } from "@/lib/rate-limit-server";
import { checkTermUpload } from "@/lib/term-file-store";

export type StoredTermFile = { ok: true; path: string; sha: string; syncId: string } | { ok: false; status: number; message: string };

/**
 * A file into a term item (course-map-v3 §5): the checks (the item read at the head), then the GitHub blob in the
 * course's working repo, then the ledger row (kind "file"), then the queued change that carries only the blob's id.
 * Public: published while the item is on (the upload area says so, V7).
 */
export async function storeTermFile(i: { sql: SqlClient; packageId: string; uploader: string; role: Role; term: string; item: string; name: string; bytes: Uint8Array }): Promise<StoredTermFile> {
  const { sql, packageId } = i;
  const c = await courseRepo(packageId);
  if (!c) return { ok: false, status: 503, message: "This course can't be reached right now. Try again in a few minutes." };
  const [mine, course] = await Promise.all([checkUserRateLimit("upload", i.uploader), checkPackageRateLimit("uploadCourse", packageId)]);
  const { rows } = await sql.query<{ bytes: string }>(`select coalesce(sum(size), 0)::text as bytes from public.course_blobs where package_id = $1`, [packageId]);
  const counts = { byPersonLastHour: mine.ok ? 0 : Infinity, byCourseLastHour: course.ok ? 0 : Infinity, courseBytes: Number(rows[0]?.bytes ?? 0) };
  let taken = new Set<string>();
  let itemKnown = false;
  try {
    const head = await freshHead(packageId, c);
    const { paths } = await c.client.listTree({ owner: c.owner, repo: c.name }, head);
    const m = WorkingManifestV3Schema.parse(JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null"));
    itemKnown = termsWithItems(m, paths).some((t) => t.slug === i.term && t.items.some((x) => x.id === i.item));
    // Names taken: the files there now and those added in the last hour that may not have landed yet.
    const { rows: recent } = await sql.query<{ path: string }>(
      `select path from public.course_blobs where package_id = $1 and kind = 'file' and created_at > now() - interval '1 hour'`, [packageId]);
    taken = new Set([...paths, ...recent.map((r) => r.path)]);
  } catch (e) {
    return { ok: false, status: 503, message: githubBusy(e) ? "GitHub is busy right now. Try again in a few minutes." : "Couldn't add the file now. Try again in a few minutes." };
  }
  const check = checkTermUpload({ term: i.term, item: i.item, name: i.name, itemKnown, taken, size: i.bytes.length, role: i.role, counts });
  if (!check.ok) return check;
  const sha = gitBlobSha(i.bytes);
  const { rows: known } = await sql.query<{ n: number }>(`select count(*)::int as n from public.course_blobs where package_id = $1 and sha = $2`, [packageId, sha]);
  if (!known[0]?.n) {
    let made: string;
    try {
      made = await c.client.uploadBlob({ owner: c.owner, repo: c.name }, i.bytes);
    } catch (e) {
      return { ok: false, status: 503, message: githubBusy(e) ? "GitHub is busy right now. Try again in a few minutes." : "Couldn't upload now. Try again in a few minutes." };
    }
    if (made !== sha) return { ok: false, status: 502, message: "The file didn't arrive whole. Try again." };
  }
  await sql.query(
    `insert into public.course_blobs (package_id, sha, size, kind, path, uploaded_by) values ($1, $2, $3, 'file', $4, $5) on conflict do nothing`,
    [packageId, sha, i.bytes.length, check.path, i.uploader]);
  const syncId = randomUUID();
  await new SqlQueueStore(sql).insert({
    packageId, kind: "sync", idem: syncId, actorId: i.uploader,
    payload: { files: [{ path: check.path, baseVersion: null, text: null, blob: { sha, size: i.bytes.length }, baseBlob: null }], fromOpenEditor: false, summary: `Added the file ${check.path.split("/").pop()} for students` },
  });
  return { ok: true, path: check.path, sha, syncId };
}
