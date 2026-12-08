/**
 * Test support for the sandbox side of conversations (agent-relay.test.ts, agent-sync.conversation.test.ts): a local
 * stand-in for Alembic's agent endpoints, with a course whose history is kept commit by commit. Shapes follow the real
 * routes (apps/web/src/app/api/agent/…, agent-endpoint.ts, agent-conversations.ts `inboxPoll`/`streamBatch`), and the
 * stream endpoint enforces the real bounds so a relay that breaks them fails here. No key, no box, no database.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { pullArchive, type PullFile } from "./agent-sync";
import { CONVERSATION_LIMITS } from "./agent-conversations";

export const blobSha = (b: Uint8Array) => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");
export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

type File = string | Uint8Array;
export type InboxItem = { id: number; type: string; [k: string]: unknown };
export interface StreamBatch { at: number; status: number; bytes: number; events: Array<{ kind: string; turnId: string; payload: Record<string, unknown> }>; deltas: Array<{ turnId: string; kind: string; text?: string }>; raw: string }

export interface FakeAlembic {
  base: string;
  course: Map<string, File>;
  head(): string;
  /** Change the course (a co-author's save, a Keep landing): a new commit. */
  commit(change: (c: Map<string, File>) => void): string;
  inbox: InboxItem[];
  push(item: Omit<InboxItem, "id">): number;
  polls: number[];
  /** The `kept` items the relay said it applied (`applied=` on a poll), in order. */
  applied: number[];
  ended: boolean;
  batches: StreamBatch[];
  /** Answer the next N stream posts with 429 (Retry-After as given); with `when`, only the posts it picks count. */
  rateLimit(n: number, retryAfter?: string, when?: (b: Pick<StreamBatch, "events" | "deltas">) => boolean): void;
  /** Answer the next N inbox polls with 429 (one open long poll per job), Retry-After as given (none: null). */
  inboxBusy(n: number, retryAfter?: string | null): void;
  /** When each inbox poll came, and its status. */
  pollLog: Array<{ at: number; status: number }>;
  drafts: Array<Record<string, unknown>>;
  /** When each draft hand-in came (as `drafts`). */
  draftAt: number[];
  refuseDraft: string | null;
  handins: Array<Record<string, unknown>>;
  /** Inside a conversation, `changesets` answers as the draft does. */
  conversation: boolean;
  /** Paths the assistant may not read (403), as `readable` refuses. */
  unreadable: Set<string>;
  pulls: number;
  headers: string[];
  close(): Promise<void>;
  events(): StreamBatch["events"];
  deltas(): StreamBatch["deltas"];
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const json = (res: ServerResponse, status: number, o: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(o));
};

