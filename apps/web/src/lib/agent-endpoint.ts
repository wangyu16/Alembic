import "server-only";
/**
 * The agent endpoints (agent-runtime-v3 §2, §4, §11, §14, §15; C4 step 2b). Every request carries the agent token
 * (added by the sandbox's outbound layer, never seen by the agent); it is refused unless the token's job is the
 * session's running job for the same course and the person who asked is still an editor. The agent gets no route of
 * its own around the write path: its changes are queued as `changeset` rows and committed by the course committer,
 * which checks them again (K1.34–K1.37).
 */
import { createHash } from "node:crypto";
import {
  appliedAppend, chapterSlugOf, DRAFT_LIMITS, questionsReplaced, fetchSealId, saveToDraft, openForJob, parseEvent, parseProgressLine, PROGRESS_LIMITS, someoneTyping, parseHandIn, pullArchive, sandboxKeyHash, SqlQueueStore, verifyAgentToken, HANDIN_LIMITS,
  type PullFile,
  type AgentClaims, type AgentKey, type DigestQuestion, type HandIn, type RowFile, type SqlClient,
} from "@alembic/package-ops";
import { assistantReleaseFor, canWritePath, isPrivateFilesPath, MB, PRIVATE_FILE_HARD_MAX_MB, definitionOf, fileKind, harnessFor, isRecordsPath, profileFor, SITE_TYPES, siteTypeKeyOf, taskRequest, taskScopeOf, type Harness, isServerOnlyPath, normalizePath, type Role } from "@alembic/package-contract";
import { treeReader, TreeTooManyFilesError } from "@alembic/github-bridge";
import { storeFigure } from "@/lib/store-figure";
import { directDb } from "@/lib/db";
import { courseRepo } from "@/lib/course-v3";

/** `conversationId`: the job is a conversation's (assistant-sessions-v3): its hand-ins become the draft, never queued. */
export type AgentCtx = { claims: AgentClaims; invoker: Role; rightsCap: "co-author" | null; sessionState: string; sql: SqlClient; conversationId: string | null };
export type Reply = { status: number; body: Record<string, unknown> };
const fail = (status: number, reason: string): Reply => ({ status, body: { error: reason } });
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const RANK: Record<string, number> = { owner: 3, deputy: 2, "co-author": 1 };

/** The agent keys: `ALEMBIC_AGENT_KEYS="kid:base64secret,kid2:base64secret"` (rotation: several at once). */
export function agentKeys(): AgentKey[] {
  return (process.env["ALEMBIC_AGENT_KEYS"] ?? "").split(",").map((p) => p.trim()).filter(Boolean).flatMap((p) => {
    const at = p.indexOf(":");
    if (at <= 0) return [];
    const secret = Buffer.from(p.slice(at + 1), "base64");
    return secret.length >= 32 ? [{ kid: p.slice(0, at), secret: new Uint8Array(secret) }] : [];
  });
}

/**
 * The job a sandbox acts for (agent-runtime §18): the sandbox's own key (put in by its provider's outbound proxy; the
 * agent holds only a placeholder) and the job it names, which must be running in that sandbox. Returns the job's
 * claims and its sealed gateway key, or null.
 */
export async function sandboxJob(req: Request, sql: SqlClient): Promise<{ claims: AgentClaims; sealed: string | null; fetchSealed: string | null; tools: string[]; job: JobRow } | null> {
  const key = req.headers.get("x-alembic-sandbox") ?? "";
  const job = req.headers.get("x-alembic-job") ?? "";
  // The job's own secret (only its course user can read it), so knowing a job id is never enough (attack round H1).
  const secret = req.headers.get("x-alembic-job-secret") ?? "";
  if (!/^[A-Za-z0-9_-]{32,200}$/.test(key) || !/^aj-[a-z0-9]{12}$/.test(job) || !/^[A-Za-z0-9_-]{32,100}$/.test(secret)) return null;
  const { rows } = await sql.query<{ package_id: string; session_id: string; invoker_id: string | null; sealed: string | null; fetch_sealed: string | null; tools: string[] | null } & JobRow>(
    `select j.package_id, j.session_id, j.invoker_id::text as invoker_id, j.gateway_key_sealed as sealed, j.fetch_key_sealed as fetch_sealed, j.tools,
            ${JOB_COLS}
       from public.agent_jobs j
       join public.agent_sessions s on s.id = j.session_id and s.package_id = j.package_id
       join public.agent_sandboxes b on b.ref = s.sandbox_ref and b.retired_at is null
      where j.id = $1 and j.status = 'running' and b.key_hash = $2 and j.job_secret_hash = $3
        -- The person who asked must still be an editor, for AI calls too (attack round B L2).
        and public.course_role_of(j.package_id, j.invoker_id) in ('owner', 'deputy', 'co-author')
        -- More jobs running in this sandbox than it may hold: no job can be told apart safely (C4 attack round L4).
        and (select count(*) from public.agent_jobs j2 join public.agent_sessions s2 on s2.id = j2.session_id
              where j2.status = 'running' and s2.sandbox_ref = b.ref) <= b.max_jobs`,
    [job, sandboxKeyHash(key), sandboxKeyHash(secret)],
  );
  const r = rows[0];
  if (!r || !r.invoker_id) return null;
  return { claims: { package_id: r.package_id, session_id: r.session_id, job_id: job, invoker_id: r.invoker_id }, sealed: r.sealed, fetchSealed: r.fetch_sealed, tools: r.tools ?? [], job: r };
}

/**
 * What agentAuth needs of the job, read in the same query as the job itself (assistant-sessions-v3 §19.3 #6: each
 * agent request was three round trips to the database before its own work; testing's VM is ≈ 70 ms from it).
 */
type JobRow = { status: string; rights_cap: string | null; invoker_id: string | null; state: string; kind: string; conversation_id: string | null; role: string | null };
const JOB_COLS = `j.status, j.rights_cap, j.invoker_id::text as invoker_id, s.state, j.kind, j.conversation_id, public.course_role_of(j.package_id, j.invoker_id) as role`;

