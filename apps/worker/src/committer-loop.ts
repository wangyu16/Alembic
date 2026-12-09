/**
 * The write queue's consumer on the worker (A4; queue-and-jobs-v3 §3): find
 * courses with due rows, and drain each one through the course committer
 * against that course's working repo, using the owner's App installation.
 * One holder per course is enforced by the fenced lease in SQL, so several
 * workers can run this safely. Versions the committer writes are recorded in
 * doc_versions (the merge base for the next change).
 */
import { createHash } from "node:crypto";
import { defaultFetch, GitHubClient, installationTokenSource, workingRepo, type FetchLike, type TokenSource } from "@alembic/github-bridge";
import { drainCourse, itemsForLandedChange, recordLandedVersion, SqlQueueStore, withHarness, type FileOutcome, type LandedVersion, type QueueRow, type QueueStore, type RemovedChapter, type SqlClient } from "@alembic/package-ops";
import { fileKind, profileFor, siteTypeKeyOf, SITE_TYPES, unitPartForPath, WorkingManifestV3Schema, type WorkingManifestV3 } from "@alembic/package-contract";
import { adaptiveReads } from "./adaptive-reads";
import { PhaseClock, timedFetch, timedSql } from "./slow-log";

export interface CommitterConfig {
  sql: SqlClient;
  appId: string;
  privateKey: string;
  holder: string;               // this worker's name (lease holder)
  log?: (m: string) => void;
  /** GitHub's fetch (tests); the global fetch otherwise. */
  fetchImpl?: FetchLike;
  /** The clock for the `[slow]` lines (tests). */
  now?: () => number;
}

/**
 * One installation token source per installation and repository, kept across passes (save speed, 2026-12-08): it
 * holds its one-hour token and refreshes it ahead of expiry (and after a 401), as the web app's `clientForCourse` does.
 * Before, every pass minted a new token for each course: one more GitHub request before every save.
 */
const tokenSources = new Map<string, TokenSource>();
export function courseTokens(cfg: Pick<CommitterConfig, "appId" | "privateKey" | "fetchImpl">, installationId: number, repo: string): TokenSource {
  const key = `${cfg.appId}:${installationId}:${repo}`;
  let t = tokenSources.get(key);
  if (!t) {
    t = installationTokenSource({ appId: cfg.appId, privateKey: cfg.privateKey, installationId, repositories: [repo], ...(cfg.fetchImpl ? { fetchImpl: cfg.fetchImpl } : {}) });
    if (tokenSources.size >= 500) tokenSources.delete(tokenSources.keys().next().value!);
    tokenSources.set(key, t);
  }
  return t;
}
/**
 * Each commit's tree, per repository, kept across passes (save speed, second batch): a commit never changes, so a save
 * right after Alembic's own commit (whose tree the build learnt) reads only the branch's ref, not its commit.
 */
const commitTrees = new Map<string, Map<string, string>>();
export function courseTrees(installationId: number, owner: string, repo: string): Map<string, string> {
  const key = `${installationId}:${owner}/${repo}`;
  let t = commitTrees.get(key);
  if (!t) {
    t = new Map();
    if (commitTrees.size >= 500) commitTrees.delete(commitTrees.keys().next().value!);
    commitTrees.set(key, t);
  }
  return t;
}
/** Tests: start without kept tokens or trees. */
export function forgetCourseTokens(): void { tokenSources.clear(); commitTrees.clear(); }

const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

/** How long a row's finish waits for a combined or kept text read back from GitHub before recording it after. */
export const PRE_FINISH_READ_MS = 10_000;
/** `p`, or a rejection once `ms` passed (`p` still runs; a later failure of it is not unhandled). */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  p.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error("slow read")), ms); })]).finally(() => clearTimeout(timer));
}

/** Courses with rows that are due now. */
export async function dueCourses(sql: SqlClient, limit = 20): Promise<string[]> {
  const { rows } = await sql.query<{ package_id: string }>(
    `select package_id from public.write_queue
      where status in ('queued', 'retry', 'processing') and next_attempt_at <= now()
      group by package_id order by min(seq) limit $1`, [limit]);
  return rows.map((r) => r.package_id);
}

/** An object's methods (own prototype chain, not Object's), bound to it: a wrapper that can't forget one. */
export function bindAll<T extends object>(o: T): T {
  const out: Record<string, unknown> = {};
  for (let p = Object.getPrototypeOf(o); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) {
      const v = (o as Record<string, unknown>)[k];
      if (k !== "constructor" && typeof v === "function" && !(k in out)) out[k] = (v as (...a: unknown[]) => unknown).bind(o);
    }
  }
  return out as T;
}

