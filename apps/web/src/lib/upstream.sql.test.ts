/** Adapt, Suggest back, Update available (migration 0079; docs/specs/v3/adapt-suggest-update-v3.md): the database rules. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string; // the original's owner
let deputy: string;
let coauthor: string;
let adopter: string; // owns the copy
let adopterCo: string;
let other: string; // a second adopter
let up: string; // the original
let copy: string;
let copy2: string;
let copy3: string;
const V = (c: string) => c.repeat(64);
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
const files = (paths: string[]) => JSON.stringify(paths.map((p) => ({ path: p, baseVersion: V("1"), text: `new ${p}` })));
const send = (actor: string, from: string, paths: string[], note = "a note") =>
  svc<{ id: string }>(`select public.suggestion_send($1, $2, $3, $4::jsonb, $5::text[]) as id`, [actor, from, note, files(paths), paths]).then((r) => r.rows[0]!.id);
const items = async (pkg = up) => (await svc<{ dedupe_key: string; payload: { suggestions: string[]; paths: string[]; title: string; people: number }; state: string }>(
  `select dedupe_key, payload, state from public.needs_you where package_id = $1 and kind = 'suggestion' and state in ('waiting', 'shown') order by created_at`, [pkg])).rows;
const link = (pkg: string, actor: string, entries: Array<Record<string, unknown>>, upstream = up) =>
  svc(`select public.upstream_link_record($1, $2, 'General Chemistry', $3, $4, $5, 'CC-BY-4.0', $6::jsonb)`, [pkg, upstream, owner, actor, "a".repeat(40), JSON.stringify(entries)]);
const entry = (key: string, path: string, version = V("1"), binary = false) => ({ key, upstreamPath: path, localPath: path, upstreamVersion: version, localVersion: version, binary });

beforeAll(async () => {
  db = await freshDatabase();
  const people: string[] = [];
  for (const h of ["owner", "deputy", "co", "adopter", "adopterco", "other"]) people.push(await seedUser(db, h));
  [owner, deputy, coauthor, adopter, adopterCo, other] = people as [string, string, string, string, string, string];
  up = await seedPackage(db, { owner });
  copy = await seedPackage(db, { owner: adopter, title: "My chemistry" });
  copy2 = await seedPackage(db, { owner: other });
  copy3 = await seedPackage(db, { owner: adopter });
  await db.query(`insert into public.course_members (package_id, user_id, role, deputy_until) values ($1, $2, 'co-author', now() + interval '30 days'), ($1, $3, 'co-author', null), ($4, $5, 'co-author', null)`,
    [up, deputy, coauthor, copy, adopterCo]);
  // The original has been published (only a published course takes suggestions: audit r2 M-A).
  await svc(`insert into public.publish_runs (package_id, by_user, working_sha, public_sha, status) values ($1, $2, $3, $4, 'committed')`, [up, owner, "9".repeat(40), "a".repeat(40)]);
  await link(copy, adopter, [entry("uid:doc-a-0001", "study-guide/a.md"), entry("uid:doc-b-0001", "study-guide/b.md"), entry("uid:doc-c-0001", "study-guide/c.md"), entry("path:assets/a/f.png", "assets/a/f.png", "f".repeat(40), true)]);
  await link(copy2, other, [entry("uid:doc-a-0001", "study-guide/a.md"), entry("uid:doc-b-0001", "study-guide/b.md"), entry("uid:doc-d-0001", "study-guide/d.md")]);
}, 400_000);
afterAll(async () => { await db?.close(); });

describe("the link (§2)", () => {
  it("only the new course's owner records its original; members read it; others read nothing and write nothing", async () => {
    const p = await seedPackage(db, { owner: other });
    expect(await attempt(() => link(p, adopter, []))).toMatch(/owner/);
    expect(await attempt(() => link(p, other, [], p))).not.toBe("ok"); // a course is not its own original
    const read = async (who: string, sql: string, params: unknown[]) => (await asRole(db, "authenticated", () => db.query(sql, params), who)).rows.length;
    expect(await read(adopterCo, `select 1 from public.upstream_files where package_id = $1`, [copy])).toBe(4);
    expect(await read(owner, `select 1 from public.upstream_files where package_id = $1`, [copy])).toBe(0);
    expect(await read(owner, `select 1 from public.course_upstreams where package_id = $1`, [copy])).toBe(0);
    for (const sql of [
      `insert into public.course_suggestions (upstream_id, from_package, author_id, files, paths) values ('${up}', '${copy}', '${adopter}', '[]', '{a}')`,
      `update public.upstream_files set upstream_version = '${V("9")}'`,
      `select public.suggestion_send('${adopter}', '${copy}', '', '[]', '{study-guide/a.md}')`,
      `select public.upstream_pending('${copy}')`,
    ]) expect(await attempt(() => asRole(db, "authenticated", () => db.query(sql), adopter))).not.toBe("ok");
  });

  it("the original's members see its copies and their owners (#28); outsiders don't", async () => {
    const copies = (who: string) => asRole(db, "authenticated", () => db.query<{ package_id: string; owner_name: string }>(`select * from public.course_copies($1)`, [up]), who);
    expect((await copies(coauthor)).rows.map((r) => r.package_id).sort()).toEqual([copy, copy2].sort());
    expect((await copies(adopter)).rows).toHaveLength(0);
  });
});

describe("suggest back (§3)", () => {
  it("only the copy's owner or deputy suggests, only files linked to the original, text only", async () => {
    expect(await attempt(() => send(adopterCo, copy, ["study-guide/a.md"]))).toMatch(/owner or deputy/);
    expect(await attempt(() => send(owner, copy, ["study-guide/a.md"]))).toMatch(/owner or deputy/);
    expect(await attempt(() => send(adopter, copy, ["study-guide/zzz.md"]))).toMatch(/came from the original/);
    expect(await attempt(() => send(adopter, copy, ["assets/a/f.png"]))).toMatch(/came from the original/);
    // The files must be exactly the paths named (a forged file path is refused).
    const forged = JSON.stringify([{ path: "study-guide/zzz.md", baseVersion: V("1"), text: "x" }]);
    expect(await attempt(() => svc(`select public.suggestion_send($1, $2, '', $3::jsonb, $4::text[])`, [adopter, copy, forged, ["study-guide/a.md"]]))).toMatch(/must match/);
    const noBase = JSON.stringify([{ path: "study-guide/a.md", baseVersion: "x", text: "x" }]);
    expect(await attempt(() => svc(`select public.suggestion_send($1, $2, '', $3::jsonb, $4::text[])`, [adopter, copy, noBase, ["study-guide/a.md"]]))).toMatch(/must match/);
    const unlinked = await seedPackage(db, { owner: adopter });
    expect(await attempt(() => send(adopter, unlinked, ["study-guide/a.md"]))).toMatch(/not adapted/);
  });

  it("[0080] one item for every open suggestion, named for the people, with the pages; no text or note; nothing starts the assistant", async () => {
    const jobsBefore = (await svc<{ n: number }>(`select count(*)::int as n from public.agent_jobs`)).rows[0]!.n;
    const s1 = await send(adopter, copy, ["study-guide/a.md"], "Fixed the units");
    expect(await items()).toHaveLength(1);
    const s2 = await send(other, copy2, ["study-guide/d.md"]);
    expect(await items()).toHaveLength(1); // one item, whatever the pages (blind round A M3)
    const s3 = await send(other, copy2, ["study-guide/a.md", "study-guide/d.md"]); // joins both groups into one
    const now = await items();
    expect(now).toHaveLength(1);
    expect(now[0]!.payload.suggestions.sort()).toEqual([s1, s2, s3].sort());
    expect(now[0]!.payload.paths).toEqual(["study-guide/a.md", "study-guide/d.md"]);
    expect(now[0]!.payload.people).toBe(2);
    expect(now[0]!.payload.title).toBe("3 suggestions from 2 other teachers");
    expect(JSON.stringify(now[0]!.payload)).not.toMatch(/Fixed the units|new study-guide/);
    expect((await svc<{ n: number }>(`select count(*)::int as n from public.agent_jobs`)).rows[0]!.n).toBe(jobsBefore);
    // A withdrawal makes a new set: its item replaces the old one, which goes obsolete, never answered.
    await svc(`select public.suggestion_withdraw($1, $2)`, [other, s3]);
    expect((await items()).map((i) => i.payload.suggestions.length)).toEqual([2]);
    expect((await svc<{ n: number }>(`select count(*)::int as n from public.needs_you where package_id = $1 and kind = 'suggestion' and state = 'obsolete'`, [up])).rows[0]!.n).toBeGreaterThan(0);
    for (const s of [s1, s2]) await svc(`select public.suggestion_withdraw($1, $2)`, [s === s1 ? adopter : other, s]);
    expect(await items()).toHaveLength(0);
  });

  it("only the author withdraws, and only while open", async () => {
    const s = await send(adopter, copy, ["study-guide/b.md"]);
    expect(await attempt(() => svc(`select public.suggestion_withdraw($1, $2)`, [owner, s]))).toMatch(/Not your/);
    await svc(`select public.suggestion_withdraw($1, $2)`, [adopter, s]);
    expect(await attempt(() => svc(`select public.suggestion_withdraw($1, $2)`, [adopter, s]))).toMatch(/already decided/);
  });

  it("the original's owner or deputy decides, once; a co-author can't; a failed queue reopens only an acceptance", async () => {
    const s = await send(adopter, copy, ["study-guide/c.md"]);
    const decide = (who: string, d: string, note: string | null = null) => svc<{ state: string; decided_by: string }>(`select * from public.suggestion_decide($1, $2, $3, $4)`, [who, s, d, note]);
    expect(await attempt(() => decide(coauthor, "accepted"))).toMatch(/owner or deputy/);
    expect(await attempt(() => decide(adopter, "accepted"))).toMatch(/owner or deputy/);
    expect((await decide(deputy, "accepted")).rows[0]).toMatchObject({ state: "accepted", decided_by: deputy });
    expect(await attempt(() => decide(owner, "declined"))).toMatch(/already decided/);
    expect(await items()).toHaveLength(0);
    // The change couldn't be queued: reopened, and its item comes back.
    await decide(owner, "open");
    expect((await items()).map((i) => i.payload.suggestions)).toEqual([[s]]);
    await decide(owner, "accepted");
    await svc(`select public.suggestion_accepted_queued($1, 'w-1')`, [s]);
    expect(await attempt(() => decide(owner, "open"))).toMatch(/can't be reopened/); // queued: it stands
    const d = await send(adopter, copy, ["study-guide/c.md"]);
    const dec = await svc<{ state: string; decision_note: string }>(`select * from public.suggestion_decide($1, $2, 'declined', $3)`, [owner, d, "We teach it differently."]);
    expect(dec.rows[0]).toMatchObject({ state: "declined", decision_note: "We teach it differently." });
    expect(await attempt(() => svc(`select * from public.suggestion_decide($1, $2, 'open', null)`, [owner, d]))).toMatch(/can't be reopened/);
  });

  it("the author reads their own suggestions and decisions; the original's members read what was sent to it; others nothing", async () => {
    const read = async (who: string) => (await asRole(db, "authenticated", () => db.query(`select id from public.course_suggestions`), who)).rows.length;
    const total = (await svc<{ n: number }>(`select count(*)::int as n from public.course_suggestions`)).rows[0]!.n;
    expect(await read(coauthor)).toBe(total);
    expect(await read(adopter)).toBe((await svc<{ n: number }>(`select count(*)::int as n from public.course_suggestions where author_id = $1`, [adopter])).rows[0]!.n);
    expect(await read(adopterCo)).toBe(0);
  });

  it("muting (owner only) silences a person's suggestions without telling them; unmuting brings them back", async () => {
    const s = await send(other, copy2, ["study-guide/d.md"]);
    expect(await items()).toHaveLength(1);
    expect(await attempt(() => svc(`select public.suggestion_mute($1, $2, $3, true)`, [deputy, up, other]))).toMatch(/Only the owner/);
    expect(await attempt(() => svc(`select public.suggestion_mute($1, $2, $3, true)`, [owner, up, owner]))).toMatch(/yourself/);
    await svc(`select public.suggestion_mute($1, $2, $3, true)`, [owner, up, other]);
    expect(await items()).toHaveLength(0);
    const s2 = await send(other, copy2, ["study-guide/b.md"]); // still accepted from them, silently
    expect(s2).toBeTruthy();
    expect(await items()).toHaveLength(0);
    await svc(`select public.suggestion_mute($1, $2, $3, false)`, [owner, up, other]);
    expect((await items()).flatMap((i) => i.payload.suggestions).sort()).toEqual([s, s2].sort());
    for (const id of [s, s2]) await svc(`select public.suggestion_withdraw($1, $2)`, [other, id]);
  });

  it("at most 10 open suggestions per person per original; none to an archived original", async () => {
    const ids: string[] = [];
    for (let k = 0; k < 10; k++) ids.push(await send(adopter, copy, ["study-guide/a.md"]));
    expect(await attempt(() => send(adopter, copy, ["study-guide/a.md"]))).toMatch(/10 suggestions/);
    expect((await items())).toHaveLength(1); // all ten share a file: one item
    for (const id of ids) await svc(`select public.suggestion_withdraw($1, $2)`, [adopter, id]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [up]);
    expect(await attempt(() => send(adopter, copy, ["study-guide/a.md"]))).toMatch(/archived/);
    await db.query(`update public.packages set archived_at = null where id = $1`, [up]);
  });
});

describe("update available (§4)", () => {
  it("pending: changed versions and removed files, from the original's published files; once said, a removal is not repeated", async () => {
    const run = (await svc<{ id: string }>(`insert into public.publish_runs (package_id, by_user, working_sha, status) values ($1, $2, $3, 'committed') returning id`, [up, owner, "b".repeat(40)])).rows[0]!.id;
    await svc(`insert into public.published_files (package_id, path, unit, blob_sha, version, run_id) values
      ($1, 'study-guide/a.md', 'a', $2, $3, $4), ($1, 'study-guide/b.md', 'b', $2, $5, $4), ($1, 'assets/a/f.png', 'a', $6, null, $4)`,
      [up, "c".repeat(40), V("1"), run, V("2"), "e".repeat(40)]);
    const pending = async () => (await svc<{ file_key: string; change: string; upstream_version: string | null; is_binary: boolean }>(`select * from public.upstream_pending($1)`, [copy])).rows;
    expect((await pending()).map((r) => [r.file_key, r.change])).toEqual([
      ["path:assets/a/f.png", "changed"], ["uid:doc-b-0001", "changed"], ["uid:doc-c-0001", "removed"],
    ]);
    // Keep mine / Take record the new base; a removal said once is not repeated. Only the owner or deputy.
    const set = (who: string) => svc(`select public.upstream_baseline_set($1, $2, $3::jsonb)`, [copy, who, JSON.stringify([
      { key: "uid:doc-b-0001", upstreamVersion: V("2"), localVersion: V("3") }, { key: "path:assets/a/f.png", upstreamVersion: "e".repeat(40) }, { key: "uid:doc-c-0001", removedNoticed: true },
    ])]);
    expect(await attempt(() => set(adopterCo))).toMatch(/owner or deputy/);
    expect(await attempt(() => set(owner))).toMatch(/owner or deputy/);
    await set(adopter);
    expect(await pending()).toEqual([]);
    // A moved file: its new original path is recorded and compared from then on.
    await svc(`select public.upstream_baseline_set($1, $2, $3::jsonb)`, [copy, adopter, JSON.stringify([{ key: "uid:doc-c-0001", upstreamPath: "study-guide/a.md", removedNoticed: false }])]);
    expect((await pending()).map((r) => r.file_key)).toEqual([]); // same version as a.md's: nothing to take
  });
});

describe("audit round 1 fixes", () => {
  it("[L3] a decision made from another course's page is refused; [L5] the adopted licence is kept apart and only licence ids are stored", async () => {
    const s = await send(adopter, copy, ["study-guide/b.md"]);
    expect(await attempt(() => svc(`select * from public.suggestion_decide($1, $2, 'accepted', null, $3)`, [owner, s, copy]))).toMatch(/another course/);
    expect((await svc<{ state: string }>(`select * from public.suggestion_decide($1, $2, 'declined', null, $3)`, [owner, s, up])).rows[0]!.state).toBe("declined");
    const u = (await svc<{ adopted_licence: string; licence: string }>(`select adopted_licence, licence from public.course_upstreams where package_id = $1`, [copy])).rows[0]!;
    expect(u).toEqual({ adopted_licence: "CC-BY-4.0", licence: "CC-BY-4.0" });
    expect(await attempt(() => svc(`update public.course_upstreams set licence = 'any licence you like' where package_id = $1`, [copy]))).not.toBe("ok");
  });

  it("[M6] a Take moves the bases only once its write landed; a refused write lets it go and the update is offered again", async () => {
    const run = (await svc<{ id: string }>(`insert into public.publish_runs (package_id, by_user, working_sha, status) values ($1, $2, $3, 'committed') returning id`, [up, owner, "d".repeat(40)])).rows[0]!.id;
    await svc(`insert into public.published_files (package_id, path, unit, blob_sha, version, run_id) values ($1, 'study-guide/d.md', 'd', $2, $3, $4)
               on conflict (package_id, path) do update set version = excluded.version`, [up, "c".repeat(40), V("4"), run]);
    await svc(`select public.upstream_link_record($1, $2, 'General Chemistry', $3, $4, $5, 'CC-BY-4.0', $6::jsonb)`,
      [copy3, up, owner, adopter, "a".repeat(40), JSON.stringify([entry("uid:doc-d-0001", "study-guide/d.md")])]);
    const queue = async (status: string, outcome: string | null) => (await svc<{ id: string }>(
      `insert into public.write_queue (package_id, kind, idem_key, payload, status, actor_id, result) values ($1, 'sync', $2, '{"files":[]}'::jsonb, $3, $4, $5::jsonb) returning id`,
      [copy3, `sync:${Math.random()}`, status, adopter, outcome ? JSON.stringify({ head: "e".repeat(40), commits: [], files: [{ path: "study-guide/d.md", outcome }] }) : null])).rows[0]!.id;
    const take = (writeId: string) => svc(`select public.upstream_baseline_set($1, $2, $3::jsonb)`, [copy3, adopter, JSON.stringify([{ key: "uid:doc-d-0001", taking: { writeId, upstreamVersion: V("4"), localVersion: V("4") } }])]);
    const pending3 = async () => (await svc<{ taking: boolean; change: string }>(`select * from public.upstream_pending($1)`, [copy3])).rows;
    const settle = () => svc(`select public.upstream_takes_settle($1)`, [copy3]);
    // Queued: being taken, bases unchanged.
    const w1 = await queue("queued", null);
    await take(w1);
    await settle();
    expect(await pending3()).toEqual([expect.objectContaining({ change: "changed", taking: true })]);
    // Refused: let go, offered again.
    await svc(`update public.write_queue set status = 'refused' where id = $1`, [w1]);
    await settle();
    expect(await pending3()).toEqual([expect.objectContaining({ change: "changed", taking: false })]);
    // Landed: the bases move; nothing pending.
    const w2 = await queue("done", "landed");
    await take(w2);
    await settle();
    expect(await pending3()).toEqual([]);
    expect((await svc<{ local_version: string; taking: unknown }>(`select local_version, taking from public.upstream_files where package_id = $1`, [copy3])).rows[0]).toEqual({ local_version: V("4"), taking: null });
  });

  it("[r2 M-A] an original never published takes no suggestions; [r2 M-B] a withdrawn or declined suggestion keeps no text", async () => {
    const never = await seedPackage(db, { owner });
    const forged = await seedPackage(db, { owner: adopter });
    await svc(`select public.upstream_link_record($1, $2, 'T', null, $3, $4, 'CC0-1.0', $5::jsonb)`, [forged, never, adopter, "a".repeat(40), JSON.stringify([entry("path:study-guide/x.md", "study-guide/x.md")])]);
    expect(await attempt(() => send(adopter, forged, ["study-guide/x.md"]))).toMatch(/takes no suggestions/);
    const w = await send(adopter, copy, ["study-guide/b.md"]);
    await svc(`select public.suggestion_withdraw($1, $2)`, [adopter, w]);
    const d = await send(adopter, copy, ["study-guide/b.md"]);
    await svc(`select * from public.suggestion_decide($1, $2, 'declined', null, null)`, [owner, d]);
    const rows = (await svc<{ files: unknown[]; paths: string[] }>(`select files, paths from public.course_suggestions where id = any($1::uuid[])`, [[w, d]])).rows;
    expect(rows).toEqual([{ files: [], paths: ["study-guide/b.md"] }, { files: [], paths: ["study-guide/b.md"] }]);
  });
});

describe("[0081] blind re-check A2", () => {
  it("[R1] the original's new pages are listed until added or skipped; an added page stays linked only if its write lands", async () => {
    const orig = await seedPackage(db, { owner });
    const mine = await seedPackage(db, { owner: adopter });
    const run = (await svc<{ id: string }>(`insert into public.publish_runs (package_id, by_user, working_sha, public_sha, status) values ($1, $2, $3, $4, 'committed') returning id`, [orig, owner, "1".repeat(40), "2".repeat(40)])).rows[0]!.id;
    await svc(`insert into public.published_files (package_id, path, unit, blob_sha, version, run_id) values
      ($1, 'study-guide/a.md', 'a', $2, $3, $4), ($1, 'slides/a.slides.md', 'a', $2, $5, $4), ($1, 'practice/a.md', 'a', $2, $6, $4)`, [orig, "e".repeat(40), V("1"), run, V("7"), V("8")]);
    await svc(`select public.upstream_link_record($1, $2, 'T', $3, $4, $5, 'CC-BY-4.0', $6::jsonb)`, [mine, orig, owner, adopter, "2".repeat(40), JSON.stringify([entry("uid:doc-a-0001", "study-guide/a.md")])]);
    const fresh = async () => (await svc<{ upstream_path: string }>(`select * from public.upstream_new_pages($1)`, [mine])).rows.map((r) => r.upstream_path);
    expect(await fresh()).toEqual(["practice/a.md", "slides/a.slides.md"]);
    // Skipped at its version: not offered until the original changes it.
    await svc(`select public.upstream_skip($1, $2, $3::jsonb)`, [mine, adopter, JSON.stringify([{ upstreamPath: "practice/a.md", version: V("8") }])]);
    expect(await fresh()).toEqual(["slides/a.slides.md"]);
    await svc(`update public.published_files set version = $2 where package_id = $1 and path = 'practice/a.md'`, [orig, V("9")]);
    expect(await fresh()).toEqual(["practice/a.md", "slides/a.slides.md"]);
    // Being added: linked at once (so not offered twice); a refused write unlinks it again, a landed one keeps it.
    const queue = async (status: string, path: string, outcome: string | null) => (await svc<{ id: string }>(
      `insert into public.write_queue (package_id, kind, idem_key, payload, status, actor_id, result) values ($1, 'sync', $2, '{"files":[]}'::jsonb, $3, $4, $5::jsonb) returning id`,
      [mine, `sync:${Math.random()}`, status, adopter, outcome ? JSON.stringify({ head: "e".repeat(40), commits: [], files: [{ path, outcome }] }) : null])).rows[0]!.id;
    const add = (writeId: string, key: string, path: string, v: string) => svc(`select public.upstream_link_add($1, $2, $3::jsonb)`, [mine, adopter, JSON.stringify([{ key, upstreamPath: path, localPath: path, upstreamVersion: v, localVersion: v, binary: false, upstreamBlob: "e".repeat(40), taking: { writeId, upstreamVersion: v, localVersion: v, upstreamBlob: "e".repeat(40) } }])]);
    expect(await attempt(() => svc(`select public.upstream_link_add($1, $2, '[]'::jsonb)`, [mine, owner]))).toMatch(/owner or deputy/);
    const w1 = await queue("queued", "slides/a.slides.md", null);
    await add(w1, "uid:doc-s-0001", "slides/a.slides.md", V("7"));
    expect(await fresh()).toEqual(["practice/a.md"]);
    await svc(`update public.write_queue set status = 'refused' where id = $1`, [w1]);
    await svc(`select public.upstream_takes_settle($1)`, [mine]);
    expect(await fresh()).toEqual(["practice/a.md", "slides/a.slides.md"]); // offered again
    const w2 = await queue("done", "slides/a.slides.md", "landed");
    await add(w2, "uid:doc-s-0001", "slides/a.slides.md", V("7"));
    await svc(`select public.upstream_takes_settle($1)`, [mine]);
    expect(await fresh()).toEqual(["practice/a.md"]);
    const linked = (await svc<{ adding: boolean; taking: unknown; upstream_blob: string }>(`select adding, taking, upstream_blob from public.upstream_files where package_id = $1 and file_key = 'uid:doc-s-0001'`, [mine])).rows[0];
    expect(linked).toEqual({ adding: false, taking: null, upstream_blob: "e".repeat(40) });
    expect((await svc(`select * from public.upstream_pending($1)`, [mine])).rows).toEqual([]);
  });

  it("[R3] one course-type offer at a time, for everyone; [LOW] one person's suggestions are named for them", async () => {
    const p = await seedPackage(db, { owner });
    for (const v of ["1.0.3", "1.0.4"]) await svc(`select public.needs_you_raise($1, 'update', 'platform', $2, $3::jsonb)`, [p, `update:${v}`, JSON.stringify({ from: "course-type", release: v })]);
    expect((await svc<{ n: number }>(`select public.update_offers_retire($1) as n`, [p])).rows[0]!.n).toBe(1);
    const live = (await svc<{ dedupe_key: string }>(`select dedupe_key from public.needs_you where package_id = $1 and kind = 'update' and state in ('waiting', 'shown')`, [p])).rows;
    expect(live.map((r) => r.dedupe_key)).toEqual(["update:1.0.4"]);
    const s1 = await send(adopter, copy, ["study-guide/a.md"]);
    const s2 = await send(adopter, copy, ["study-guide/b.md"]);
    const [it1] = await items();
    expect(it1!.payload.title).toMatch(/^2 suggestions from \S/);
    expect(it1!.payload.title).not.toMatch(/other teachers/);
    for (const s of [s1, s2]) await svc(`select public.suggestion_withdraw($1, $2)`, [adopter, s]);
  });
});

describe("[0082] the merge base (audit round 3 F2/F5)", () => {
  it("starts at the copied version, moves only when a Take lands, never on Keep mine; rebuilt hints are kept only when the copy's history proves them", async () => {
    const orig = await seedPackage(db, { owner });
    const mine = await seedPackage(db, { owner: adopter });
    await svc(`select public.upstream_link_record($1, $2, 'T', $3, $4, $5, 'CC-BY-4.0', $6::jsonb)`, [mine, orig, owner, adopter, "a".repeat(40),
      JSON.stringify([{ ...entry("uid:doc-m-0001", "study-guide/m.md"), upstreamBlob: "1".repeat(40) }])]);
    const row = async () => (await svc<{ upstream_version: string; merge_version: string | null; merge_blob: string | null }>(`select upstream_version, merge_version, merge_blob from public.upstream_files where package_id = $1`, [mine])).rows[0]!;
    expect(await row()).toEqual({ upstream_version: V("1"), merge_version: V("1"), merge_blob: "1".repeat(40) });
    // Keep mine: the offer baseline moves; the merge base doesn't.
    await svc(`select public.upstream_baseline_set($1, $2, $3::jsonb)`, [mine, adopter, JSON.stringify([{ key: "uid:doc-m-0001", upstreamVersion: V("2") }])]);
    expect(await row()).toEqual({ upstream_version: V("2"), merge_version: V("1"), merge_blob: "1".repeat(40) });
    // A Take that lands: both move to the version taken.
    const w = (await svc<{ id: string }>(`insert into public.write_queue (package_id, kind, idem_key, payload, status, actor_id, result) values ($1, 'sync', 'sync:m3', '{"files":[]}'::jsonb, 'done', $2, $3::jsonb) returning id`,
      [mine, adopter, JSON.stringify({ head: "e".repeat(40), commits: [], files: [{ path: "study-guide/m.md", outcome: "combined" }] })])).rows[0]!.id;
    await svc(`select public.upstream_baseline_set($1, $2, $3::jsonb)`, [mine, adopter, JSON.stringify([{ key: "uid:doc-m-0001", taking: { writeId: w, upstreamVersion: V("3"), localVersion: V("4"), upstreamBlob: "3".repeat(40) } }])]);
    await svc(`select public.upstream_takes_settle($1)`, [mine]);
    expect(await row()).toEqual({ upstream_version: V("3"), merge_version: V("3"), merge_blob: "3".repeat(40) });
    // Rebuilt from the copy's own record: a hint the copy's history doesn't hold is dropped (no base, asked page by page).
    await svc(`select public.upstream_merge_verify($1)`, [mine]);
    expect((await row()).merge_version).toBeNull();
    await svc(`update public.upstream_files set merge_version = $2, merge_blob = $3 where package_id = $1`, [mine, V("5"), "5".repeat(40)]);
    await svc(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, 'study-guide/m.md', $2, $3)`, [mine, V("5"), "f".repeat(40)]);
    await svc(`select public.upstream_merge_verify($1)`, [mine]);
    expect((await row()).merge_version).toBe(V("5"));
  });
});

describe("[0083] a course's own site files are never linked (audit round 4 A3)", () => {
  it("the rebuild statement records and checks the link in one go; old links to README/LICENSE/CITATION are removed by 0083", async () => {
    const orig = await seedPackage(db, { owner });
    const mine = await seedPackage(db, { owner: adopter });
    // The statement rebuildLink runs: record and verify together.
    await svc(`with r as (select public.upstream_link_record($1, $2, 'T', null, $3, $4, 'CC-BY-4.0', $5::jsonb) as x) select public.upstream_merge_verify($1) from r`,
      [mine, orig, adopter, "a".repeat(40), JSON.stringify([entry("uid:x", "study-guide/x.md")])]);
    const rows = (await svc<{ merge_version: string | null }>(`select merge_version from public.upstream_files where package_id = $1`, [mine])).rows;
    expect(rows).toEqual([{ merge_version: null }]); // the hint isn't in this course's history: no proven base
    // 0083's delete, run again here (it ran once at migration): an own site file link is removed.
    await svc(`insert into public.upstream_files (package_id, file_key, upstream_path, local_path, upstream_version, local_version) values ($1, 'path:README.md', 'README.md', 'README.md', $2, $2)`, [mine, V("1")]);
    await svc(`delete from public.upstream_files where upstream_path in ('README.md', 'LICENSE', 'CITATION.cff') or local_path in ('README.md', 'LICENSE', 'CITATION.cff')`);
    expect((await svc(`select 1 from public.upstream_files where package_id = $1 and upstream_path = 'README.md'`, [mine])).rows).toEqual([]);
  });
});

describe("[0085] the offer baseline's blob for older Keep mine answers (audit round 6 G)", () => {
  it("records the published blob where the version declined is still published; anything else is untouched", async () => {
    const orig = await seedPackage(db, { owner });
    const mine = await seedPackage(db, { owner: adopter });
    await link(mine, adopter, [entry("uid:k", "study-guide/k.md", V("5")), entry("uid:g", "study-guide/g.md", V("6"))], orig);
    const run = (await svc<{ id: string }>(`insert into public.publish_runs (package_id, by_user, working_sha, status) values ($1, $2, $3, 'committed') returning id`, [orig, owner, "d".repeat(40)])).rows[0]!.id;
    await svc(`insert into public.published_files (package_id, path, unit, blob_sha, version, run_id) values ($1, 'study-guide/k.md', 'k', $2, $3, $4), ($1, 'study-guide/g.md', 'g', $5, $6, $4)`,
      [orig, "5".repeat(40), V("5"), run, "7".repeat(40), V("7")]);
    // Keep mine before 6139cf6: the version moved, the blob stayed the earlier one's.
    await svc(`update public.upstream_files set upstream_blob = $2 where package_id = $1`, [mine, "0".repeat(40)]);
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(new URL("../../../../supabase/migrations/0085_v3_upstream_offer_blob_backfill.sql", import.meta.url), "utf8");
    await svc(sql);
    await svc(sql); // safe to run again
    const rows = (await svc<{ file_key: string; upstream_blob: string }>(`select file_key, upstream_blob from public.upstream_files where package_id = $1 order by file_key`, [mine])).rows;
    expect(rows).toEqual([{ file_key: "uid:g", upstream_blob: "0".repeat(40) }, { file_key: "uid:k", upstream_blob: "5".repeat(40) }]);
  });
});

describe("[blind round 4 LOW] pages already sent", () => {
  it("the sent pages' texts are fingerprinted in the database the way the course's own versions are", async () => {
    const id = await send(adopter, copy, ["study-guide/a.md"], "for the fingerprint");
    const { rows } = await svc<{ p: string; v: string }>(
      `select f ->> 'path' as p, encode(sha256(convert_to(f ->> 'text', 'UTF8')), 'hex') as v
         from public.course_suggestions s cross join lateral jsonb_array_elements(s.files) f
        where s.from_package = $1 and s.state <> 'withdrawn' and s.id = $2`, [copy, id]);
    const { createHash } = await import("node:crypto");
    expect(rows).toEqual([{ p: "study-guide/a.md", v: createHash("sha256").update("new study-guide/a.md", "utf8").digest("hex") }]);
  });
});