/**
 * The job's context, or a refusal: from a sandbox (its key and a running job of its own, §18), or from an agent
 * token (§2). A Supabase login token is never accepted here (other key and audience).
 */
export async function agentAuth(req: Request): Promise<{ ok: true; ctx: AgentCtx } | { ok: false; reply: Reply }> {
  const sql = directDb();
  const keys = agentKeys();
  if (!sql || !keys.length) return { ok: false, reply: fail(503, "the assistant isn't available here") };
  return agentAuthWith(req, sql, keys);
}

/** agentAuth on a given database: one round trip (the sandbox's job with its session and the asker's role, or the token's). */
export async function agentAuthWith(req: Request, sql: SqlClient, keys: AgentKey[]): Promise<{ ok: true; ctx: AgentCtx } | { ok: false; reply: Reply }> {
  let c: AgentClaims;
  let j: JobRow | undefined;
  if (req.headers.get("x-alembic-sandbox")) {
    const sb = await sandboxJob(req, sql);
    if (!sb) return { ok: false, reply: fail(401, "this sandbox has no such running job") };
    c = sb.claims;
    j = sb.job;
  } else {
    const m = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.headers.get("authorization") ?? "");
    if (!m) return { ok: false, reply: fail(401, "no agent token") };
    const v = verifyAgentToken(m[1]!, keys);
    if (!v.ok) return { ok: false, reply: fail(401, `agent token: ${v.reason}`) };
    c = v.claims;
    j = (await sql.query<JobRow>(
      `select ${JOB_COLS}
         from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
        where j.id = $1 and j.session_id = $2 and j.package_id = $3 and s.package_id = $3`,
      [c.job_id, c.session_id, c.package_id],
    )).rows[0];
  }
  if (!j || j.status !== "running" || j.invoker_id !== c.invoker_id) return { ok: false, reply: fail(403, "this job isn't running") };
  let invoker: Role = j.role === "owner" || j.role === "deputy" || j.role === "co-author" ? j.role : "none";
  if (j.rights_cap === "co-author" && (RANK[invoker] ?? 0) > RANK["co-author"]!) invoker = "co-author";
  if (!(invoker in RANK)) return { ok: false, reply: fail(403, "the person who asked can't edit this course any more") };
  return { ok: true, ctx: { claims: c, invoker, rightsCap: j.rights_cap === "co-author" ? "co-author" : null, sessionState: j.state, sql, conversationId: j.kind === "conversation" ? j.conversation_id : null } };
}

type Registry = { id: string; package_id: string; job_id: string; status: string; queue_row_id: string | null; reason: string | null };

async function setStatus(sql: SqlClient, id: string, status: string, reason: string | null = null, queueRow: string | null = null): Promise<void> {
  await sql.query(`update public.agent_changesets set status = $2, reason = $3, queue_row_id = coalesce($4::uuid, queue_row_id), updated_at = now() where id = $1`, [id, status, reason?.slice(0, 500) ?? null, queueRow]);
}

/** `POST /api/agent/changesets` */
export async function handIn(ctx: AgentCtx, raw: unknown): Promise<Reply> {
  const { sql, claims } = ctx;
  const parsed = parseHandIn(raw, ctx.invoker);
  if (!parsed.ok) return fail(400, parsed.reason);
  const h: HandIn = parsed.value;
  // In a conversation nothing lands until the person keeps it (§6): the hand-in, checked the same way, joins the draft.
  if (ctx.conversationId) return draftHandIn(ctx, h);

  // One record from first receipt (R-12): a repeat answers with what happened the first time.
  const ins = await sql.query<Registry>(
    `insert into public.agent_changesets (id, package_id, job_id, invoker_id, status, files, record_bytes)
     values ($1, $2, $3, $4::uuid, 'pending', $5, $6) on conflict (id) do nothing returning id`,
    [h.changesetId, claims.package_id, claims.job_id, claims.invoker_id, h.files.length + h.figures.length + h.appends.length, h.recordBytes],
  );
  if (!ins.rows.length) {
    const { rows } = await sql.query<Registry>(`select id, package_id, job_id, status, queue_row_id::text, reason from public.agent_changesets where id = $1`, [h.changesetId]);
    const r = rows[0];
    if (!r || r.package_id !== claims.package_id || r.job_id !== claims.job_id) return fail(409, "that changesetId is in use");
    return { status: 200, body: { changesetId: r.id, status: r.status, ...(r.reason ? { reason: r.reason } : {}), repeat: true } };
  }
  const refuse = async (reason: string): Promise<Reply> => { await setStatus(sql, h.changesetId, "refused", reason); return { status: 409, body: { changesetId: h.changesetId, status: "refused", reason } }; };

  if (ctx.sessionState === "paused:owner" || ctx.sessionState === "paused:handout") return refuse("the assistant is paused for this course");
  const course = await sql.query<{ archived: boolean }>(`select archived_at is not null as archived from public.packages where id = $1`, [claims.package_id]);
  if (course.rows[0]?.archived !== false) return refuse("the course is read-only");

  // Budgets per job and hour (C4 attack round M2, M3; §14.5): hand-ins, records hand-ins and bytes, open proposals.
  const hour = await sql.query<{ n: number; rec: number; bytes: string; proposals: number }>(
    `select count(*)::int as n,
            count(*) filter (where record_bytes > 0)::int as rec,
            coalesce(sum(record_bytes), 0)::text as bytes,
            (select count(*)::int from public.needs_you y where y.package_id = $2 and y.kind = 'approve' and y.state in ('waiting','shown')
               and y.payload->>'from' = 'assistant' and y.payload->>'jobId' = $1) as proposals
       from public.agent_changesets where job_id = $1 and created_at > now() - interval '1 hour' and id <> $3`,
    [claims.job_id, claims.package_id, h.changesetId],
  );
  const used = hour.rows[0]!;
  if (used.n >= HANDIN_LIMITS.handInsPerHour) return refuse("too many hand-ins this hour; try again later");
  if (h.recordBytes > 0 && (used.rec >= HANDIN_LIMITS.recordHandInsPerHour || Number(used.bytes) + h.recordBytes > HANDIN_LIMITS.recordBytesPerHour)) {
    return refuse("too many records this hour; try again later");
  }
  if (h.courseOps.length && used.proposals + h.courseOps.length > HANDIN_LIMITS.openProposals) return refuse("too many proposals are waiting for the owner; wait for them to be decided");

  // The question digest (§14.1, §15 M5): raised at receipt, deduped by changesetId; a new digest replaces the
  // unanswered questions of the old one; over 20 open question items the questions are refused, never queued.
  if (h.questions.length) {
    const open = await sql.query<{ n: number }>(
      `select count(*)::int as n from public.needs_you where package_id = $1 and kind = 'question' and origin = 'agent' and state in ('waiting','shown') and $2::uuid = any (addressed_to) and coalesce(payload->>'digest','') <> 'true'`,
      [claims.package_id, claims.invoker_id],
    );
    if ((open.rows[0]?.n ?? 0) + 1 > HANDIN_LIMITS.openQuestions) return refuse("too many open questions for this person; wait for answers");
    await replaceOpenQuestions(ctx, h);
    await sql.query(
      `select public.needs_you_raise($1, 'question', 'agent', $2, $3::text::jsonb, null, null, false, array[$4::uuid], false)`,
      [claims.package_id, `digest:${h.changesetId}`, JSON.stringify({ digest: true, changesetId: h.changesetId, jobId: claims.job_id, sessionId: claims.session_id, questions: h.questions }), claims.invoker_id],
    );
  }

  await raiseProposals(ctx, h.changesetId, h.courseOps);

  const files: RowFile[] = [...h.files];
  // Figures go through exactly a person's upload path: the checks, the blob, the ledger (counted against the asker
  // and the course), with the agent's rights capped by its asker's (§11.1, R.20).
  for (const fig of h.figures) {
    const stored = await storeFigure({
      sql, packageId: claims.package_id, uploader: claims.invoker_id, role: ctx.invoker, path: fig.path, bytes: fig.bytes, baseBlob: fig.baseBlob,
      mayWrite: (p) => { try { return canWritePath("agent", p, { invoker: ctx.invoker }); } catch { return false; } },
    });
    if (!stored.ok) return refuse(`${fig.path}: ${stored.message}`);
    files.push({ path: stored.path, baseVersion: null, text: null, blob: { sha: stored.sha, size: stored.size }, baseBlob: fig.baseBlob });
  }
  return landFiles(ctx, h.changesetId, { files, appends: h.appends, proposals: h.courseOps.length, dependsOn: h.dependsOn }, refuse);
}

