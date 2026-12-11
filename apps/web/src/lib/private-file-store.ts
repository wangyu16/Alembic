import "server-only";
import { randomUUID } from "node:crypto";
import { gitBlobSha } from "@alembic/github-bridge";
import { PRIVATE_FILES_FOLDER, privateFileFolder, type Role } from "@alembic/package-contract";
import { SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { checkPrivateUpload } from "@/lib/private-file-upload";
import { namesTakenNow, queuedPathChanges } from "@/lib/queued-paths";
import { checkPackageRateLimit, checkUserRateLimit } from "@/lib/rate-limit-server";

export type StoredPrivateFile =
  | { ok: true; path: string; sha: string; size: number; syncId: string | null }
  | { ok: false; status: number; message: string };

/**
 * A file into the course's private part (owner 2026-12-03), the figures' path (store-figure.ts) for any kind of file:
 * the checks, then the GitHub blob in the course's private working repo, then the ledger row (kind "file"), then the
 * queued change that carries only the blob's id. The committer accepts the blob only because it is in the ledger, and
 * only at a private/files/ path; nothing of the file is kept in the database. `replace`: the private file it replaces,
 * with `baseBlob` the version the person saw (changed meanwhile: both are kept, as for any file). `folder`: a new
 * file's folder as chosen or typed (empty: Unsorted; owner 2026-12-05), made safe by the check like the name.
 */
export async function storePrivateFile(i: {
  sql: SqlClient; packageId: string; uploader: string; role: Role; name: string; folder?: string; replace: string | null; baseBlob: string | null;
  bytes: Uint8Array; limitBytes: number;
}): Promise<StoredPrivateFile> {
  const { sql, packageId } = i;
  const c = await courseRepo(packageId);
  if (!c) return { ok: false, status: 503, message: "This course can't be reached right now. Try again in a few minutes." };
  const [mine, course] = await Promise.all([checkUserRateLimit("upload", i.uploader), checkPackageRateLimit("uploadCourse", packageId)]);
  const { rows } = await sql.query<{ bytes: string }>(`select coalesce(sum(size), 0)::text as bytes from public.course_blobs where package_id = $1`, [packageId]);
  const counts = { byPersonLastHour: mine.ok ? 0 : Infinity, byCourseLastHour: course.ok ? 0 : Infinity, courseBytes: Number(rows[0]?.bytes ?? 0) };
  // The names already taken: the course's private files now, as the changes still on their way leave them (an upload
  // not landed yet takes its name: two people adding "Syllabus.pdf" at once get "Syllabus.pdf" and "Syllabus (2).pdf";
  // a move on its way frees its old place). Never the upload ledger's old paths: a file added an hour ago and moved
  // since took its old name with it ("alpha (2).txt" where no file had the name, 2026-12-10 browser check).
  let taken: string[] = [];
  if (i.replace === null) {
    try {
      const head = await freshHead(packageId, c);
      const { paths } = await c.client.listTree({ owner: c.owner, repo: c.name }, head);
      taken = namesTakenNow(paths, await queuedPathChanges(sql, packageId)).filter((p) => p.startsWith(`${PRIVATE_FILES_FOLDER}/`)).map((p) => p.slice(PRIVATE_FILES_FOLDER.length + 1));
    } catch (e) {
      return { ok: false, status: 503, message: githubBusy(e) ? "GitHub is busy right now. Try again in a few minutes." : "Couldn't add the file now. Try again in a few minutes." };
    }
  }
  const check = checkPrivateUpload({ name: i.name, folder: i.folder ?? "", replace: i.replace, taken, size: i.bytes.length, limitBytes: i.limitBytes, role: i.role, counts });
  if (!check.ok) return check;
  const sha = gitBlobSha(i.bytes);
  if (i.replace !== null && sha === i.baseBlob) return { ok: true, path: check.path, sha, size: i.bytes.length, syncId: null }; // the same file: nothing changes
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
  const name = check.path.split("/").pop();
  const folder = privateFileFolder(check.path);
  await new SqlQueueStore(sql).insert({
    packageId, kind: "sync", idem: syncId, actorId: i.uploader,
    payload: {
      files: [{ path: check.path, baseVersion: null, text: null, blob: { sha, size: i.bytes.length }, baseBlob: i.replace !== null ? i.baseBlob : null }],
      fromOpenEditor: false, summary: i.replace !== null ? `Replaced the private file ${name}` : `Added the private file ${name}${folder ? ` to ${folder}` : ""}`,
    },
  });
  return { ok: true, path: check.path, sha, size: i.bytes.length, syncId };
}
