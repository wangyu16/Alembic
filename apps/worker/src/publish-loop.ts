/**
 * Publish on the worker (A11; publisher-v3 §3, queue-and-jobs-v3 §5): claim a
 * Publish request, run the Publish job against the course's working repo and
 * its public repo through the owner's App installation, and record the
 * outcome on the request. The public repo is generated from the public
 * template on the first Publish. The request id is the run id.
 */
import { CompareIncompleteError, fetchPublicRepoBytes, fetchPublicTree, GitHubClient, GitHubError, installationTokenSource, treeReader, type ChainFile, type RepoCoords } from "@alembic/github-bridge";
import {
  classifyBytes,
  mapLimit,
  READ_CONCURRENCY,
  runPublish,
  SqlPublishStore,
  type PublicSide,
  type PublishOutcome,
  type SqlClient,
  type TreeEntry,
  type WorkingSide,
  cleanRawHtml,
  type MdToken,
  type UnitCheck,
} from "@alembic/package-ops";
import { isPublishGenerated, type Role } from "@alembic/package-contract";
import { md } from "orz-markdown";
import { LEAK_PUBLISH_REASON, openLeak } from "./door-c-loop";

export interface PublishConfig {
  sql: SqlClient;
  appId: string;
  privateKey: string;
  templateOwner: string;
  publicTemplate: string;
  log?: (m: string) => void;
}

interface Claimed { id: string; package_id: string; by_user: string; choices: unknown; started_at: unknown }

const parse = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
const coordsOf = (v: unknown): RepoCoords | null => {
  const r = parse<{ owner?: unknown; name?: unknown } | null>(v);
  return r && typeof r.owner === "string" && typeof r.name === "string" ? { owner: r.owner, repo: r.name } : null;
};

/** The public repo's name: the working repo's, without its "-private" ending. */
export function publicRepoName(privateName: string): string {
  return privateName.endsWith("-private") ? privateName.slice(0, -"-private".length) : `${privateName}-public`;
}

export async function publishPass(cfg: PublishConfig): Promise<void> {
  const { rows } = await cfg.sql.query<Claimed>(`select id, package_id, by_user, choices, started_at::text as started_at from public.claim_publish_request()`);
  const req = rows[0];
  if (!req) return;
  // rateLimited / githubSide: GitHub limiting the course's account or failing on its side, which the health signal
  // doesn't count as Publish failing (C9).
  let outcome: PublishOutcome | FailedOutcome;
  try {
    outcome = await publishOne(cfg, req);
  } catch (e) {
    cfg.log?.(`publish ${req.id} failed: ${(e as Error).message}`);
    outcome = failedOutcome(e);
  }
  // Only while this worker still holds the request (review M2): a reclaimed request isn't flipped back.
  await cfg.sql.query(
    `update public.publish_requests set status = $2, outcome = $3::text::jsonb, finished_at = now()
      where id = $1 and status = 'running' and started_at = $4::text::timestamptz`, // as text: a Date would drop the microseconds
    [req.id, outcome.status === "failed" ? "failed" : "done", JSON.stringify(outcome), req.started_at]);
  cfg.log?.(`publish ${req.id} (${req.package_id}): ${outcome.status}${"reason" in outcome ? ` — ${outcome.reason}` : ""}`);
}

type FailedOutcome = { status: "failed"; reason: string; rateLimited?: true; githubSide?: true };

/**
 * A failed run's outcome; `rateLimited` marks GitHub limiting the account, `githubSide` GitHub failing on its side (a
 * 5xx; monitoring round 2 LOW-5, as Door C counts pushes). Neither is counted by the health signal (C9.10).
 */
export function failedOutcome(e: unknown): FailedOutcome {
  const gh = e instanceof GitHubError ? e : null;
  return {
    status: "failed", reason: failureReason(e),
    ...(gh?.rateLimited ? { rateLimited: true as const } : gh && gh.status >= 500 ? { githubSide: true as const } : {}),
  };
}