/**
 * The open questions a new digest replaces (owner 2026-12-03; digest-scope.ts): a job on one chapter (its request's
 * scope line) replaces that chapter's unanswered questions, the course-wide ones and any it asks again; the other
 * chapters' questions stay. A job on the whole course (or with no scope) replaces every unanswered question, as before.
 * Answered questions stay, whatever the scope: a digest keeps its answered questions and the others not replaced, and is
 * superseded once it has no unanswered question left. A question answered meanwhile is never taken out (checked in the
 * same statement).
 */
async function replaceOpenQuestions(ctx: AgentCtx, h: HandIn): Promise<void> {
  const { sql, claims } = ctx;
  const job = (await sql.query<{ task: string | null }>(`select task from public.agent_jobs where id = $1`, [claims.job_id])).rows[0];
  const scope = taskScopeOf(job?.task ?? "");
  if (!scope || scope.kind === "course") {
    await sql.query(
      `update public.needs_you set state = 'superseded' where package_id = $1 and kind = 'question' and origin = 'agent' and state in ('waiting','shown') and $2::uuid = any (addressed_to) and payload->>'digest' = 'true'`,
      [claims.package_id, claims.invoker_id],
    );
    return;
  }
  const open = await sql.query<{ id: string; questions: DigestQuestion[] | null; answered: string[] | null }>(
    `select id::text, payload->'questions' as questions, array(select jsonb_object_keys(coalesce(answer->'answers', '{}'::jsonb))) as answered
       from public.needs_you where package_id = $1 and kind = 'question' and origin = 'agent' and state in ('waiting','shown') and $2::uuid = any (addressed_to) and payload->>'digest' = 'true'`,
    [claims.package_id, claims.invoker_id],
  );
  if (!open.rows.length) return;
  // The course's own type maps a path to its chapter (its layout); a type this Alembic doesn't carry: the default's.
  const type = (await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [claims.package_id])).rows[0];
  let def: ReturnType<typeof definitionOf> | undefined;
  try { def = SITE_TYPES.has(siteTypeKeyOf(type)) ? definitionOf(type) : undefined; } catch { def = undefined; }
  const chapterOf = (p: string) => { try { return chapterSlugOf(p, def); } catch { return null; } };
  const rows = open.rows.map((r) => ({ id: r.id, questions: Array.isArray(r.questions) ? r.questions : [], answered: r.answered ?? [] }));
  for (const r of questionsReplaced(rows, h.questions, scope, chapterOf)) {
    await sql.query(
      `update public.needs_you n
          set payload = jsonb_set(n.payload, '{questions}', coalesce((
                select jsonb_agg(x.q order by x.o) from jsonb_array_elements(n.payload->'questions') with ordinality x(q, o)
                 where not (x.q->>'id' = any ($3::text[]) and not (coalesce(n.answer->'answers', '{}'::jsonb) ? (x.q->>'id')))), '[]'::jsonb))
                || jsonb_build_object('replaced', coalesce(n.payload->'replaced', '[]'::jsonb) || coalesce((
                select jsonb_agg(jsonb_build_object('id', x.q->>'id', 'by', $4::text)) from jsonb_array_elements(n.payload->'questions') x(q)
                 where x.q->>'id' = any ($3::text[]) and not (coalesce(n.answer->'answers', '{}'::jsonb) ? (x.q->>'id'))), '[]'::jsonb)),
              state = case when not exists (
                select 1 from jsonb_array_elements(n.payload->'questions') x(q)
                 where not (x.q->>'id' = any ($3::text[])) and not (coalesce(n.answer->'answers', '{}'::jsonb) ? (x.q->>'id'))) then 'superseded' else n.state end
        where n.id = $1::uuid and n.package_id = $2 and n.state in ('waiting','shown')`,
      [r.id, claims.package_id, r.replace, h.changesetId],
    );
  }
}

