/**
 * An Undo (any restore) reaches an open editor, and a stale editor can't silently put the undone text back
 * (assistant-sessions-v3 §22.6 #1). Over the real queue SQL (PGlite, service role) and a fake working repo; the
 * versions are recorded as the worker's committer records them (`recordLandedVersion`, the same helper), and a trigger
 * stands in for Realtime: it notes every row change of `doc_versions` the publication would send.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { drainCourse, ownLandedVersion, recordLandedVersion, SqlQueueStore, type QueueStore, type WorkingRepo } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";
import { adoptOwn, noteSending, noteSent, ownEchoText, takeRemote, versionState, type VersionState } from "./orz-editor/remote-version";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const PATH = "study-guide/gases.md";
const A = "# Gases\n\n## Pressure\n\nPressure is force per area.\n\n## Volume\n\nVolume is space.\n";
const KEPT = "## Kept by the assistant\n\nThe ideal gas law relates them.\n\n";
const B = A.replace("## Volume", `${KEPT}## Volume`); // the assistant's kept change: a new section

let db: PGlite;
let owner: string;
const sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)) };

function fakeRepo(initial: Record<string, string>): WorkingRepo & { file(p: string): string | null; headId(): string; history(p: string): Array<string | null> } {
  const id = (n: number) => createHash("sha1").update(`u${n}`).digest("hex");
  const commits = [{ sha: id(0), parent: null as string | null, files: new Map(Object.entries(initial)), message: "init" }];
  let head = id(0);
  const by = (s: string) => commits.find((c) => c.sha === s)!;
  return {
    async head() { return head; },
    async readFile(ref, p) { return by(ref).files.get(p) ?? null; },
    async recentCommits(n) { const out = []; let c: string | null = head; while (c && out.length < n) { const x = by(c); out.push({ sha: x.sha, message: x.message, byAlembic: false }); c = x.parent; } return out; },
    async isAncestor(commit, of) { let c: string | null = of; while (c) { if (c === commit) return true; c = by(c).parent; } return false; },
    async commitChain({ expectedHead, steps, beforeMove }) {
      if (expectedHead !== head) throw new Error("moved");
      let parent = head; let files = new Map(by(head).files); const shas: string[] = []; const staged: typeof commits = [];
      for (const s of steps) { files = new Map(files); for (const f of s.files) "blobSha" in f ? files.set(f.path, `blob:${f.blobSha}`) : f.content === null ? files.delete(f.path) : files.set(f.path, f.content); const sha = id(commits.length + staged.length); staged.push({ sha, parent, files, message: s.message }); shas.push(sha); parent = sha; }
      await beforeMove?.(shas);
      commits.push(...staged);
      head = parent; return { commitShas: shas, head };
    },
    file(p) { return by(head).files.get(p) ?? null; },
    headId() { return head; },
    history(p) { const out: Array<string | null> = []; let c: string | null = head; while (c) { const x = by(c); out.push(x.files.get(p) ?? null); c = x.parent; } return out; },
  };
}

/** The worker's store (committer-loop.ts): after a row is done, what the course now holds is recorded at the row's commit. */
function workerStore(repo: WorkingRepo): QueueStore {
  const store = new SqlQueueStore(sql);
  const payloads = new Map<string, Awaited<ReturnType<SqlQueueStore["next"]>>>();
  return {
    acquire: store.acquire.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store),
    async next(p, holder, fence) { const r = await store.next(p, holder, fence); if (r) payloads.set(r.id, r); return r; },
    async finish(i) {
      await store.finish(i);
      const res = i.result as { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | undefined;
      const head = res?.at ?? res?.head;
      const row = payloads.get(i.id);
      if (i.status !== "done" || !head || !row) return;
      const outcomeOf = new Map((res?.files ?? []).map((x) => [x.path, x.outcome]));
      for (const f of row.payload.files) {
        if (f.text === null) continue;
        const text = outcomeOf.get(f.path) === "landed" ? f.text : await repo.readFile(head, f.path);
        if (text !== null) await recordLandedVersion(sql, row.packageId, f.path, h(text), head);
      }
    },
    async baseText(p, path, version) {
      const { rows } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [p, path, version]);
      if (!rows[0]) return undefined;
      const t = await repo.readFile(rows[0].commit_sha, path);
      return t !== null && h(t) === version ? t : undefined;
    },
  };
}