/** What the person is told when a Publish fails (RC.12: a GitHub rate limit says so, and when). */
export function failureReason(e: unknown): string {
  if (e instanceof GitHubError && e.rateLimited) {
    const at = e.retryAt ? ` after ${e.retryAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago", timeZoneName: "short" })}` : " in a few minutes";
    return `GitHub is limiting how often Alembic may use this course's account right now, so Publish stopped before changing anything. Publish again${at}.`;
  }
  return "Publish couldn't finish. Try again in a moment; the next run picks up anything this one already published.";
}

/** A stop with a reason for the person (not a crash). */
class PublishStop extends Error {}

async function publishOne(cfg: PublishConfig, req: Claimed): Promise<PublishOutcome> {
  try {
    return await publishRun(cfg, req);
  } catch (e) {
    if (e instanceof PublishStop) return { status: "stopped", reason: e.message };
    throw e;
  }
}

async function publishRun(cfg: PublishConfig, req: Claimed): Promise<PublishOutcome> {
  const { rows } = await cfg.sql.query<{ installation_id: string; private_repo: unknown; public_repo: unknown; role: Role | null }>(
    `select i.installation_id, p.private_repo, p.public_repo, public.course_role_of(p.id, $2) as role
       from public.packages p join public.course_installations i on i.package_id = p.id where p.id = $1`, [req.package_id, req.by_user]);
  const c = rows[0];
  const working = c && coordsOf(c.private_repo);
  if (!c || !working) return { status: "stopped", reason: "This course isn't connected to GitHub" };
  if (!c.role) return { status: "stopped", reason: "Only course members publish" };
  // Private files in the public copy (door-c-v3 §3): nothing is published until they're gone.
  if (await openLeak(cfg.sql, req.package_id)) return { status: "stopped", reason: LEAK_PUBLISH_REASON };
  const installationId = Number(c.installation_id);
  const client = (repositories?: string[]) =>
    new GitHubClient(installationTokenSource({ appId: cfg.appId, privateKey: cfg.privateKey, installationId, repositories }));

  const wClient = client([working.repo]);
  const W = await wClient.getRefSha(working, "heads/main");
  if (!W) return { status: "stopped", reason: "The course's working copy can't be read" };
  const w = workingSide(wClient, working, W);

  let pubCoords = coordsOf(c.public_repo);
  let pClient = pubCoords ? client([pubCoords.repo]) : null;
  const pub = publicSide({
    coords: () => pubCoords,
    client: () => pClient,
    working: { client: wClient, coords: working },
    async create() {
      const owner = working.owner;
      const name = publicRepoName(working.repo);
      const any = client(); // creating a repository needs the installation's own token
      let created: RepoCoords;
      try {
        created = await any.generateFromTemplate({
          templateOwner: cfg.templateOwner, templateRepo: cfg.publicTemplate, owner, name, private: false,
          description: "Published with Alembic",
        });
      } catch (e) {
        // Already there (an earlier run made it and didn't record it, review M4): adopt it only if it is
        // public and was generated from the public template; never publish into an unrelated repository.
        if (!(e instanceof GitHubError && e.status === 422)) throw e;
        const existing = await client([name]).getRepo({ owner, repo: name });
        const template = `${cfg.templateOwner}/${cfg.publicTemplate}`.toLowerCase();
        const { rows: taken } = await cfg.sql.query<{ id: string }>(
          `select id from public.packages where id <> $1 and lower(public_repo->>'owner') = lower($2) and lower(public_repo->>'name') = lower($3)`,
          [req.package_id, owner, name]);
        if (!existing || existing.private || existing.template?.toLowerCase() !== template || taken.length) {
          throw new PublishStop(`A repository named ${owner}/${name} already exists and isn't this course's public copy. Rename or remove it on GitHub, then publish again.`);
        }
        created = { owner, repo: name };
      }
      pubCoords = created;
      await cfg.sql.query(`update public.packages set public_repo = $2::text::jsonb where id = $1`,
        [req.package_id, JSON.stringify({ owner: created.owner, name: created.repo })]);
      pClient = client([created.repo]);
      for (const ms of [500, 1000, 2000, 3000, 4000, 5000, 8000, 0]) {
        const head = await pClient.getRefSha(created, "heads/main").catch(() => null);
        if (head) return head;
        if (ms === 0) break;
        await new Promise((r) => setTimeout(r, ms));
      }
      throw new Error("the new public repository did not become ready");
    },
  });

  // No content checks here: what a course says (copying, answer keys, quality) is Coursewerk's to check, and whether
  // a file is public depends only on where it is (owner rulings 2026-10-30, FD-09). Publish keeps its safety checks
  // (figures, raw HTML) and the profile's structure rules.
  const checks: UnitCheck[] = [];

  const store = new SqlPublishStore(cfg.sql, {
    async readPublic(sha, path) {
      const pc = pClient, co = pubCoords;
      if (!pc || !co) return null;
      const bytes = await pc.getFileBytesAtRef(co, path, sha);
      if (bytes === null) return null;
      const f = classifyBytes(bytes);
      return "text" in f ? { text: f.text } : "binary";
    },
  });
  const choices = parse<{ publishAnyway?: unknown; approveAndPublish?: unknown; hold?: unknown; shown?: unknown; visibility?: unknown; removeOnly?: unknown }>(req.choices) ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return runPublish(
    {
      runId: req.id, packageId: req.package_id, by: req.by_user, role: c.role,
      choices: { publishAnyway: list(choices.publishAnyway), approveAndPublish: list(choices.approveAndPublish) },
      // The Publish dialog's choices (course-map-v3 V5, §6.1): what was held back, what it showed, and that it was made
      // under the visibility rule; or a removal-only Publish (V5 "take it off now"). The job re-checks every one.
      ...publishOptions(choices),
      generated: await siteBuildFiles(cfg),
      // Raw HTML in course text: the clean copy, read with the orz-markdown the site renders with (round 5 H1).
      cleanMarkdown: (_path, text) => cleanRawHtml(text, (src) => md.parse(src, {}) as unknown as MdToken[], (src) => md.render(src)),
      stillHeld: async () => (await cfg.sql.query(
        `select 1 from public.publish_requests where id = $1 and status = 'running' and started_at = $2::text::timestamptz`,
        [req.id, req.started_at])).rows.length > 0,
    },
    w, pub, store, checks,
  );
}