/**
 * A hand-in inside a conversation (assistant-sessions-v3 §6): checked exactly as a hand-in (parseHandIn: the agent's
 * write rights capped by the person's; figures through the upload path at once), then folded into the conversation's
 * one rolling draft. Nothing is queued: the person keeps it or not. Questions become lines in the conversation (its
 * starter alone reads them, §7.1), never a Needs-you item (every member reads those). Bounded per hour.
 */
async function draftHandIn(ctx: AgentCtx, h: HandIn): Promise<Reply> {
  const { sql, claims } = ctx;
  const conversationId = ctx.conversationId!;
  const refuse = (reason: string): Reply => ({ status: 409, body: { changesetId: h.changesetId, status: "refused", reason } });
  if (ctx.sessionState === "paused:owner" || ctx.sessionState === "paused:handout") return refuse("the assistant is paused for this course");
  const course = await sql.query<{ archived: boolean }>(`select archived_at is not null as archived from public.packages where id = $1`, [claims.package_id]);
  if (course.rows[0]?.archived !== false) return refuse("the course is read-only");
  const n = (await sql.query<{ n: number }>(
    `update public.agent_conversations
        set draft_window_n = case when draft_window_at > now() - interval '1 hour' then draft_window_n + 1 else 1 end,
            draft_window_at = case when draft_window_at > now() - interval '1 hour' then draft_window_at else now() end
      where id = $1 and state <> 'ended' returning draft_window_n as n`, [conversationId])).rows[0]?.n;
  if (n === undefined) return refuse("the conversation has ended");
  if (n > DRAFT_LIMITS.updatesPerHour) return refuse("too many hand-ins this hour; try again later");
  if (h.questions.length) {
    const turn = (await sql.query<{ id: string }>(`select id from public.agent_turns where conversation_id = $1 and status = 'working'`, [conversationId])).rows[0];
    await sql.query(`insert into public.agent_session_events (session_id, job_id, conversation_id, turn_id, kind, payload) values ($1, $2, $3, $4, 'question', $5::text::jsonb)`,
      [claims.session_id, claims.job_id, conversationId, turn?.id ?? null, JSON.stringify({ changesetId: h.changesetId, questions: h.questions })]);
  }
  const files: RowFile[] = [...h.files];
  for (const fig of h.figures) {
    const stored = await storeFigure({
      sql, packageId: claims.package_id, uploader: claims.invoker_id, role: ctx.invoker, path: fig.path, bytes: fig.bytes, baseBlob: fig.baseBlob,
      mayWrite: (p) => { try { return canWritePath("agent", p, { invoker: ctx.invoker }); } catch { return false; } },
    });
    if (!stored.ok) return refuse(`${fig.path}: ${stored.message}`);
    files.push({ path: stored.path, baseVersion: null, text: null, blob: { sha: stored.sha, size: stored.size }, baseBlob: fig.baseBlob });
  }
  if (!files.length && !h.appends.length && !h.courseOps.length) return { status: 202, body: { changesetId: h.changesetId, status: "draft", files: 0 } };
  // Proposals stay within the hand-in's bound (phase 4 attack round L2): those of this conversation still waiting for the
  // owner or deputy, with the draft's own (checked again at Keep).
  const openProposals = h.courseOps.length ? await openProposalsOf(sql, claims.package_id, claims.job_id) : 0;
  const saved = await saveToDraft(sql, { conversationId, packageId: claims.package_id, jobId: claims.job_id, invokerId: claims.invoker_id }, { files, appends: h.appends, courseOps: h.courseOps }, { openProposals });
  if (!saved.ok) return refuse(saved.reason);
  return { status: 202, body: { changesetId: h.changesetId, status: "draft", draftId: saved.draftId, files: saved.files, reason: "set aside: the person keeps or discards it" } };
}

/** The assistant's proposals of this job still waiting for the owner or deputy (the hand-in's `openProposals` bound). */
export async function openProposalsOf(sql: SqlClient, packageId: string, jobId: string): Promise<number> {
  const { rows } = await sql.query<{ n: number }>(
    `select count(*)::int as n from public.needs_you y where y.package_id = $1 and y.kind = 'approve' and y.state in ('waiting','shown')
        and y.payload->>'from' = 'assistant' and y.payload->>'jobId' = $2`, [packageId, jobId]);
  return rows[0]?.n ?? 0;
}

/** Course operations are proposals (§11.2): one approve item each, for the owner and deputy (the licence: the owner). */
async function raiseProposals(ctx: AgentCtx, changesetId: string, courseOps: HandIn["courseOps"]): Promise<void> {
  const { sql, claims } = ctx;
  const h = { changesetId, courseOps };
  if (h.courseOps.length) {
    const leads = await sql.query<{ user_id: string; role: string }>(
      // The owner and the current deputies (a deputy is a co-author with a running `deputy_until`).
      `select owner_id::text as user_id, 'owner' as role from public.packages where id = $1
       union select user_id::text, case when role = 'owner' then 'owner' else 'deputy' end from public.course_members
        where package_id = $1 and (role = 'owner' or (deputy_until is not null and deputy_until > now()))`,
      [claims.package_id],
    );
    for (const [k, op] of h.courseOps.entries()) {
      const to = leads.rows.filter((l) => op.op !== "setLicense" || l.role === "owner").map((l) => l.user_id);
      await sql.query(
        `select public.needs_you_raise($1, 'approve', 'platform', $2, $3::text::jsonb, null, null, false, $4::uuid[], false)`,
        [claims.package_id, `agent-op:${h.changesetId}:${k}`, JSON.stringify({ from: "assistant", action: op, changesetId: h.changesetId, jobId: claims.job_id, invokerId: claims.invoker_id }), to],
      );
    }
  }
}

/**
 * The landing half of a hand-in, shared with Keep (a conversation's draft, §6): records logs' appends applied to the
 * course's copy, the records' size budgets, the change it depends on, the typing wait, then the queue (the committer
 * checks it all again). `refuse` records the refusal and answers it.
 */
