/** Audit round 2 probes for migration 0079 (E4). Each `it` states the SAFE behaviour; a failing `it` is a finding. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { relicenceCheck, SqlQueueStore } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
let adopter: string;
let victim: string; // never published, never adapted by anyone
let up: string;
let copy: string;
let own: string; // the adopter's own course, never adapted
const V = (c: string) => c.repeat(64);
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
const entry = (key: string, path: string) => ({ key, upstreamPath: path, localPath: path, upstreamVersion: V("1"), localVersion: V("1"), binary: false });
const record = (pkg: string, upstream: string, actor: string, licence: string, entries: unknown[]) =>
  svc(`select public.upstream_link_record($1, $2, 'T', null, $3, $4, $5, $6::jsonb)`, [pkg, upstream, actor, "a".repeat(40), licence, JSON.stringify(entries)]);
const send = (from: string, path: string, text = "x") =>
  svc<{ id: string }>(`select public.suggestion_send($1, $2, '', $3::jsonb, $4::text[]) as id`,
    [adopter, from, JSON.stringify([{ path, baseVersion: V("1"), text }]), [path]]).then((r) => r.rows[0]!.id);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  adopter = await seedUser(db, "adopter");
  victim = await seedPackage(db, { owner });
  up = await seedPackage(db, { owner });
  copy = await seedPackage(db, { owner: adopter });
  own = await seedPackage(db, { owner: adopter });
  await record(copy, up, adopter, "CC-BY-SA-4.0", [entry("uid:doc-a-0001", "study-guide/a.md")]);
}, 400_000);
afterAll(async () => { await db?.close(); });

describe("audit r2: L9 a forged link reaches any course", () => {
  it("suggestion_send refuses an 'original' that was never published (nothing could have been adapted from it)", async () => {
    // What rebuildLink records from a forged .alembic/upstream.json in the adopter's own course.
    await record(own, victim, adopter, "CC0-1.0", [entry("path:study-guide/x.md", "study-guide/x.md")]);
    const r = await attempt(() => send(own, "study-guide/x.md", "unsolicited text"));
    const items = (await svc<{ n: number }>(`select count(*)::int as n from public.needs_you where package_id = $1 and kind = 'suggestion'`, [victim])).rows[0]!.n;
    expect({ sent: r === "ok", items }).toEqual({ sent: false, items: 0 });
  });
});

describe("audit r2: suggestions are bounded over time, not only while open", () => {
  it("send + withdraw can't be repeated without limit, and a withdrawn suggestion doesn't keep its text", async () => {
    const big = "y".repeat(200_000);
    let ok = 0;
    for (let k = 0; k < 15; k++) {
      const r = await attempt(async () => { const id = await send(copy, "study-guide/a.md", big); await svc(`select public.suggestion_withdraw($1, $2::uuid)`, [adopter, id]); });
      if (r === "ok") ok++;
    }
    const kept = (await svc<{ b: number }>(`select coalesce(sum(octet_length(files::text)), 0)::int as b from public.course_suggestions where from_package = $1 and state = 'withdrawn'`, [copy])).rows[0]!.b;
    const raised = (await svc<{ n: number }>(`select count(*)::int as n from public.needs_you where package_id = $1 and kind = 'suggestion'`, [up])).rows[0]!.n;
    // Safe: a rate limit stops the loop well before 15, or withdrawn rows drop their text.
    expect(ok < 15 || kept === 0, `cycles=${ok} keptBytes=${kept} itemsRaisedInOriginal=${raised}`).toBe(true);
  });
});

describe("audit r2: L7 the committer's licence bound", () => {
  it("keeps the licence the copy was adapted under (adopted_licence) as a bound after the original relicenses", async () => {
    // The original (CC-BY-SA when adapted) relicenses to CC-BY; refreshUpstream records it in course_upstreams.licence.
    await svc(`update public.course_upstreams set licence = 'CC-BY-4.0' where package_id = $1`, [copy]);
    const store = new SqlQueueStore({ query: (t: string, p?: unknown[]) => svc(t, p ?? []) } as never);
    const bound = await store.upstreamLicence(copy);
    // The copy's text came in under BY-SA (ShareAlike): relicensing it as NonCommercial must still be refused.
    expect(relicenceCheck(bound ?? "CC-BY-SA-4.0", "CC-BY-NC-4.0").ok).toBe(false);
  });
});