/** A request's Publish-dialog options as the job takes them (anything malformed is dropped: the job's defaults apply). */
export function publishOptions(choices: { hold?: unknown; shown?: unknown; visibility?: unknown; removeOnly?: unknown }): { hold?: string[]; shown?: string[]; visibility?: 2; removeOnly?: string[] } {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null);
  const removeOnly = list(choices.removeOnly);
  if (removeOnly) return { removeOnly };
  const hold = list(choices.hold);
  const shown = list(choices.shown);
  return { ...(hold ? { hold } : {}), ...(shown ? { shown } : {}), ...(choices.visibility === 2 ? { visibility: 2 as const } : {}) };
}

/** The working repo pinned at W (every read is at that commit). */
function workingSide(client: GitHubClient, coords: RepoCoords, W: string): WorkingSide {
  const read = treeReader(client, coords); // one archive, or blob by blob for a big course (RC.11, RC.18)
  return {
    async head() { return W; },
    async listTree(sha) {
      const t = await client.listTreeEntries(coords, sha);
      return { entries: t.entries.map((e): TreeEntry => ({ path: e.path, mode: e.mode, type: e.type, blobSha: e.sha })), truncated: t.truncated };
    },
    async readFile(sha, path) {
      const bytes = await read(sha, path);
      return bytes === null ? null : classifyBytes(bytes);
    },
  };
}