export async function drainOne(cfg0: CommitterConfig, packageId: string): Promise<number> {
  // Where each row's time goes, logged only for a slow one (save speed, 2026-12-08).
  const clock = new PhaseClock(cfg0.now);
  const cfg: CommitterConfig = { ...cfg0, sql: timedSql(cfg0.sql, clock, cfg0.now) };
  const { rows } = await cfg.sql.query<{ installation_id: string; private_repo: { owner: string; name: string } | null }>(
    `select i.installation_id, p.private_repo from public.packages p join public.course_installations i on i.package_id = p.id where p.id = $1`, [packageId]);
  const c = rows[0];
  // jsonb may arrive as text, depending on the client and how it was written.
  const raw0: unknown = c?.private_repo;
  const pr = typeof raw0 === "string" ? (JSON.parse(raw0) as unknown) : raw0;
  const working = pr as { owner?: unknown; name?: unknown } | null | undefined;
  if (!working || typeof working.owner !== "string" || typeof working.name !== "string") return 0;
  const coords = { owner: working.owner, repo: working.name };
  const tokens = courseTokens(cfg, Number(c!.installation_id), coords.repo);
  const client = new GitHubClient(
    { token: () => clock.time("token", () => tokens.token()), refresh: () => tokens.refresh() },
    timedFetch(cfg.fetchImpl ?? defaultFetch, clock, cfg0.now),
  );
  // A change of thousands of files (a course brought back from a computer) reads each commit whole (hand-out-v3 §11).
  const repo = readOnceAtCommit(adaptiveReads(workingRepo(client, coords, "main", { trees: courseTrees(Number(c!.installation_id), coords.owner, coords.repo) }), client, coords));
  const raw = new SqlQueueStore(cfg.sql);
  const payloads = new Map<string, QueueRow>();
  // Every method of the SQL store passes through (blobKnown went missing once: uploads were all refused live);
  // only acquireNext, next, nextInBatch, finish and baseText are wrapped below.
  const store: QueueStore = {
    ...(bindAll(raw) as unknown as QueueStore),
    async acquireNext(p, holder, fence) {
      const t = await raw.acquireNext(p, holder, fence);
      if (t.row) payloads.set(t.row.id, t.row);
      return t;
    },
    async next(p, holder, fence) {
      const row = await raw.next(p, holder, fence);
      if (row) payloads.set(row.id, row);
      return row;
    },
    async nextInBatch(p, holder, fence, claimed) {
      const row = await raw.nextInBatch(p, holder, fence, claimed);
      if (row) payloads.set(row.id, row);
      return row;
    },
    async finish(i) {
      try {
        await finishAndRecord(i);
      } finally {
        const line = clock.take(`committer row ${i.id} (${i.status})`);
        if (line) (cfg.log ?? console.log)(line);
      }
    },
    async baseText(p, path, version) {
      const { rows: v } = await cfg.sql.query<{ commit_sha: string }>(
        `select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [p, path, version]);
      if (!v[0]) return undefined; // unknown base: the version rule treats the change as on top of the head
      const text = await repo.readFile(v[0].commit_sha, path);
      return text !== null && sha256(text) === version ? text : undefined;
    },
  };
  async function finishAndRecord(i: Parameters<QueueStore["finish"]>[0]): Promise<void> {
    // Record what the course now holds for each file this row wrote: at the row's own commit (`at`), since in a
    // batch `head` is the batch's new head and a later save there may have changed the same file (write-batching-v3).
    const res = i.result as { head?: string; at?: string } | undefined;
    const head = res?.at ?? res?.head;
    const row = payloads.get(i.id);
    if (i.status !== "done" || !head || !row) {
      await raw.finish(i);
      return;
    }
    // A file that landed holds exactly the text sent (version rule: write = incoming), so it needn't be
    // read back from GitHub; combined or kept versions are read (RC.19: GitHub budget per sync), together, before the
    // row is finished: the versions are recorded with the finish, in one statement (0116, save speed second batch).
    // A version the page had before (a restore, an Undo) moves to this commit, so open editors hear of it (§22.6 #1).
    const outcomeOf = new Map(((i.result as { files?: Array<{ path: string; outcome: string }> } | undefined)?.files ?? []).map((x) => [x.path, x.outcome]));
    const texts = row.payload.files.filter((f) => f.text !== null);
    // At most PRE_FINISH_READ_MS: the finish must not wait long on GitHub (self-audit M1); a slower text is read after it.
    const read = await Promise.allSettled(texts.map((f) => (outcomeOf.get(f.path) === "landed" ? Promise.resolve(f.text) : within(repo.readFile(head, f.path), PRE_FINISH_READ_MS))));
    const versions: LandedVersion[] = [];
    const unread: string[] = [];
    read.forEach((r, n) => {
      if (r.status === "rejected") unread.push(texts[n]!.path);
      else if (r.value !== null) versions.push({ path: texts[n]!.path, version: sha256(r.value), commit: head });
    });
    await clock.time("record", () => raw.finish({ ...i, versions }));
    // A text GitHub didn't give: read once more after the finish and recorded alone; a second failure throws, as before.
    for (const path of unread) {
      const text = await repo.readFile(head, path);
      if (text !== null) await clock.time("record", () => recordLandedVersion(cfg.sql, packageId, path, sha256(text), head));
    }
    await raiseBothChanged(cfg, packageId, row, { ...(i.result as object), head }, repo).catch((e) => console.error("[committer] raising items failed", (e as Error).message));
    await retireForGone(cfg, packageId, row, i.result).catch((e) => console.error("[committer] retiring items failed", (e as Error).message));
    await recordHarness(cfg, packageId, row, head, repo).catch((e) => console.error("[committer] recording the release failed", (e as Error).message));
    await raiseGenerated(cfg, packageId, i.result).catch((e) => console.error("[committer] raising the chapter list item failed", (e as Error).message));
  }
  return drainCourse(packageId, cfg.holder, store, repo);
}

/**
 * A file at a commit is read from GitHub once per pass (a commit never changes): a save's base text is usually the
 * page at the head, which the decision reads too (save speed, 2026-12-08: it was read twice, one more request per
 * save). Only small texts are kept, and only a few: a pass that reads a whole course doesn't hold it in memory.
 */
export function readOnceAtCommit<R extends { readFile(ref: string, path: string): Promise<string | null> }>(repo: R, max = 64, maxBytes = 1_000_000): R {
  const kept = new Map<string, Promise<string | null>>();
  return {
    ...repo,
    readFile(ref: string, path: string) {
      if (!/^[0-9a-f]{40}$/.test(ref)) return repo.readFile(ref, path);
      const key = `${ref}\u0000${path}`;
      const had = kept.get(key);
      if (had) return had;
      const p = repo.readFile(ref, path);
      kept.set(key, p);
      while (kept.size > max) kept.delete(kept.keys().next().value!);
      p.then((t) => { if (t !== null && t.length > maxBytes) kept.delete(key); }, () => kept.delete(key));
      return p;
    },
  };
}

/** One pass over every course with due rows; a course's failure never stops the others. */
export async function committerPass(cfg: CommitterConfig): Promise<number> {
  let n = 0;
  for (const p of await dueCourses(cfg.sql)) {
    try {
      n += await drainOne(cfg, p);
    } catch (e) {
      cfg.log?.(`committer ${p}: ${(e as Error).message}`);
    }
  }
  return n;
}

/**
 * A file this change removed (or moved away) takes its open "two changes met" items with it: there is nothing left to
 * choose between (needs_you_obsolete, migration 0040). Found on testing: a picture removed after a failed first try
 * left "Two changes to test2.png met" waiting.
 */
export function goneByChange(row: Pick<QueueRow, "payload">, result: unknown): string[] {
  const outcomes = new Map(((result ?? {}) as { files?: FileOutcome[] }).files?.map((f) => [f.path, f.outcome]) ?? []);
  const gone = new Set<string>();
  for (const f of row.payload.files) {
    if (f.movedFrom && outcomes.get(f.path) === "landed") gone.add(f.movedFrom);
    else if (f.text === null && !f.blob && !f.movedFrom && outcomes.get(f.path) === "landed") gone.add(f.path);
  }
  return [...gone];
}

async function retireForGone(cfg: CommitterConfig, packageId: string, row: QueueRow, result: unknown): Promise<void> {
  for (const path of goneByChange(row, result)) {
    await cfg.sql.query(`select public.needs_you_obsolete($1, $2, $3::text[])`, [packageId, path, ["both-changed"]]);
  }
}

/**
 * The course type's generated block after a chapter operation (course-map-v3 §4.2): a document whose markers aren't one
 * well-formed pair was left untouched, so Needs you says its chapter list needs repairing; edits inside the region
 * were replaced, so Needs you says so (the earlier text is in History). Plain words, no file names; one item per
 * commit (an answered one never comes back), the newer superseding an older one still waiting.
 */
export function generatedItem(result: unknown): { dedupe: string; kind: "problem" | "review"; payload: { title: string; detail: string; choices: string[] } } | null {
  const r = (result ?? {}) as { generated?: { doc?: unknown; label?: unknown; outcome?: unknown; why?: unknown; replaced?: unknown }; commits?: unknown; head?: unknown };
  const g = r.generated;
  if (!g || typeof g.doc !== "string" || !/^[a-z0-9-]{1,60}$/.test(g.doc)) return null;
  const label = (typeof g.label === "string" && g.label.trim() ? g.label : "course page").toLowerCase().slice(0, 80);
  const at = Array.isArray(r.commits) && typeof r.commits.at(-1) === "string" ? (r.commits.at(-1) as string) : typeof r.head === "string" ? r.head : "";
  if (g.outcome === "repair") {
    const why = typeof g.why === "string" ? g.why.slice(0, 200) : "its list markers are broken";
    return { dedupe: `generated:${g.doc}:repair:${at}`, kind: "problem", payload: {
      title: `The ${label}'s chapter list needs repairing`,
      detail: `Alembic keeps the chapter list in the ${label} in step with your chapters, but left it as it was this time: ${why}. Open the ${label} and fix or remove the broken marker, or use “Bring the ${label}'s chapter list up to date” on the Chapters page. Your chapter change itself was saved.`,
      choices: ["OK"] } };
  }
  if (g.outcome === "written" && g.replaced === true) {
    return { dedupe: `generated:${g.doc}:replaced:${at}`, kind: "review", payload: {
      title: `Edits inside the ${label}'s chapter list were replaced`,
      detail: `The chapter list in the ${label} is written from your chapters, so the changes someone made inside it were replaced. The earlier text is in the page's History.`,
      choices: ["OK"] } };
  }
  return null;
}