export async function landFiles(ctx: AgentCtx, changesetId: string, input: { files: RowFile[]; appends: HandIn["appends"]; proposals: number; dependsOn: string | null; keptBy?: string }, refuse: (reason: string) => Promise<Reply>): Promise<Reply> {
  const { sql, claims } = ctx;
  const files = [...input.files];
  const h = { changesetId, appends: input.appends, dependsOn: input.dependsOn, courseOps: { length: input.proposals } };
  if (h.appends.length) {
    const course = await courseRepo(claims.package_id);
    if (!course) return refuse("the course's files can't be reached now; try again");
    const head = await course.repo.head();
    for (const a of h.appends) {
      const current = await course.repo.readFile(head, a.path);
      const text = appliedAppend(current, current === null ? null : sha(current), a);
      if (text === null) return refuse(`${a.path}: the log changed since it was read; read it again`);
      files.push({ path: a.path, baseVersion: a.baseVersion, text });
    }
  }

  // Records' size budgets (§13, §14 "public records"; C4 attack round M3): public records at most 1 MB in all, a site's
  // records at most 50 MB, measured on the course's tree with this hand-in's records at their new sizes.
  const recordWrites = files.filter((f) => isRecordsPath(f.path) && typeof f.text === "string");
  if (recordWrites.length) {
    const course = await courseRepo(claims.package_id);
    if (!course) return refuse("the course's files can't be reached now; try again");
    const head = await course.repo.head();
    const tree = await course.client.listTreeEntries({ owner: course.owner, repo: course.name }, head);
    if (tree.truncated) return refuse("the course has too many files to check its records");
    const size = new Map(tree.entries.filter((e) => e.type === "blob" && isRecordsPath(e.path)).map((e) => [e.path, e.size ?? 0]));
    for (const f of recordWrites) size.set(f.path, Buffer.byteLength(f.text!, "utf8"));
    let all = 0, pub = 0;
    for (const [p, n] of size) { all += n; if (!p.startsWith("private/")) pub += n; }
    // Records handed in but not yet in the course count too (round 2, L3): sent together they can't pass the caps.
    const pending = await sql.query<{ b: string }>(
      `select coalesce(sum(record_bytes), 0)::text as b from public.agent_changesets where package_id = $1 and status = 'queued' and id <> $2`,
      [claims.package_id, h.changesetId]);
    all += Number(pending.rows[0]?.b ?? 0);
    pub += Number(pending.rows[0]?.b ?? 0);
    if (pub > HANDIN_LIMITS.publicRecordBytes) return refuse("the public records would be larger than 1 MB in all");
    if (all > HANDIN_LIMITS.siteRecordBytes) return refuse("the records would be larger than 200 MB in all");
  }

  if (!files.length) {
    await setStatus(sql, h.changesetId, h.courseOps.length ? "proposed" : "done");
    return { status: 202, body: { changesetId: h.changesetId, status: h.courseOps.length ? "proposed" : "done" } };
  }

  let dependsOnRow: string | null = null;
  if (h.dependsOn) {
    const { rows } = await sql.query<Registry>(`select id, package_id, job_id, status, queue_row_id::text, reason from public.agent_changesets where id = $1 and job_id = $2`, [h.dependsOn, claims.job_id]);
    const d = rows[0];
    if (!d || d.package_id !== claims.package_id) return refuse("hand in the change this one depends on first");
    if (d.status === "refused" || d.status === "failed") return refuse("the change this one depends on didn't land");
    dependsOnRow = d.queue_row_id;
    if (!dependsOnRow && d.status !== "done" && d.status !== "proposed" && d.status !== "pending") return refuse("hand in the change this one depends on first");
  }
  // A job started from the course type's update task brings the course up to the pinned release: once its change
  // lands, the course records that release (D5/D6). From the server's pin and the job's own request, never what the job says.
  const harness = await upgradeHarness(sql, claims.job_id);
  const payload = { files, ...(ctx.rightsCap ? { rightsCap: ctx.rightsCap } : {}), ...(harness ? { harness } : {}), summary: "Changes by the assistant" };
  // A person typing in one of its files: the hand-in waits (§4.1); records-only hand-ins never do (§14.5). A Keep is
  // never held by its own person's saves: their open page is held by the kept event instead (save speed, 2026-12-08).
  const contentPaths = files.filter((f) => !isRecordsPath(f.path)).flatMap((f) => (f.movedFrom ? [f.path, f.movedFrom] : [f.path]));
  const afterPending = h.dependsOn !== null && dependsOnRow === null && (await sql.query<{ s: string }>(`select status as s from public.agent_changesets where id = $1`, [h.dependsOn])).rows[0]?.s === "pending";
  if (afterPending || (await someoneTyping(sql, claims.package_id, contentPaths, { exceptActor: input.keptBy ?? null }))) {
    await sql.query(`update public.agent_changesets set status = 'pending', depends_on = $2, pending_payload = $3::text::jsonb, pending_paths = $4, updated_at = now() where id = $1`,
      [h.changesetId, h.dependsOn, JSON.stringify(payload), contentPaths]);
    return { status: 202, body: { changesetId: h.changesetId, status: "pending", reason: "someone is typing in one of these pages; it goes in once they pause" } };
  }
  const rowId = await new SqlQueueStore(sql).insert({
    packageId: claims.package_id, kind: "changeset", idem: h.changesetId, invokerId: claims.invoker_id,
    payload,
    dependsOn: dependsOnRow,
  });
  await sql.query(`update public.agent_changesets set depends_on = $2 where id = $1`, [h.changesetId, h.dependsOn]);
  await setStatus(sql, h.changesetId, "queued", null, rowId);
  return { status: 202, body: { changesetId: h.changesetId, status: "queued" } };
}

/** The course's own type key, from its projected settings (none recorded: the default type). */
async function courseTypeKey(sql: SqlClient, packageId: string): Promise<string> {
  const { rows } = await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [packageId]);
  return siteTypeKeyOf(rows[0]);
}