/** What Realtime would send an editor listening to INSERT and UPDATE of this course's `doc_versions`. */
const events = async (pkg: string) =>
  (await db.query<{ op: string; version: string; commit_sha: string }>(`select op, version, commit_sha from version_events where package_id = $1 order by n`, [pkg])).rows;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  await db.query(`create table version_events (n serial, op text, package_id text, version text, commit_sha text)`);
  await db.query(`create function note_version() returns trigger language plpgsql as $$ begin insert into version_events (op, package_id, version, commit_sha) values (tg_op, new.package_id, new.version, new.commit_sha); return new; end $$`);
  await db.query(`create trigger note_version after insert or update on public.doc_versions for each row execute function note_version()`);
}, 90_000);
afterAll(async () => { await db?.close(); });

/** The page opened at A; the assistant's change B kept; then Undo in History (a restore of A's commit). */
async function keptThenUndone() {
  const pkg = await seedPackage(db, { owner });
  const repo = fakeRepo({ [PATH]: A });
  const c0 = repo.headId();
  await sql.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`, [pkg, PATH, h(A), c0]);
  const store = workerStore(repo);
  const q = new SqlQueueStore(sql);
  await q.insert({ packageId: pkg, kind: "sync", idem: "kept", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(A), text: B }], fromOpenEditor: false } });
  await drainCourse(pkg, "w1", store, repo);
  const c1 = repo.headId();
  expect(repo.file(PATH)).toBe(B);
  await q.insert({ packageId: pkg, kind: "restore", idem: "undo:x:study-guide/gases.md:1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: A, restoreOf: c0 }], summary: "Undid the assistant's change" } });
  await drainCourse(pkg, "w1", store, repo);
  const c2 = repo.headId();
  expect(repo.file(PATH)).toBe(A);
  return { pkg, repo, store, q, c0, c1, c2 };
}

describe("[AS.51] §22.6 #1: an Undo in History reaches an open editor; a stale editor never silently puts it back", () => {
  it("[AS.51a] [AS.51] the restore of an earlier text is a row change an open editor hears (its version moves to the Undo's commit)", async () => {
    const { pkg, c0, c1, c2 } = await keptThenUndone();
    const ev = await events(pkg);
    // The Keep was a new version (INSERT); the Undo brought back A, a version the page already had: an UPDATE to c2.
    expect(ev).toEqual([
      { op: "INSERT", version: h(A), commit_sha: c0 },
      { op: "INSERT", version: h(B), commit_sha: c1 },
      { op: "UPDATE", version: h(A), commit_sha: c2 },
    ]);
    const row = (await db.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [pkg, PATH, h(A)])).rows[0]!;
    expect(row.commit_sha).toBe(c2);
  });

  it("[AS.51b] [AS.51] control: the old statement (`on conflict do nothing`) sent nothing for the Undo, so the editor kept the undone text", async () => {
    const pkg = await seedPackage(db, { owner });
    const old = `insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`;
    await sql.query(old, [pkg, PATH, h(A), "0".repeat(40)]);
    await sql.query(old, [pkg, PATH, h(B), "1".repeat(40)]);
    await sql.query(old, [pkg, PATH, h(A), "2".repeat(40)]); // the Undo
    expect((await events(pkg)).map((e) => e.op)).toEqual(["INSERT", "INSERT"]);
    // The same landing recorded again at the same commit is no event (nothing changed).
    await recordLandedVersion(sql, pkg, PATH, h(A), "2".repeat(40));
    await recordLandedVersion(sql, pkg, PATH, h(A), "2".repeat(40));
    expect((await events(pkg)).map((e) => e.op)).toEqual(["INSERT", "INSERT", "UPDATE"]);
  });

  it("[AS.51c] [AS.51] the open editor listens to both INSERT and UPDATE of doc_versions", () => {
    const src = readFileSync(resolve(__dirname, "../app/workspace/[packageId]/(studio)/doc/[...path]/doc-editor.tsx"), "utf8");
    expect(src).toMatch(/event: "INSERT", schema: "public", table: "doc_versions"/);
    expect(src).toMatch(/event: "UPDATE", schema: "public", table: "doc_versions"/);
    // Every landing path of the worker records through the helper (no `on conflict do nothing` left for landings).
    for (const f of ["committer-loop.ts", "door-c-loop.ts"]) {
      const w = readFileSync(resolve(__dirname, "../../../worker/src", f), "utf8");
      expect(w).toMatch(/recordLandedVersion\(/);
      expect(w).not.toMatch(/insert into public\.doc_versions/);
    }
  });

  it("[AS.51d] [AS.51] a stale editor (still on the kept text) typing elsewhere: combined over the Undo, the undone section stays out", async () => {
    const { pkg, repo, store, q } = await keptThenUndone();
    const typed = B.replace("Volume is space.", "Volume is space. Typed later.");
    await q.insert({ packageId: pkg, kind: "sync", idem: "stale-1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: typed }], fromOpenEditor: true } });
    await drainCourse(pkg, "w1", store, repo);
    expect(repo.file(PATH)).toBe(A.replace("Volume is space.", "Volume is space. Typed later."));
    expect(repo.file(PATH)).not.toContain("Kept by the assistant");
  });

  it("[AS.51e] [AS.51] a stale editor typing inside the undone section: both kept (never landed over it), and the editor is told", async () => {
    const { pkg, repo, store, q, c2 } = await keptThenUndone();
    const typed = B.replace("The ideal gas law relates them.", "The ideal gas law relates them, PV = nRT.");
    const id = await q.insert({ packageId: pkg, kind: "sync", idem: "stale-2", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: typed }], fromOpenEditor: true } });
    await drainCourse(pkg, "w1", store, repo);
    const row = (await db.query<{ status: string; payload: { files: Array<{ path: string; text: string }> }; result: { head?: string; at?: string; files: Array<{ path: string; outcome: string }> } }>(`select status, payload, result from public.write_queue where id = $1`, [id])).rows[0]!;
    expect(row.result.files[0]!.outcome).toBe("both-changed");
    // The Undo's version is kept in the page's history (c2 is an ancestor of the head; the typist's text on top).
    expect(await repo.isAncestor!(c2, repo.headId())).toBe(true);
    expect(repo.history(PATH)).toContain(A);
    // The editor hears "both kept", not just "Saved": the course holds its text on top, as a Both-changed outcome.
    const own = await ownLandedVersion(row, PATH, async () => true);
    expect(own).toMatchObject({ version: h(typed), both: true });
  });
});

/**
 * The live sequence of 2026-12-08 on testing (course "BV7 sync test", page study-guide/gases.md; write_queue rows
 * 1225-1230): tab A saves the page, the assistant's change is kept, Undo in History, B saves, B restores an earlier
 * version, A types a word and saves. A is an open editor driven by the editor's own rule (remote-version.ts: what
 * applyRemote does with a version that comes in, what a landed save does to its base), fed every version-row change in
 * order (what Realtime sends: the trigger above), reading each version's text at its commit as readVersionAction does;
 * its saves are the editor's payload (the screen and `baseVersion` = its base) through the real committer.
 */
const V0 = "# Gases\n\n## Objectives\n\n*What a student can do after this chapter.*\n\n## First section\n\nStart writing here.\n";
const V1 = V0.replace("Start writing here.", "Start writing here. Gases fill their container and are described by pressure, volume, temperature and amount.");
const PARA = "\nThe kinetic molecular theory explains gas behavior in terms of moving particles.\n";
const V2 = V1 + PARA; // the assistant's change, kept
const BOYLE = "Plain edit from tab B: Boyle's law relates pressure and volume.";
const V3 = V1.replace("described by pressure", `described by ${BOYLE}pressure`); // B's plain save

type Rule = { take: typeof takeRemote; sent: typeof noteSent; adopt: typeof adoptOwn };
/** The rule at f7601965 (deployed to testing): any text equal to the one last sent was taken as our own echo. */
const OLD_RULE: Rule = {
  take(s, r, local) {
    if (r.version === s.base) return { kind: "same" };
    if (r.text === s.lastSent) { s.base = r.version; s.baseText = r.text; return { kind: "echo" }; }
    const out = takeRemote({ ...s, lastSent: null }, r, local);
    if (out.kind === "show") { s.base = r.version; s.baseText = r.text; }
    return out;
  },
  sent(s, text) { s.lastSent = text; },
  adopt(s, landed, text, sentFrom) {
    if (s.base !== sentFrom && s.base !== landed.version) return false;
    s.base = landed.version; s.baseText = text; s.lastSent = text; return true;
  },
};
const NEW_RULE: Rule = { take: takeRemote, sent: noteSent, adopt: adoptOwn };

class OpenEditor {
  vs: VersionState;
  screen: string;
  have: string;
  heard = 0;
  /** Versions read from the course (the doc-editor's readVersionAction). */
  reads = 0;
  /** Live updates taken as our own latest save without a read (doc-editor's `ownEcho`, save speed 2026-12-08). */
  echoesUnread = 0;
  constructor(private pkg: string, private repo: ReturnType<typeof fakeRepo>, private rule: Rule, text: string, commit: string, private shortcut = false, private echoFirst = false) {
    this.vs = versionState(h(text), text);
    this.screen = text;
    this.have = commit;
  }
  /** Every version-row change since the last call, as doc-editor's listener + readVersionAction + applyRemote take them. */
  async hear(): Promise<void> {
    const ev = await events(this.pkg);
    for (const e of ev.slice(this.heard)) {
      if (e.commit_sha === this.have) continue;
      const own = this.shortcut ? ownEchoText(this.vs, e.version) : null;
      let text: string;
      if (own === null) {
        if (await this.repo.isAncestor!(e.commit_sha, this.have)) continue; // an older commit than the screen's
        const read = await this.repo.readFile(e.commit_sha, PATH);
        this.reads++;
        if (read === null || h(read) !== e.version) continue;
        text = read;
      } else {
        text = own;
        this.echoesUnread++;
      }
      this.have = e.commit_sha;
      const r = this.rule.take(this.vs, { text, version: e.version }, this.screen);
      if (r.kind === "show") this.screen = r.text;
    }
    this.heard = ev.length;
  }
  /** Type, then Save now: the editor's payload through the committer, then what the landed save does to the base. */
  async save(q: SqlQueueStore, store: QueueStore, typed: string, idem: string): Promise<void> {
    this.screen = typed;
    const sentFrom = this.vs.base;
    const takenAt = this.vs.taken;
    if (this.shortcut) noteSending(this.vs, typed, h(typed));
    const id = await q.insert({ packageId: this.pkg, kind: "sync", idem, actorId: owner, payload: { files: [{ path: PATH, baseVersion: sentFrom, text: typed }], fromOpenEditor: true } });
    await drainCourse(this.pkg, "w1", store, this.repo);
    // The live update of this save can arrive before the editor's wait answers (as measured on testing).
    if (this.echoFirst) await this.hear();
    const row = (await db.query<{ status: string; payload: { files: Array<{ path: string; text: string }> }; result: { head?: string; at?: string; files: Array<{ path: string; outcome: string }> } }>(`select status, payload, result from public.write_queue where id = $1`, [id])).rows[0]!;
    const own = await ownLandedVersion(row, PATH, async () => true);
    if (own && this.rule.adopt(this.vs, own, typed, sentFrom, takenAt) && own.commit) this.have = own.commit;
    this.rule.sent(this.vs, typed, takenAt);
    await this.hear();
  }
}

async function liveSequence(rule: Rule, shortcut = false, echoFirst = false) {
  const pkg = await seedPackage(db, { owner });
  const repo = fakeRepo({ [PATH]: V0 });
  const c0 = repo.headId();
  await recordLandedVersion(sql, pkg, PATH, h(V0), c0);
  const store = workerStore(repo);
  const q = new SqlQueueStore(sql);
  const a = new OpenEditor(pkg, repo, rule, V0, c0, shortcut, echoFirst);
  await a.hear();
  // 1225: A types the first sentence and saves.
  await a.save(q, store, V1, "a-1");
  const cA = repo.headId();
  expect(repo.file(PATH)).toBe(V1);
  // 1226: the assistant's change is kept (from B's panel): A gets the paragraph.
  await q.insert({ packageId: pkg, kind: "sync", idem: "keep", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(V1), text: V2 }], fromOpenEditor: false } });
  await drainCourse(pkg, "w1", store, repo);
  await a.hear();
  expect(a.screen).toBe(V2);
  // 1227: B, History, "Undo this assistant change" (a restore of A's commit).
  await q.insert({ packageId: pkg, kind: "restore", idem: "undo:k:study-guide/gases.md:1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(V2), text: V1, restoreOf: cA }], summary: "Undid the assistant's change" } });
  await drainCourse(pkg, "w1", store, repo);
  await a.hear();
  const afterUndo = a.screen;
  // 1228: B's plain save, from the Undo's version.
  await q.insert({ packageId: pkg, kind: "sync", idem: "b-1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(V1), text: V3 }], fromOpenEditor: true } });
  await drainCourse(pkg, "w1", store, repo);
  await a.hear();
  const afterB = a.screen;
  // 1229: B, History, Restore of the earlier version (A's).
  await q.insert({ packageId: pkg, kind: "restore", idem: "restore-1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(V3), text: V1, restoreOf: cA }], summary: "Restored an earlier version" } });
  await drainCourse(pkg, "w1", store, repo);
  await a.hear();
  const afterRestore = a.screen;
  const baseSent = a.vs.base;
  // 1230: A types one word and saves now.
  await a.save(q, store, a.screen.replace("Start writing here.", "Start writing here now."), "a-2");
  return { afterUndo, afterB, afterRestore, baseSent, course: repo.file(PATH)!, history: repo.history(PATH), reads: a.reads, echoesUnread: a.echoesUnread };
}

describe("[AS.53] §22.7: an Undo or a restore that brings back a text this editor saved reaches it, and its next save keeps them", () => {
  it("[AS.53a] [AS.53] the live sequence (save, Keep, Undo, B saves, Restore, A types a word): A follows each, the course keeps the Undo and the Restore", async () => {
    const r = await liveSequence(NEW_RULE);
    expect(r.afterUndo).toBe(V1);                  // the Undo reached A (it brought back A's own earlier text)
    expect(r.afterB).toBe(V3);                     // B's save, without the undone paragraph
    expect(r.afterRestore).toBe(V1);               // the Restore reached A
    expect(r.baseSent).toBe(h(V1));                // and A's base names the text on its screen
    expect(r.course).toBe(V1.replace("Start writing here.", "Start writing here now."));
    expect(r.course).not.toContain("kinetic molecular");
    expect(r.course).not.toContain("Boyle");
  });

  it("[AS.53b] [AS.53] control: the rule at f7601965 reproduces the live loss (the Undo taken as A's own echo, the stale tab's save landed whole)", async () => {
    const r = await liveSequence(OLD_RULE);
    expect(r.afterUndo).toBe(V2);                  // "A never updated"
    expect(r.afterB).toContain("kinetic molecular"); // "B plain save reached A (combined with A's stale text)"
    expect(r.afterB).toContain("Boyle");
    expect(r.afterRestore).toBe(r.afterB);         // "A never updated"
    expect(r.baseSent).toBe(h(V1));                // base names the restored text, the screen holds another
    expect(r.course).toContain("kinetic molecular"); // the undone paragraph back
    expect(r.course).toContain("Boyle");             // and the text the Restore removed
  });

  it("[AS.53d] [AS.53] save speed (2026-12-08): with its own latest save's live update taken without a read, the live sequence ends exactly as AS.53a; only that echo goes unread", async () => {
    const plain = await liveSequence(NEW_RULE, false, true);
    const fast = await liveSequence(NEW_RULE, true, true);
    expect({ ...fast, reads: 0, echoesUnread: 0 }).toEqual({ ...plain, reads: 0, echoesUnread: 0 });
    expect(fast.afterUndo).toBe(V1);   // the Undo that brought back A's own text is read and shown, never taken as its echo
    expect(fast.afterB).toBe(V3);
    expect(fast.afterRestore).toBe(V1);
    expect(fast.course).not.toContain("kinetic molecular");
    expect(fast.echoesUnread).toBeGreaterThanOrEqual(1);
    expect(fast.reads).toBe(plain.reads - fast.echoesUnread);
  });

  it("[AS.53e] [AS.53] the own-echo shortcut: only our latest save's version, and only while nothing of anyone else's came in since it was sent", () => {
    const s = versionState(h(V1), V1);
    noteSending(s, V3, h(V3));
    expect(ownEchoText(s, h(V3))).toBe(V3);
    expect(ownEchoText(s, h(V2))).toBeNull();          // someone else's version: read
    expect(takeRemote(s, { text: V2, version: h(V2) }, V3).kind).toBe("show");
    expect(ownEchoText(s, h(V3))).toBeNull();          // our text coming back after another came in: read (an Undo)
    noteSending(s, V0, h(V0));
    expect(ownEchoText(s, h(V3))).toBeNull();          // an earlier save of ours: read (with its older-commit check)
    expect(ownEchoText(s, h(V0))).toBe(V0);
  });

  it("[AS.53c] [AS.53] the rule: our own echo still moves only the base; once another version came in, our earlier text coming back is shown", () => {
    const s = versionState(h(V0), V0);
    noteSent(s, V1, 0);
    expect(takeRemote(s, { text: V1, version: h(V1) }, V1)).toEqual({ kind: "echo" });
    expect(s.base).toBe(h(V1));
    expect(takeRemote(s, { text: V2, version: h(V2) }, V1)).toEqual({ kind: "show", text: V2 });
    expect(s.lastSent).toBeNull();
    expect(takeRemote(s, { text: V1, version: h(V1) }, V2)).toEqual({ kind: "show", text: V1 });
    expect(s.base).toBe(h(V1));
    // A save on its way while another version came in can't mark its echo afterwards, nor adopt its version.
    const t = versionState(h(V1), V1);
    const takenAt = t.taken;
    expect(takeRemote(t, { text: V2, version: h(V2) }, V1).kind).toBe("show");
    expect(takeRemote(t, { text: V1, version: h(V1) }, V2).kind).toBe("show"); // undone back to where the save went from
    noteSent(t, V3, takenAt);
    expect(t.lastSent).toBeNull();
    expect(adoptOwn(t, { version: h(V3) }, V3, h(V1), takenAt)).toBe(false);
  });
});
