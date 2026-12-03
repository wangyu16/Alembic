import "server-only";
/**
 * The hand-out's folder (design §7.5 b; hand-out-v3 §3): the course at the hand-out version as one zip, the owner's
 * own source files beside it. Apart from lib/handout.ts because it fetches the sources from their store (with
 * 60-second links the server makes itself, never an address from the request).
 */
import { zipSync, type Zippable } from "fflate";
import { treeReader } from "@alembic/github-bridge";
import { fileKind, isPrivateFilesPath } from "@alembic/package-contract";
import { handoutMarker, HANDOUT_LIMITS, HANDOUT_MARKER, planBundle } from "@alembic/package-ops";
import { directDb } from "@/lib/db";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { r2FromEnv } from "@/lib/r2-source-store";
import { roleOf, type Refusal } from "@/lib/handout";

const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

/** A folder name from the course's title (plain letters, digits and dashes). */
export function folderName(title: string, fallback: string): string {
  const s = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return s || fallback;
}

/**
 * A source's file name in the bundle: its own name (its title, as uploaded), without characters a computer's file
 * name can't hold; on a clash with a name already taken, " (2)", " (3)", … before the extension. Never the internal id.
 */
export function sourceFileName(title: string, taken: Set<string>): string {
  const t = title.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).replace(/^\.+/, "") || "source";
  const dot = t.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [t.slice(0, dot), t.slice(dot)] : [t, ""];
  let name = t;
  for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${stem} (${k})${ext}`;
  taken.add(name.toLowerCase());
  return name;
}

type OpenRow = { id: string; head_sha: string; at: string; state: string };

/**
 * Hand the course to the owner's computer (or give the open hand-out's folder again): the bundle as one zip, the
 * course folder at the hand-out version beside the owner's own source files.
 */
export async function handOut(packageId: string, userId: string): Promise<{ ok: true; zip: Uint8Array; filename: string; existing: boolean } | Refusal> {
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return { ok: false, status: 503, message: "This course can't be reached right now. Try again in a few minutes." };
  if ((await roleOf(sql, packageId, userId)) !== "owner") return { ok: false, status: 403, message: "Only the course owner can hand it to a computer." };
  const coords = { owner: c.owner, repo: c.name };
  const { rows: courseRows } = await sql.query<{ title: string }>(`select title from public.packages where id = $1`, [packageId]);
  const title = courseRows[0]?.title ?? packageId;
  const folder = folderName(title, packageId);

  for (let attempt = 0; attempt < 2; attempt++) {
    const open = (await sql.query<OpenRow>(`select id::text, head_sha, at::text, state from public.handouts where package_id = $1 and state in ('out', 'returning')`, [packageId])).rows[0];
    if (open?.state === "returning") return { ok: false, status: 409, message: "The course is being brought back from the computer now. Wait a minute." };
    const head = open?.head_sha ?? (await freshHead(packageId, c));
    const listing = await c.client.listTreeEntries(coords, head);
    // The private files stay in Alembic (planBundle leaves them out): never read, counted or zipped here.
    const blobs = listing.entries.filter((e) => e.type === "blob" && !e.path.startsWith(".github/") && !e.path.startsWith(".alembic/") && !isPrivateFilesPath(e.path));
    if (!open && (listing.truncated || blobs.length > HANDOUT_LIMITS.files)) {
      return { ok: false, status: 413, message: `This course has more than ${HANDOUT_LIMITS.files.toLocaleString("en-US")} files, too many to hand to a computer and bring back.` };
    }
    // As large unpacked as a return may be at most (§10): checked from the listing, before anything is read.
    const unpacked = blobs.reduce((n, e) => n + (e.size ?? 0), 0);
    if (!open && unpacked > HANDOUT_LIMITS.unpacked) {
      return { ok: false, status: 413, message: `This course is ${mb(unpacked)} in all; at most ${mb(HANDOUT_LIMITS.unpacked)} can be brought back, so it can't be handed to a computer.` };
    }
    // One archive of the course at that version, never file by file past a few hundred (as the assistant's pull).
    const read = treeReader(c.client, coords, { archiveMaxBytes: 300 * 1024 * 1024, blobReadsMax: 400, skip: isPrivateFilesPath });
    const tree: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const e of blobs) {
      const bytes = await read(head, e.path);
      if (bytes) tree.push({ path: e.path, bytes });
    }
    // The course as the owner may see it: no removed source, no other person's account id (blind round G9, H1).
    const plan = planBundle(tree, { ownerId: userId });
    const at = open?.at ?? new Date().toISOString();
    const mtime = new Date(at);
    const course: Zippable = {};
    for (const [p, b] of plan.files) course[`${folder}/${p}`] = [b, { level: fileKind(p) === "text" ? 6 : 0, mtime }];

    let handoutId = open?.id;
    if (!open) {
      // A course that couldn't come back is never handed out (§10).
      const size = zipSync(course).length;
      if (size > HANDOUT_LIMITS.zipBytes) return { ok: false, status: 413, message: `This course is ${mb(size)} zipped; at most ${mb(HANDOUT_LIMITS.zipBytes)} can be brought back, so it can't be handed to a computer.` };
      let started: { id: string; existing: boolean; head: string };
      try {
        const { rows } = await sql.query<{ r: { id: string; existing: boolean; head: string } }>(
          `select public.handout_start($1, $2::uuid, $3, $4, $5, $6::text::jsonb, $7::text::jsonb) as r`,
          [packageId, userId, head, plan.log.head, plan.log.records, JSON.stringify(plan.logParts), JSON.stringify(plan.tags)]);
        started = rows[0]!.r;
      } catch (e) {
        const msg = (e as Error).message;
        if (/entries-pending/.test(msg)) return { ok: false, status: 409, message: "The decisions made while the course was last on a computer are still going into its records. Try again in a minute." };
        if (/assistant-busy/.test(msg)) return { ok: false, status: 409, message: "The assistant is working on this course. Let it finish (or stop it on the Assistant page), then hand the course out." };
        if (/read-only/.test(msg)) return { ok: false, status: 409, message: "This course is read-only." };
        if (/owner/.test(msg)) return { ok: false, status: 403, message: "Only the course owner can hand it to a computer." };
        throw e;
      }
      if (started.existing && started.head !== head) continue; // handed out meanwhile at another version: build that one
      handoutId = started.id;
    }
    const files: Zippable = { ...course, [`${folder}/${HANDOUT_MARKER}`]: [handoutMarker({ packageId, handoutId: handoutId!, title, at }), { mtime }] };

    // Only the owner's own source files, beside the course folder (never sent back with it).
    const store = r2FromEnv();
    const { rows: srcs } = await sql.query<{ id: string; title: string; storage_key: string; size_bytes: string | null }>(
      `select id, title, storage_key, size_bytes::text from public.sources
        where package_id = $1 and uploader_id = $2::uuid and kind = 'file' and removed_at is null and storage_key is not null order by created_at`,
      [packageId, userId]);
    let budget: number = HANDOUT_LIMITS.sourcesBytes;
    const takenNames = new Set<string>(["not included.txt"]);
    const left: string[] = [];
    for (const s of srcs) {
      const size = Number(s.size_bytes ?? 0);
      if (!store || size > budget) { left.push(s.title); continue; }
      try {
        const r = await fetch(await store.presignGet(s.storage_key, 60), { signal: AbortSignal.timeout(120_000) });
        if (!r.ok) throw new Error(String(r.status));
        const b = new Uint8Array(await r.arrayBuffer());
        files[`${folder} - my sources/${sourceFileName(s.title, takenNames)}`] = [b, { level: 0, mtime }];
        budget -= b.length;
      } catch {
        left.push(s.title);
      }
    }
    if (left.length) {
      files[`${folder} - my sources/NOT INCLUDED.txt`] = [new TextEncoder().encode(`These sources of yours didn't fit in the download (at most ${mb(HANDOUT_LIMITS.sourcesBytes)}). Download them from the course's Sources page:\n\n${left.map((t) => `- ${t}`).join("\n")}\n`), { mtime }];
    }
    return { ok: true, zip: zipSync(files), filename: `${folder}.zip`, existing: !!open };
  }
  return { ok: false, status: 409, message: "The course was just handed out. Try again." };
}