/** The release to record when this job is the course type's offered task (the update), else null. */
async function upgradeHarness(sql: SqlClient, jobId: string): Promise<Harness | null> {
  const { rows } = await sql.query<{ task: string; package_id: string }>(`select task, package_id from public.agent_jobs where id = $1`, [jobId]);
  if (!rows[0]) return null;
  // The course's own type's release and offered task (a type this Alembic doesn't carry has neither).
  const key = await courseTypeKey(sql, rows[0].package_id);
  const def = SITE_TYPES.get(key)?.definition;
  const release = def ? assistantReleaseFor(key, process.env["ALEMBIC_ASSISTANT_PINS"]) : null;
  const offer = def?.tasks?.find((t) => t.offer);
  if (!def || !release || !offer) return null;
  return rows[0].task === taskRequest(offer) ? harnessFor(release, def) : null;
}

/** `GET /api/agent/changesets/:id`: only this job's (R-9); the queue's outcome is copied into the registry. */
export async function changesetStatus(ctx: AgentCtx, id: string): Promise<Reply> {
  const { rows } = await ctx.sql.query<Registry & { q_status: string | null; q_result: { reason?: string } | null; q_error: string | null }>(
    `select c.id, c.package_id, c.job_id, c.status, c.queue_row_id::text, c.reason, q.status as q_status, q.result as q_result, q.last_error as q_error
       from public.agent_changesets c left join public.write_queue q on q.id = c.queue_row_id
      where c.id = $1 and c.job_id = $2 and c.package_id = $3`,
    [id, ctx.claims.job_id, ctx.claims.package_id],
  );
  const r = rows[0];
  if (!r) return fail(404, "no such changeset in this job");
  let status = r.status, reason = r.reason;
  if (r.status === "queued" && r.q_status && ["done", "refused", "failed", "bounced"].includes(r.q_status)) {
    status = r.q_status === "bounced" ? "refused" : r.q_status;
    reason = r.q_result?.reason ?? r.q_error ?? null;
    await setStatus(ctx.sql, r.id, status, reason);
  }
  return { status: 200, body: { changesetId: r.id, status, ...(reason ? { reason } : {}) } };
}

/** `POST /api/agent/events` (§4.4): closed kinds, ≤ 64 KiB, at most 120 a minute per session; the server numbers them. */
export async function postEvent(ctx: AgentCtx, raw: unknown): Promise<Reply> {
  const e = parseEvent(raw);
  if (!e.ok) return fail(400, e.reason);
  const { rows } = await ctx.sql.query<{ n: number }>(`select count(*)::int as n from public.agent_session_events where session_id = $1 and at > now() - interval '1 minute'`, [ctx.claims.session_id]);
  if ((rows[0]?.n ?? 0) >= 120) return fail(429, "at most 120 events a minute");
  const ins = await ctx.sql.query<{ seq: string }>(
    `insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, $3, $4::text::jsonb) returning seq::text`,
    [ctx.claims.session_id, ctx.claims.job_id, e.value.kind, JSON.stringify(e.value.payload)],
  );
  return { status: 201, body: { seq: Number(ins.rows[0]!.seq) } };
}

/**
 * `POST /api/agent/progress` (`alembic progress "<text>"`, owner 2026-12-01): one plain line for the person's growing
 * progress list, only from the running job (agentAuth), at most PROGRESS_LIMITS a minute and per job. Stored as a
 * `progress` event with `line: true`; who may read it is the events' own rule (a job's lines: the course's members; a
 * conversation's: only its starter, assistant-sessions-v3 §16).
 */
export async function postProgress(ctx: AgentCtx, raw: unknown): Promise<Reply> {
  const p = parseProgressLine(raw);
  if (!p.ok) return fail(400, p.reason);
  const { rows } = await ctx.sql.query<{ minute: number; all: number }>(
    `select count(*) filter (where at > now() - interval '1 minute')::int as minute, count(*)::int as all
       from public.agent_session_events where job_id = $1 and kind = 'progress' and payload->>'line' = 'true'`, [ctx.claims.job_id]);
  if ((rows[0]?.minute ?? 0) >= PROGRESS_LIMITS.perMinute) return fail(429, `at most ${PROGRESS_LIMITS.perMinute} progress lines a minute`);
  if ((rows[0]?.all ?? 0) >= PROGRESS_LIMITS.perJob) return fail(429, `at most ${PROGRESS_LIMITS.perJob} progress lines in one job`);
  const ins = await ctx.sql.query<{ seq: string }>(
    `insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, 'progress', $3::text::jsonb) returning seq::text`,
    [ctx.claims.session_id, ctx.claims.job_id, JSON.stringify({ text: p.value.text, line: true })]);
  return { status: 201, body: { seq: Number(ins.rows[0]!.seq) } };
}

/** May the agent read this file? Everything a member reads, except what only the server holds (source pointers, notes). */
function readable(path: string): boolean {
  return !isServerOnlyPath(path) && !path.startsWith("private/sources/");
}

/**
 * `GET /api/agent/file?path=`: the head's text of a file, with its version; the version is remembered with the
 * commit, so a later hand-in made from it can be combined with others' edits (the committer's merge base).
 */