function publicSide(o: {
  coords(): RepoCoords | null;
  client(): GitHubClient | null;
  working: { client: GitHubClient; coords: RepoCoords };
  create(): Promise<string>;
}): PublicSide {
  const need = () => {
    const c = o.client(), co = o.coords();
    if (!c || !co) throw new Error("the public repository doesn't exist yet");
    return { c, co };
  };
  let pubRead: ReturnType<typeof treeReader> | null = null;
  const readPub = (sha: string, path: string) => {
    const { c, co } = need();
    pubRead ??= treeReader(c, co);
    return pubRead(sha, path);
  };
  const tree = async (sha: string) => {
    const { c, co } = need();
    const t = await c.listTreeEntries(co, sha);
    return { entries: t.entries.map((e): TreeEntry => ({ path: e.path, mode: e.mode, type: e.type, blobSha: e.sha })), truncated: t.truncated };
  };
  return {
    async head() {
      const c = o.client(), co = o.coords();
      return c && co ? c.getRefSha(co, "heads/main") : null;
    },
    create: () => o.create(),
    listTree: tree,
    async readText(sha, path) {
      const bytes = await readPub(sha, path);
      if (bytes === null) return null;
      const f = classifyBytes(bytes);
      return "text" in f ? f.text : null;
    },
    async recentCommits(limit) {
      const { c, co } = need();
      return (await c.listCommits(co, { perPage: limit })).map((x) => ({ sha: x.sha, message: x.message }));
    },
    async changedPaths(from, to) {
      const { c, co } = need();
      try {
        return (await c.compareCommits(co, from, to)).map((x) => x.path);
      } catch (e) {
        if (!(e instanceof CompareIncompleteError)) throw e;
        // Compare the two trees whole instead (blob ids).
        const [a, b] = await Promise.all([tree(from), tree(to)]);
        const blobs = (t: typeof a) => new Map(t.entries.filter((x) => x.type === "blob").map((x) => [x.path, x.blobSha]));
        const ma = blobs(a), mb = blobs(b);
        return [...new Set([...ma.keys(), ...mb.keys()])].filter((p) => ma.get(p) !== mb.get(p));
      }
    },
    async commit(i) {
      const { c, co } = need();
      // A file kept by blob id from the WORKING repo (a binary asset) isn't in the public repo yet: copy its bytes.
      const present = new Set((await tree(i.expectedHead)).entries.map((e) => e.blobSha));
      const files: ChainFile[] = [];
      for (const f of i.files) {
        if (f.delete) files.push({ path: f.path, content: null });
        else if (f.text !== undefined) files.push({ path: f.path, content: f.text });
        else if (f.blobSha && present.has(f.blobSha)) files.push({ path: f.path, blobSha: f.blobSha });
        else if (f.blobSha) {
          const bytes = await o.working.client.getBlob(o.working.coords, f.blobSha);
          files.push({ path: f.path, content: Buffer.from(bytes).toString("base64"), encoding: "base64" });
        }
      }
      return (await c.commitChain({ coords: co, branch: "main", expectedHead: i.expectedHead, steps: [{ message: i.message, files }] })).head;
    },
  };
}

/**
 * The site build the public template carries (`.alembic/`, `.gitignore`; never
 * `.github/`, which Publish doesn't touch), read without any token (the
 * template is public) and kept for an hour. Binary files are skipped.
 */
let siteBuild: { at: number; files: Promise<Record<string, string>> } | null = null;
const SITE_BUILD_TTL_MS = 60 * 60_000;
function siteBuildFiles(cfg: PublishConfig): Promise<Record<string, string>> {
  if (siteBuild && Date.now() - siteBuild.at < SITE_BUILD_TTL_MS) return siteBuild.files;
  const files = (async () => {
    const coords = { owner: cfg.templateOwner, repo: cfg.publicTemplate };
    const tree = await fetchPublicTree(coords, "main");
    if (!tree || tree.truncated) throw new Error("the public template can't be read");
    const out: Record<string, string> = {};
    for (const path of tree.paths) {
      if (path === "alembic.json" || path.startsWith(".github/") || !isPublishGenerated(path)) continue;
      const bytes = await fetchPublicRepoBytes(coords, path, "main");
      if (!bytes) continue;
      const f = classifyBytes(bytes);
      if ("text" in f) out[path] = f.text;
    }
    return out;
  })();
  siteBuild = { at: Date.now(), files };
  files.catch(() => { siteBuild = null; });
  return files;
}