export async function fakeAlembic(initial: Record<string, File>): Promise<FakeAlembic> {
  const course = new Map<string, File>(Object.entries(initial));
  const commits: Array<Map<string, File>> = [new Map(course)];
  const headOf = (n: number) => createHash("sha1").update(`commit ${n}`).digest("hex");
  let limited = 0;
  let retryAfter = "1";
  let limitWhen: ((b: Pick<StreamBatch, "events" | "deltas">) => boolean) | undefined;
  let inboxBusy = 0;
  let inboxRetryAfter: string | null = "1";
  const f: FakeAlembic = {
    base: "",
    course,
    head: () => headOf(commits.length - 1),
    commit(change) { change(course); commits.push(new Map(course)); return f.head(); },
    inbox: [],
    push(item) { const id = (f.inbox.at(-1)?.id ?? 0) + 1; f.inbox.push({ ...item, id } as InboxItem); return id; },
    polls: [],
    applied: [],
    ended: false,
    batches: [],
    rateLimit(n, ra = "1", when) { limited = n; retryAfter = ra; limitWhen = when; },
    inboxBusy(n, ra = "1") { inboxBusy = n; inboxRetryAfter = ra; },
    pollLog: [],
    drafts: [],
    draftAt: [],
    refuseDraft: null,
    handins: [],
    conversation: true,
    unreadable: new Set(),
    pulls: 0,
    headers: [],
    close: () => new Promise<void>((r) => server.close(() => r())),
    events: () => f.batches.filter((b) => b.status === 201).flatMap((b) => b.events),
    deltas: () => f.batches.filter((b) => b.status === 201).flatMap((b) => b.deltas),
  };
  const draftReply = (b: Record<string, unknown>) => (f.refuseDraft
    ? { status: 409, body: { changesetId: b["changesetId"], status: "refused", reason: f.refuseDraft } }
    : { status: 202, body: { changesetId: b["changesetId"], status: "draft", draftId: "draft-aaaaaaaaaaaa", files: 1 } });

  const server: Server = createServer(async (req, res) => {
    f.headers.push(`${req.headers["x-alembic-sandbox"]}|${req.headers["x-alembic-job"]}|${req.headers["x-alembic-job-secret"]}`);
    const u = new URL(req.url ?? "/", "http://x");
    const p = u.pathname;
    try {
      if (req.method === "GET" && p === "/api/agent/inbox") {
        const after = Number(u.searchParams.get("after") ?? "0");
        if (inboxBusy > 0) {
          inboxBusy--;
          f.pollLog.push({ at: Date.now(), status: 429 });
          return json(res, 429, { error: "a poll is already open" }, inboxRetryAfter === null ? {} : { "retry-after": inboxRetryAfter });
        }
        f.pollLog.push({ at: Date.now(), status: 200 });
        f.polls.push(after);
        for (const x of (u.searchParams.get("applied") ?? "").split(",")) if (/^[0-9]+$/.test(x)) f.applied.push(Number(x));
        const until = Date.now() + Math.min(Number(u.searchParams.get("wait") ?? "0"), 25) * 1000;
        for (;;) {
          if (f.ended) return json(res, 200, { cursor: after, end: true, items: [{ id: after, type: "end" }] });
          const items = f.inbox.filter((i) => i.id > after).slice(0, 20);
          if (items.length || Date.now() >= until || req.destroyed) return json(res, 200, { cursor: items.length ? items.at(-1)!.id : after, items });
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      if (req.method === "POST" && p === "/api/agent/stream") {
        const raw = await body(req);
        const bytes = Buffer.byteLength(raw, "utf8");
        let b: { events?: StreamBatch["events"]; deltas?: StreamBatch["deltas"] } = {};
        try { b = JSON.parse(raw); } catch { /* recorded as refused */ }
        const events = b.events ?? [];
        const deltas = b.deltas ?? [];
        let status = 201;
        if (limited > 0 && Array.isArray(events) && Array.isArray(deltas) && (!limitWhen || limitWhen({ events, deltas }))) { limited--; status = 429; }
        else if (!Array.isArray(events) || events.length > CONVERSATION_LIMITS.eventsPerBatch || !Array.isArray(deltas) || deltas.length > CONVERSATION_LIMITS.deltasPerBatch || bytes > CONVERSATION_LIMITS.batchBytes) status = 400;
        else if (events.some((e) => Buffer.byteLength(JSON.stringify(e.payload ?? {}), "utf8") > 64 * 1024)) status = 400;
        f.batches.push({ at: Date.now(), status, bytes, events, deltas, raw });
        if (status === 429) return json(res, 429, { error: "slow down" }, { "retry-after": retryAfter });
        if (status === 400) return json(res, 400, { error: "a bad batch" });
        return json(res, 201, { stored: events.length });
      }
      if (req.method === "POST" && p === "/api/agent/draft") {
        const b = JSON.parse(await body(req)) as Record<string, unknown>;
        f.drafts.push(b);
        f.draftAt.push(Date.now());
        const r = draftReply(b);
        return json(res, r.status, r.body);
      }
      if (req.method === "POST" && p === "/api/agent/changesets") {
        const b = JSON.parse(await body(req)) as Record<string, unknown>;
        f.handins.push(b);
        if (f.conversation) { f.drafts.push(b); const r = draftReply(b); return json(res, r.status, r.body); }
        return json(res, 202, { changesetId: b["changesetId"], status: "queued" });
      }
      if (req.method === "GET" && p.startsWith("/api/agent/changesets/")) return json(res, 200, { status: "done" });
      if (req.method === "GET" && p === "/api/agent/changes") {
        const since = u.searchParams.get("since") ?? "";
        const at = commits.findIndex((_, i) => headOf(i) === since);
        if (at < 0) return json(res, 400, { error: "since: a commit of this course's history" });
        const old = commits[at]!;
        const files: Array<{ path: string; status: string }> = [];
        for (const [path, v] of course) {
          if (f.unreadable.has(path)) continue;
          const was = old.get(path);
          if (was === undefined) files.push({ path, status: "added" });
          else if (typeof v === "string" ? v !== was : typeof was === "string" || blobSha(v) !== blobSha(was)) files.push({ path, status: "modified" });
        }
        for (const path of old.keys()) if (!course.has(path) && !f.unreadable.has(path)) files.push({ path, status: "removed" });
        return json(res, 200, { head: f.head(), files, answers: [], decisions: [] });
      }
      if (req.method === "GET" && p === "/api/agent/file") {
        const path = u.searchParams.get("path") ?? "";
        if (f.unreadable.has(path)) return json(res, 403, { error: "the assistant can't read this file" });
        const v = course.get(path);
        if (v === undefined) return json(res, 404, { error: "no such file" });
        if (typeof v !== "string") return json(res, 415, { error: "not a text file" });
        return json(res, 200, { path, head: f.head(), version: sha256(v), text: v });
      }
      if (req.method === "GET" && p === "/api/agent/private-file") {
        const v = course.get(u.searchParams.get("path") ?? "");
        if (!(v instanceof Uint8Array)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { "content-type": "application/octet-stream" });
        return res.end(Buffer.from(v));
      }
      if (req.method === "GET" && p === "/api/agent/pull") {
        f.pulls++;
        const files: PullFile[] = [...course].filter(([path]) => !f.unreadable.has(path)).map(([path, v]) => (typeof v === "string" ? { path, kind: "text", text: v }
          : path.startsWith("private/files/") ? { path, kind: "later", blob: blobSha(v), size: v.length } : { path, kind: "blob", bytes: v, blob: blobSha(v) }));
        const a = pullArchive(f.head(), files, { records: ["private/coursewerk"], media: ["png", "jpg", "svg", "pdf"] });
        res.writeHead(200, { "content-type": "application/gzip" });
        return res.end(Buffer.from(a.gz));
      }
      res.writeHead(404);
      res.end();
    } catch (e) {
      json(res, 500, { error: String(e) });
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  f.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return f;
}