export async function readFile(ctx: AgentCtx, rawPath: string): Promise<Reply> {
  let path: string;
  try { path = normalizePath(rawPath); } catch { return fail(400, "not a path"); }
  if (!readable(path)) return fail(403, "the assistant can't read this file");
  const course = await courseRepo(ctx.claims.package_id);
  if (!course) return fail(503, "the course's files can't be reached now; try again");
  const head = await course.repo.head();
  if (fileKind(path) !== "text") return fail(415, "not a text file");
  const text = await course.repo.readFile(head, path);
  if (text === null) return fail(404, "no such file");
  const version = sha(text);
  await ctx.sql.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`, [ctx.claims.package_id, path, version, head]);
  return { status: 200, body: { path, head, version, text } };
}

/** The most a pull may carry (the archive is built in memory). */
const PULL_MAX_BYTES = 300 * 1024 * 1024; // owner 2026-11-07 (was 200 MB): above the records cap with room for the course itself
/** The teacher's own files in a pull (owner 2026-12-05): each at most, and all of them at most. */
export const PULL_PRIVATE_FILE_MAX = PRIVATE_FILE_HARD_MAX_MB * MB; // the largest a course can hold (owner 2026-12-05: whole textbooks)
export const PULL_PRIVATE_TOTAL_MAX = 300 * 1024 * 1024;

/** Which of the course's private files (private/files/) a pull carries: each within its limit, in order until the total's. */
export function privateFilesForPull(entries: ReadonlyArray<{ path: string; type: string; size?: number }>): Set<string> {
  let budget = PULL_PRIVATE_TOTAL_MAX;
  const out = new Set<string>();
  for (const e of entries) {
    if (e.type !== "blob" || !isPrivateFilesPath(e.path) || (e.size ?? 0) > PULL_PRIVATE_FILE_MAX) continue;
    if ((e.size ?? 0) > budget) continue;
    budget -= e.size ?? 0;
    out.add(e.path);
  }
  return out;
}
/** Without its one archive, the most files a pull reads one by one (each is a GitHub request). */
const PULL_BLOB_READS_MAX = 400;

/**
 * `GET /api/agent/pull` (§21): the whole course at its head for \`alembic pull\`, as one archive with its manifest.
 * Only what \`alembic read\` may read; each text file's version is remembered with the commit (as a read does), so a
 * later push based on it is combined with others' edits.
 */
export async function pullCourse(ctx: AgentCtx): Promise<{ ok: true; gz: Uint8Array; head: string; files: number } | { ok: false; reply: Reply }> {
  const course = await courseRepo(ctx.claims.package_id);
  if (!course) return { ok: false, reply: fail(503, "the course's files can't be reached now; try again") };
  const coords = { owner: course.owner, repo: course.name };
  const head = await course.repo.head();
  const listing = await course.client.listTreeEntries(coords, head);
  if (listing.truncated) return { ok: false, reply: fail(413, "the course is too large to pull whole; read its files one by one") };
  // The teacher's own files (Private → files, any kind: owner 2026-12-05, "the agent should be granted the access to the
  // whole course package") come too, as references the assistant reads (PDFs and pictures open in its Read tool):
  // each up to PULL_PRIVATE_FILE_MAX, PULL_PRIVATE_TOTAL_MAX in all (in the listing's order past that); a push never sends
  // them back unchanged (the pull's manifest names their blobs). Other non-text files stay out, as before.
  const privateWanted = privateFilesForPull(listing.entries);
  // The private files are named in the archive, never carried: the pull fetches each on its own (privateFileForAgent),
  // so a few textbooks never sit in this server's memory at once (owner 2026-12-05).
  const wanted = listing.entries.filter((e) => e.type === "blob" && readable(e.path) && fileKind(e.path) !== null && fileKind(e.path) !== "file" && !privateWanted.has(e.path));
  const later = listing.entries.filter((e) => e.type === "blob" && privateWanted.has(e.path));
  if (wanted.reduce((n, e) => n + (e.size ?? 0), 0) > PULL_MAX_BYTES) return { ok: false, reply: fail(413, "the course is too large to pull whole; read its files one by one") };
  // As one archive up to the pull's own limit: past the reader's default (80 MB) it read file by file, which outlasted
  // the job's proxy (502) once General Chemistry's records grew to 84 MB (2026-11-05).
  // Never file by file past a few hundred: General Chemistry's ~8,500 record files spent the installation's hourly
  // allowance when its archive once failed, and every pull after it refused (2026-11-07).
  const read = treeReader(course.client, coords, { archiveMaxBytes: PULL_MAX_BYTES, blobReadsMax: PULL_BLOB_READS_MAX, skip: isPrivateFilesPath });
  const files: PullFile[] = [];
  for (const e of wanted) {
    let bytes: Uint8Array | null;
    try {
      bytes = await read(head, e.path);
    } catch (err) {
      if (err instanceof TreeTooManyFilesError) return { ok: false, reply: fail(503, "the course can't be fetched as one right now; try again in a few minutes") };
      throw err;
    }
    if (!bytes) continue;
    files.push(fileKind(e.path) === "text" ? { path: e.path, kind: "text", text: new TextDecoder().decode(bytes) } : { path: e.path, kind: "blob", bytes, blob: e.sha });
  }
  for (const e of later) files.push({ path: e.path, kind: "later", blob: e.sha, size: e.size ?? 0 });
  // The course's own type's records folders (a type this Alembic doesn't carry: none) and Alembic's figure kinds.
  const key = await courseTypeKey(ctx.sql, ctx.claims.package_id);
  const profile = SITE_TYPES.has(key) ? profileFor({ type: key }) : null;
  const a = pullArchive(head, files, { records: profile?.recordsFolders ?? [], media: Object.keys((profile ?? profileFor(null)).media) });
  if (a.versions.length) {
    await ctx.sql.query(
      `insert into public.doc_versions (package_id, path, version, commit_sha) select $1, p, v, $4 from unnest($2::text[], $3::text[]) as t(p, v) on conflict do nothing`,
      [ctx.claims.package_id, a.versions.map((v) => v.path), a.versions.map((v) => v.version), head],
    );
  }
  return { ok: true, gz: a.gz, head, files: a.fileCount };
}

/**
 * \`GET /api/agent/private-file?path=\`: one of the teacher's private files, as its bytes, for \`alembic pull\` (owner
 * 2026-12-05: the assistant reads textbooks, articles and the teacher's documents). Only a path under private/files/ at
 * the head, within PULL_PRIVATE_FILE_MAX; read like a person's download (one file in memory at a time).
 */
export async function privateFileForAgent(ctx: AgentCtx, rawPath: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reply: Reply }> {
  let path: string;
  try { path = normalizePath(rawPath); } catch { return { ok: false, reply: fail(400, "not a path") }; }
  if (!isPrivateFilesPath(path)) return { ok: false, reply: fail(403, "only the teacher's private files are fetched this way") };
  const course = await courseRepo(ctx.claims.package_id);
  if (!course) return { ok: false, reply: fail(503, "the course's files can't be reached now; try again") };
  const coords = { owner: course.owner, repo: course.name };
  const head = await course.repo.head();
  const entry = (await course.client.listTreeEntries(coords, head)).entries.find((e) => e.type === "blob" && e.path === path);
  if (!entry) return { ok: false, reply: fail(404, "no such file") };
  if ((entry.size ?? 0) > PULL_PRIVATE_FILE_MAX) return { ok: false, reply: fail(413, "that file is too large to fetch") };
  return { ok: true, bytes: await course.client.getBlob(coords, entry.sha) };
}

/**
 * `GET /api/agent/changes?since=<commit>` (R.24, §15 M6): the files changed since a commit of the course's own
 * history (at most 300; more → read the files), and the answers to this session's questions.
 */
export async function catchUp(ctx: AgentCtx, since: string | null): Promise<Reply> {
  const course = await courseRepo(ctx.claims.package_id);
  if (!course) return fail(503, "the course's files can't be reached now; try again");
  const head = await course.repo.head();
  let files: Array<{ path: string; status: string }> | "too-much" = [];
  if (since) {
    if (!/^[0-9a-f]{40}$/.test(since) || !(await course.client.isAncestor({ owner: course.owner, repo: course.name }, since, head))) return fail(400, "since: a commit of this course's history");
    try {
      files = (await course.client.compareCommits({ owner: course.owner, repo: course.name }, since, head)).filter((f) => readable(f.path));
    } catch {
      files = "too-much";
    }
    if (Array.isArray(files) && files.length > 300) files = "too-much";
  }
  // This course's digests with any answer (a digest answered in part stays open, §22), each answer with who gave it,
  // their own words and when; and the people's decisions on the assistant's proposed course changes (§12 M3).
  const digests = await ctx.sql.query<{ id: string; payload: Record<string, unknown>; answer: { answers?: Record<string, { answer: string; words?: string; by?: string; at?: string; via?: string; exceptions?: Record<string, string> } | string> } | null; answered_at: string | null; answered_by: string | null }>(
    `select id::text, payload, answer, answered_at::text, answered_by::text from public.needs_you
      where package_id = $1 and kind = 'question' and origin = 'agent' and payload->>'sessionId' = $2 and answer is not null
      order by answered_at desc limit 50`,
    [ctx.claims.package_id, ctx.claims.session_id],
  );
  const decisions = await ctx.sql.query<{ id: string; payload: Record<string, unknown>; answer: { decision?: string } | null; answered_at: string; answered_by: string | null }>(
    `select n.id::text, n.payload, n.answer, n.answered_at::text, n.answered_by::text from public.needs_you n
      join public.agent_jobs j on j.id = n.payload->>'jobId' and j.session_id = $2
      where n.package_id = $1 and n.kind = 'approve' and n.payload->>'from' = 'assistant' and n.state = 'answered'
      order by n.answered_at desc limit 50`,
    [ctx.claims.package_id, ctx.claims.session_id],
  );
  const people = new Set<string>();
  for (const d of digests.rows) for (const a of Object.values(d.answer?.answers ?? {})) if (typeof a === "object" && a.by) people.add(a.by);
  for (const d of decisions.rows) if (d.answered_by) people.add(d.answered_by);
  for (const d of digests.rows) if (d.answered_by) people.add(d.answered_by);
  const names = new Map<string, string>();
  if (people.size) {
    const r = await ctx.sql.query<{ id: string; name: string | null }>(`select id::text, coalesce(display_name, github_username) as name from public.profiles where id = any($1::uuid[])`, [[...people]]);
    for (const p of r.rows) names.set(p.id, p.name ?? "");
  }
  const person = (id: string | null | undefined) => (id ? { id, name: names.get(id) ?? "" } : null);
  const answers = digests.rows.flatMap((d) => Object.entries(d.answer?.answers ?? {}).map(([question, a]) => {
    // Older answers were plain strings, answered by the item's answerer. `exceptions`: a grouped question's (family
    // FC-16 v1 §3), place id → choice, as the person gave them.
    const v: { answer: string; words?: string; by?: string; at?: string; via?: string; exceptions?: Record<string, string> } = typeof a === "string" ? { answer: a, by: d.answered_by ?? undefined, at: d.answered_at ?? undefined } : a;
    const exceptions = v.exceptions && typeof v.exceptions === "object" && Object.keys(v.exceptions).length ? v.exceptions : null;
    return { item: d.id, changesetId: d.payload["changesetId"] ?? null, question, answer: v.answer, ...(v.words ? { words: v.words } : {}), ...(v.via ? { via: v.via } : {}), ...(exceptions ? { exceptions } : {}), by: person(v.by), at: v.at ?? d.answered_at };
  }));
  return {
    status: 200,
    body: {
      head,
      ...(files === "too-much" ? { tooMuch: "too much changed: read the files" } : { files }),
      answers,
      decisions: decisions.rows.map((d) => ({ item: d.id, changesetId: d.payload["changesetId"] ?? null, action: d.payload["action"] ?? null, decision: d.answer?.decision ?? null, by: person(d.answered_by), at: d.answered_at })),
    },
  };
}

/** The gateway key for an AI call from a sandbox (§18): opened from the job's sealed copy; never handed to the agent. */
export async function sandboxGatewayKey(req: Request): Promise<string | null> {
  const sql = directDb();
  if (!sql) return null;
  const sb = await sandboxJob(req, sql);
  return sb?.sealed ? openForJob(sb.sealed, sb.claims.job_id, agentKeys()) : null;
}

/**
 * The fetch key for a web read from a sandbox (C6, §23): the job's own, opened from its sealed copy; never handed to the
 * agent. Null: no such running job (or no key). `notGranted`: the job's grant (agent_jobs.tools) lacks `fetch`, whatever
 * its row holds (audit round 1 M2).
 */
export async function sandboxFetchKey(req: Request): Promise<{ key: string } | { notGranted: true } | null> {
  const sql = directDb();
  if (!sql) return null;
  const sb = await sandboxJob(req, sql);
  if (!sb) return null;
  if (!sb.tools.includes("fetch")) return { notGranted: true };
  const key = sb.fetchSealed ? openForJob(sb.fetchSealed, fetchSealId(sb.claims.job_id), agentKeys()) : null;
  return key ? { key } : null;
}