async function raiseGenerated(cfg: CommitterConfig, packageId: string, result: unknown): Promise<void> {
  const it = generatedItem(result);
  if (!it) return;
  await cfg.sql.query(`select public.needs_you_raise($1, $2, 'platform', $3, $4::text::jsonb, null, null, false, '{}', false)`,
    [packageId, it.kind, it.dedupe, JSON.stringify(it.payload)]);
}

/**
 * After an assistant change lands, the course records the release it was made with (D5/D6: the update offer compares
 * it with the pinned one). A system row, compare-and-swap on the settings: if they changed meanwhile it is refused, and
 * the next change records it. Only once per release: nothing is queued when the course already says so.
 */
export async function recordHarness(cfg: CommitterConfig, packageId: string, row: QueueRow, head: string, repo: { readFile(ref: string, path: string): Promise<string | null> }): Promise<void> {
  const h = row.kind === "changeset" ? row.payload.harness : undefined;
  if (!h) return;
  const current = await repo.readFile(head, "alembic.json");
  const next = withHarness(current, h);
  if (next === null || current === null) return;
  // One at a time: several changes of one job land before the first record does.
  const { rows } = await cfg.sql.query<{ n: number }>(
    `select count(*)::int as n from public.write_queue where package_id = $1 and kind = 'system' and idem_key like 'system:harness:%' and status in ('queued', 'processing', 'retry')`, [packageId]);
  if ((rows[0]?.n ?? 0) > 0) return;
  await new SqlQueueStore(cfg.sql).insert({
    packageId, kind: "system", idem: `harness:${h.name}:${h.version}:${row.id}`,
    payload: { files: [{ path: "alembic.json", baseVersion: sha256(current), text: next }], summary: "Recorded the course type's tools release" },
  });
}

/**
 * Needs-you items for a landed change (write-path §5, contract v3 §13.4): one
 * per file where two changes met; for typing that arrived in a removed
 * chapter, an item for its author and a Restore offer for the owner and deputy.
 */
async function raiseBothChanged(cfg: CommitterConfig, packageId: string, row: QueueRow, result: unknown, repo: { readFile(ref: string, path: string): Promise<string | null>; treeAt?(ref: string): Promise<Map<string, { sha: string; mode: string }>> }): Promise<void> {
  const res = (result ?? {}) as { files?: FileOutcome[]; commits?: string[]; head?: string; base?: string };
  const both = (res.files ?? []).filter((f) => f.outcome === "both-changed");
  if (!both.length || !res.head) return;
  const removed = new Map<string, RemovedChapter>();
  const edVsDel = both.filter((f) => f.reason === "edit-vs-delete");
  if (edVsDel.length) {
    // The course's own type's parts (its settings at the landed version; an unknown type: no chapter is restorable).
    let m: WorkingManifestV3 | null = null;
    try { m = WorkingManifestV3Schema.parse(JSON.parse((await repo.readFile(res.head, "alembic.json")) ?? "null")); } catch { m = null; }
    const profile = m && SITE_TYPES.has(siteTypeKeyOf(m)) ? profileFor(m) : null;
    const deletes = profile ? edVsDel.filter((f) => unitPartForPath(f.path, profile)) : [];
    const listed = new Set((m?.units ?? []).map((c) => c.slug));
    for (const f of deletes) {
      const slug = unitPartForPath(f.path, profile!)!.slug;
      if (listed.has(slug)) continue;
      const { rows } = await cfg.sql.query<{ base: string | null }>(
        `select result->>'base' as base from public.write_queue where package_id = $1 and kind = 'courseop' and status = 'done'
           and payload->'op'->>'op' = 'removeChapter' and payload->'op'->>'slug' = $2 order by finished_at desc nulls last limit 1`, [packageId, slug]);
      const base = rows[0]?.base;
      if (!base) continue;
      let was: Array<{ slug: string; title: string }> = [];
      try { was = WorkingManifestV3Schema.parse(JSON.parse((await repo.readFile(base, "alembic.json")) ?? "null")).units; } catch { was = []; }
      const title = was.find((c) => c.slug === slug)?.title ?? slug;
      removed.set(f.path, { slug, title, fromCommit: base });
    }
  }
  const { rows: who } = await cfg.sql.query<{ user_id: string }>(
    `select user_id from public.course_members where package_id = $1 and public.course_role_of($1, user_id) in ('owner', 'deputy')` /* a deputy is a co-author with deputy_until: ask the role function */, [packageId]);
  // The version on top now, per path (text: sha256; figure: blob id).
  const tops = new Map<string, string | null>();
  let tree: Map<string, { sha: string; mode: string }> | null = null;
  for (const f of both) {
    if (fileKind(f.path) === "text") { const t = await repo.readFile(res.head, f.path); tops.set(f.path, t === null ? null : sha256(t)); }
    else { tree ??= repo.treeAt ? await repo.treeAt(res.head) : new Map(); tops.set(f.path, tree.get(f.path)?.sha ?? null); }
  }
  // Who made the change, for the item (a person's name, or the assistant), and when.
  let whoName: string | null = null;
  if (row.kind === "changeset") whoName = "The assistant";
  else if (row.actorId) {
    const { rows: pr } = await cfg.sql.query<{ n: string | null }>(`select coalesce(display_name, github_username) as n from public.profiles where id = $1`, [row.actorId]).catch(() => ({ rows: [] as Array<{ n: string | null }> }));
    whoName = pr[0]?.n ?? null;
  }
  // Pages named by their chapter's title as written (blind round 4 S5).
  let chapters: Array<{ slug: string; title: string }> = [];
  try { chapters = WorkingManifestV3Schema.parse(JSON.parse((await repo.readFile(res.head, "alembic.json")) ?? "null")).units; } catch { chapters = []; }
  const items = itemsForLandedChange({ tops, rowId: row.id, actorId: row.actorId ?? null, files: both, commits: res.commits ?? [], removed, deciders: who.map((w) => w.user_id), base: res.base ?? null,
    who: whoName, at: new Date().toISOString(), chapters,
    // A course brought back from a computer (Door E): the item says where the version came from.
    fromComputer: row.kind === "system" && typeof (row.payload as { fromComputer?: unknown }).fromComputer === "string" ? String((row.payload as { fromComputer?: unknown }).fromComputer).slice(0, 120) : null,
    fromComputerOwner: row.kind === "system" && typeof (row.payload as { fromComputerOwner?: unknown }).fromComputerOwner === "string" ? String((row.payload as { fromComputerOwner?: unknown }).fromComputerOwner) : null,
    bases: new Map(row.payload.files.map((f) => [f.path, f.baseVersion])) });
  for (const it of items) {
    await cfg.sql.query(`select public.needs_you_raise($1, 'both-changed', 'platform', $2, $3::text::jsonb, $4, $5, false, $6::uuid[])`,
      [packageId, it.dedupe, JSON.stringify(it.payload), it.chapter, it.target, it.addressed]);
  }
}
