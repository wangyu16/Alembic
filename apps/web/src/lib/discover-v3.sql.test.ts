/**
 * v3 courses on Discover (docs/specs/v3/discover-v3.md; migration 0096; PGlite).
 * The real Publish job (runPublish + SqlPublishStore) publishes a v3 course; the
 * website build is marked as the worker marks it; then Discover's own entry
 * points (discovery_search_courses / discovery_course_facets as anon, the read
 * policy on discovery_courses that /p, the feed and the sitemaps use) are asked.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { runPublish, SqlPublishStore } from "@alembic/package-ops";
import { FakePublic, working } from "../../../../packages/package-ops/src/publish-fakes";
import { asRole, freshDatabase, listPackage, seedDoc, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
let other: string;

const sql = {
  query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)),
};
const store = () => new SqlPublishStore(sql, { readPublic: async () => null });
let runSeq = 0;
const nextRun = () => `00000000-0000-4000-9100-${(++runSeq).toString(16).padStart(12, "0")}`;

interface Course { id: string; pub: FakePublic; owner: string }

/** The working manifest: chapter 1 published, chapter 2 a draft (never public). */
function workingManifest(id: string, over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 3, packageId: id, title: "Gas Laws for Everyone", license: "CC-BY-4.0", createdAt: "2026-10-27T00:00:00Z",
    privateRepo: { owner: "educator", name: `${id}-private` },
    details: { description: "Pressure, volume and temperature, from first ideas.", subject: "Chemistry", level: "Introductory", audience: "First-year students" },
    units: [{ slug: "ch1", title: "Boyle and Charles" }, { slug: "ch2", title: "Quietdraft Chapter" }],
    status: { "study-guide/ch1.md": "completed", "concepts/ch1.md": "completed", "assessment-support/ch1.md": "completed" },
    ...over,
  };
}
function tree(id: string, over: Record<string, unknown> = {}) {
  return working({
    "alembic.json": JSON.stringify(workingManifest(id, over)),
    "study-guide/ch1.md": "# One\n",
    "concepts/ch1.md": "# Map\n",
    "assessment-support/ch1.md": "# Guide\n",
    "study-guide/ch2.md": "# Quietdraft text\n",
    "private/instructor/key.md": "secret answers\n",
  });
}

async function newCourse(who = owner): Promise<Course> {
  const id = await seedPackage(db, { owner: who, recordedRepo: null, manifest: {} });
  await db.query(`update public.packages set manifest = $2 where id = $1`, [id, JSON.stringify(workingManifest(id))]);
  return { id, pub: new FakePublic(), owner: who };
}

/** Publish (the real job), record the public copy as the worker does, optionally build the website. */
async function publish(c: Course, opts: { site?: boolean; over?: Record<string, unknown> } = {}): Promise<string> {
  const runId = nextRun();
  const out = await runPublish({ runId, packageId: c.id, by: c.owner, role: "owner" }, tree(c.id, opts.over), c.pub, store(), []);
  expect(out.status).toBe("committed");
  await db.query(`update public.packages set public_repo = $2 where id = $1 and public_repo is null`,
    [c.id, JSON.stringify({ owner: "Educator", name: `${c.id}-site` })]);
  if (opts.site !== false) await buildSite(runId, c.id);
  return runId;
}
async function buildSite(runId: string, id: string) {
  await sql.query(`update public.publish_runs set status = 'site-built', results = results || jsonb_build_object('site', jsonb_build_object('url', $2::text)) where id = $1 and status = 'committed'`,
    [runId, `https://educator.github.io/${id}-site/`]);
}

const search = (q: string) =>
  asRole(db, "anon", () => db.query<Record<string, unknown>>(`select * from public.discovery_search_courses(p_q => $1)`, [q])).then((r) => r.rows);
const facets = (q: string) =>
  asRole(db, "anon", () => db.query<{ facet: string; value: string | null; n: number }>(`select * from public.discovery_course_facets(p_q => $1)`, [q])).then((r) => r.rows);
const policyRow = (id: string) =>
  asRole(db, "anon", () => db.query<Record<string, unknown>>(`select * from public.discovery_courses where package_id = $1`, [id])).then((r) => r.rows[0]);
const listed = async (id: string) => (await search("")).some((r) => r["package_id"] === id) && Boolean(await policyRow(id));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  other = await seedUser(db, "other");
  await db.query(`update public.profiles set display_name = 'Dr. Ada Owner' where id = $1`, [owner]);
}, 180_000);
afterAll(async () => { await db?.close(); });

describe("DV.1 what a published v3 course contributes", () => {
  it("title, description, licence, subject and level facets, audience, chapters, website, credit, dates", async () => {
    const c = await newCourse();
    await publish(c);
    const row = await policyRow(c.id);
    expect(row).toBeDefined();
    expect(row).toMatchObject({
      title: "Gas Laws for Everyone",
      description: "Pressure, volume and temperature, from first ideas.",
      license: "CC-BY-4.0",
      discipline: "chemistry",
      level: "introductory",
      course_context: { audience: "First-year students", instructor: "Dr. Ada Owner" },
      chapter_titles: ["Boyle and Charles"],
      chapter_count: 1,
      site_url: `https://educator.github.io/${c.id}-site/`,
      public_repo_url: `https://github.com/Educator/${c.id}-site`,
      accessibility_status: "unknown",
      completeness: 0,
      element_count: 0,
    });
    const run = (await db.query<{ committed_at: string }>(`select committed_at from public.publish_runs where package_id = $1`, [c.id])).rows[0]!;
    expect(new Date(row!["listed_at"] as string).getTime()).toBe(new Date(run.committed_at).getTime());
    // Searchable by title words, chapter titles, subject and description; counted in the facets.
    for (const q of ["gas laws", "boyle", "chemistry", "pressure temperature"]) {
      expect((await search(q)).map((r) => r["package_id"]), q).toContain(c.id);
    }
    const f = await facets("gas laws everyone");
    expect(f.find((x) => x.facet === "total")!.n).toBeGreaterThanOrEqual(1);
    expect(f).toEqual(expect.arrayContaining([expect.objectContaining({ facet: "discipline", value: "chemistry" })]));
  });
});

describe("DV.2 when it appears", () => {
  it("not before a Publish; not before the website is built; never with a licence that isn't open", async () => {
    const c = await newCourse();
    expect(await listed(c.id)).toBe(false);
    const runId = await publish(c, { site: false });
    expect(await listed(c.id)).toBe(false); // public copy made, website not built yet
    await buildSite(runId, c.id);
    expect(await listed(c.id)).toBe(true);

    const closed = await newCourse();
    await publish(closed, { over: { license: "ALL-RIGHTS-RESERVED" } });
    expect(await listed(closed.id)).toBe(false);
  });
});

describe("DV.3 privacy: only what Publish produced", () => {
  it("draft chapters, unpublished edits and the private space never reach Discover", async () => {
    const c = await newCourse();
    await publish(c);
    // The run kept the public manifest exactly as committed (no statuses, no repositories, no draft chapter).
    const pm = (await db.query<{ m: Record<string, unknown> }>(`select public_manifest m from public.publish_runs where package_id = $1`, [c.id])).rows[0]!.m;
    expect(JSON.parse(c.pub.file("alembic.json")!)).toEqual(pm);
    expect(pm).not.toHaveProperty("status");
    expect(pm).not.toHaveProperty("privateRepo");
    expect(JSON.stringify(pm)).not.toContain("Quietdraft");
    // An edit not yet published (the working manifest the old projector would have read) changes nothing.
    await db.query(`update public.packages set title = 'Zebrawork Title', manifest = manifest || $2 where id = $1`,
      [c.id, JSON.stringify({ title: "Zebrawork Title", details: { description: "zebrawork" } })]);
    const row = await policyRow(c.id);
    expect(row).toMatchObject({ title: "Gas Laws for Everyone", description: "Pressure, volume and temperature, from first ideas." });
    for (const q of ["quietdraft", "zebrawork", "secret answers"]) {
      expect((await search(q)).map((r) => r["package_id"]), q).not.toContain(c.id);
    }
    // A rebuild of the whole index projects it the same way.
    await sql.query(`select public.discovery_rebuild()`);
    expect(await policyRow(c.id)).toMatchObject({ title: "Gas Laws for Everyone", chapter_titles: ["Boyle and Charles"] });
  });

  it("a run recovered from its commit trailer carries the manifest it committed", async () => {
    const c = await newCourse();
    const s = store();
    const crashing = Object.assign(Object.create(Object.getPrototypeOf(s)) as SqlPublishStore, s, { markCommitted: async () => { throw new Error("crash"); } });
    const crashed = nextRun();
    await expect(runPublish({ runId: crashed, packageId: c.id, by: owner, role: "owner" }, tree(c.id), c.pub, crashing, [])).rejects.toThrow("crash");
    const { rows } = await db.query<{ status: string; m: Record<string, unknown> | null }>(`select status, public_manifest m from public.publish_runs where id = $1`, [crashed]);
    expect(rows[0]!.status).toBe("pending");
    expect(rows[0]!.m).toMatchObject({ title: "Gas Laws for Everyone", units: [{ slug: "ch1", title: "Boyle and Charles" }] });
  });
});

describe("DV.4 a later Publish updates the listing", () => {
  it("title and chapters change at Publish; listed_at stays, updated_at moves", async () => {
    const c = await newCourse();
    await publish(c);
    const before = (await policyRow(c.id))!;
    await new Promise((r) => setTimeout(r, 15));
    await publish(c, { over: { title: "Gas Laws, Second Edition", status: {
      "study-guide/ch1.md": "completed", "concepts/ch1.md": "completed", "assessment-support/ch1.md": "completed", "study-guide/ch2.md": "completed",
    } } });
    const after = (await policyRow(c.id))!;
    expect(after["title"]).toBe("Gas Laws, Second Edition");
    expect(after["chapter_titles"]).toEqual(["Boyle and Charles", "Quietdraft Chapter"]);
    expect(after["listed_at"]).toEqual(before["listed_at"]);
    expect(new Date(after["updated_at"] as string).getTime()).toBeGreaterThan(new Date(before["updated_at"] as string).getTime());
  });

  it("a licence that is no longer open, once published, takes it off", async () => {
    const c = await newCourse();
    await publish(c);
    expect(await listed(c.id)).toBe(true);
    await publish(c, { over: { license: "ALL-RIGHTS-RESERVED" } });
    expect(await listed(c.id)).toBe(false);
  });
});

describe("DV.5 when it disappears", () => {
  it("archive takes it off at once; restore brings it back", async () => {
    const c = await newCourse();
    await publish(c);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [c.id]);
    expect(await listed(c.id)).toBe(false);
    expect((await facets("gas laws everyone")).find((x) => x.facet === "total")!.n).toBe(
      (await search("gas laws everyone")).length);
    await db.query(`update public.packages set archived_at = null where id = $1`, [c.id]);
    expect(await listed(c.id)).toBe(true);
  });

  it("no recorded public copy (unpublished) → off", async () => {
    const c = await newCourse();
    await publish(c);
    await db.query(`update public.packages set public_repo = null where id = $1`, [c.id]);
    expect(await listed(c.id)).toBe(false);
  });

  it("leak pause: off while private-space files are found in the public copy; back when the leak closes", async () => {
    const c = await newCourse();
    await publish(c);
    await sql.query(`insert into public.course_watch (package_id, leak_paths, leak_commits, leak_found_at) values ($1, '{private/instructor/key.md}', '{${"a".repeat(40)}}', now())`, [c.id]);
    expect(await listed(c.id)).toBe(false);
    expect(await policyRow(c.id)).toBeUndefined(); // /p, the feed and the sitemaps read through the same policy
    await sql.query(`update public.course_watch set leak_closed_at = now() where package_id = $1`, [c.id]);
    expect(await listed(c.id)).toBe(true);
  });
});

describe("DV.6 adapted-from lineage", () => {
  it("a copy names its original; the original counts published copies made by others", async () => {
    const orig = await newCourse();
    await publish(orig);
    const copy = await newCourse(other);
    await sql.query(
      `insert into public.course_upstreams (package_id, upstream_id, upstream_title, upstream_owner, adapted_by, adapted_public_sha, adopted_licence, licence)
       values ($1, $2, 'Gas Laws for Everyone', $3, $4, $5, 'CC-BY-4.0', 'CC-BY-4.0')`, [copy.id, orig.id, owner, other, "b".repeat(40)]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(0); // the copy isn't published yet
    await publish(copy);
    expect(await policyRow(copy.id)).toMatchObject({
      adapted_from_package_id: orig.id, adapted_from_title: "Gas Laws for Everyone",
      adapted_from_url: `https://educator.github.io/${orig.id}-site/`, adapted_from_attribution: "Dr. Ada Owner",
    });
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(1);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [copy.id]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(0);
  });
});

describe("DV.7 old listings and v3 listings coexist until the cut-over", () => {
  it("a listed old-model course and a v3 course are found side by side", async () => {
    const old = await seedPackage(db, { owner, title: "Coexist Oldmodel Course", listed: true });
    const c = await newCourse();
    await publish(c, { over: { title: "Coexist Newmodel Course" } });
    const ids = (await search("coexist")).map((r) => r["package_id"]);
    expect(ids).toEqual(expect.arrayContaining([old, c.id]));
    expect((await facets("coexist")).find((x) => x.facet === "total")!.n).toBe(2);
  });

  it("a v3 course with an old-model listing row is still listed only by the v3 rule", async () => {
    const c = await newCourse();
    await db.query(`update public.packages set public_repo = $2 where id = $1`, [c.id, JSON.stringify({ owner: "a", name: "b" })]);
    await listPackage(db, c.id, owner); // the old "List publicly" consent row
    await db.query(`update public.packages set manifest = manifest || '{"license":"CC-BY-4.0"}' where id = $1`, [c.id]);
    expect(await listed(c.id)).toBe(false); // never published: no consent row lists a v3 course
  });
});

describe("DV.8 mechanism stays closed", () => {
  it("the v3 helpers are not callable by the API roles", async () => {
    for (const fn of ["discovery_v3_listable(text)", "discovery_refresh_v3(text)", "discovery_v3_adaptations(text)",
      "discovery_v3_recount(text)", "discovery_v3_last_run(text)", "discovery_v3_original(text)",
      "discovery_v3_refresh_copies(text, boolean)", "discovery_v3_refresh_failed(text)",
      "discovery_on_v3_package_delete()"]) {
      for (const role of ["anon", "authenticated"]) {
        const ok = (await db.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') ok`, [role, `public.${fn}`])).rows[0]!.ok;
        expect(ok, `${role} ${fn}`).toBe(false);
      }
    }
  });

  it("a projection failure never fails the Publish record (best effort)", async () => {
    const c = await newCourse();
    await db.query(`alter table public.discovery_courses add constraint dv8_probe check (title <> 'Probe Breaks Projection') not valid`);
    try {
      await publish(c, { over: { title: "Probe Breaks Projection" } });
      expect((await db.query<{ status: string }>(`select status from public.publish_runs where package_id = $1`, [c.id])).rows[0]!.status).toBe("site-built");
      expect(await policyRow(c.id)).toBeUndefined();
    } finally {
      await db.query(`alter table public.discovery_courses drop constraint dv8_probe`);
    }
  });
});

// ---------------------------------------------------------------------------
// Audit round 1 (spec §9). Each finding is a probe bound to a claim.
// ---------------------------------------------------------------------------
const linkCopy = (copy: Course, orig: Course, title: string, upstreamOwner: string | null = orig.owner) =>
  sql.query(
    `insert into public.course_upstreams (package_id, upstream_id, upstream_title, upstream_owner, adapted_by, adapted_public_sha, adopted_licence, licence)
     values ($1, $2, $3, $4, $5, $6, 'CC-BY-4.0', 'CC-BY-4.0')`, [copy.id, orig.id, title, upstreamOwner, copy.owner, "b".repeat(40)]);
const pendingFor = async (ids: string[]) =>
  (await db.query<{ n: number }>(`select count(*)::int n from public.discovery_pending where package_id = any($1)`, [ids])).rows[0]!.n;

describe("audit r1 M1 (DV.6): 'adapted from' is what the original published, never the copy's own record", () => {
  it("title, website and owner come from the original's listing; an unlisted original is 'another course'", async () => {
    const orig = await newCourse();
    await publish(orig);
    const copy = await newCourse(other);
    // The copy's record carries an unpublished working title and a wrong owner (upstream.json is the copy's to edit).
    await linkCopy(copy, orig, "Unpublished Working Rename", other);
    await publish(copy);
    expect(await policyRow(copy.id)).toMatchObject({
      adapted_from_package_id: orig.id, adapted_from_title: "Gas Laws for Everyone",
      adapted_from_url: `https://educator.github.io/${orig.id}-site/`, adapted_from_attribution: "Dr. Ada Owner",
    });
    // The original publishes a new title: the copy's credit follows.
    await publish(orig, { over: { title: "Gas Laws, Revised" } });
    expect((await policyRow(copy.id))!["adapted_from_title"]).toBe("Gas Laws, Revised");
    // The original leaves Discover: the copy names no title, website or owner of it.
    await db.query(`update public.packages set archived_at = now() where id = $1`, [orig.id]);
    expect(await policyRow(copy.id)).toMatchObject({
      adapted_from_package_id: orig.id, adapted_from_title: null, adapted_from_url: null, adapted_from_attribution: null,
    });
    await db.query(`update public.packages set archived_at = null where id = $1`, [orig.id]);
    expect((await policyRow(copy.id))!["adapted_from_title"]).toBe("Gas Laws, Revised");
  });

  it("an original that never published: no title from the copy's record", async () => {
    const orig = await newCourse();
    const copy = await newCourse(other);
    await linkCopy(copy, orig, "Secret Working Title");
    await publish(copy);
    const row = (await policyRow(copy.id))!;
    expect(row["adapted_from_title"]).toBeNull();
    expect(JSON.stringify(row)).not.toContain("Secret Working Title");
  });
});

describe("audit r1 M2 (DV.3, DV.8): a v3 listing is repaired", () => {
  it("DV.3 a full rebuild recreates a lost v3 listing", async () => {
    const c = await newCourse();
    await publish(c);
    await db.query(`delete from public.discovery_courses where package_id = $1`, [c.id]);
    expect(await policyRow(c.id)).toBeUndefined();
    const report = (await sql.query<{ package_id: string; ok: boolean }>(`select * from public.discovery_rebuild_report()`)).rows;
    expect(report.find((r) => r.package_id === c.id)?.ok).toBe(true);
    expect(await policyRow(c.id)).toMatchObject({ title: "Gas Laws for Everyone", chapter_titles: ["Boyle and Charles"] });
  });

  it("DV.8 a failed refresh at a later Publish takes the old listing down and queues a retry that repairs it", async () => {
    const c = await newCourse();
    await publish(c, { over: { units: [{ slug: "ch1", title: "Withdrawnchapter" }] } });
    expect((await policyRow(c.id))!["chapter_titles"]).toEqual(["Withdrawnchapter"]);
    await db.query(`alter table public.discovery_courses add constraint dv8_r1 check (title <> 'Refresh Fails Once') not valid`);
    try {
      await publish(c, { over: { title: "Refresh Fails Once" } });
    } finally {
      await db.query(`alter table public.discovery_courses drop constraint dv8_r1`);
    }
    expect(await policyRow(c.id)).toBeUndefined(); // never the stale listing
    expect((await search("withdrawnchapter")).map((r) => r["package_id"])).not.toContain(c.id);
    expect(await pendingFor([c.id])).toBe(1);
    await sql.query(`select public.discovery_flush_pending(50)`);
    expect(await policyRow(c.id)).toMatchObject({ title: "Refresh Fails Once", chapter_titles: ["Boyle and Charles"] });
    expect(await pendingFor([c.id])).toBe(0);
  });
});

describe("audit r1 L1 (DV.6): only listed copies are counted", () => {
  it("a copy with a licence that isn't open, an unpublished copy and a leak-paused copy don't count", async () => {
    const orig = await newCourse();
    await publish(orig);
    const closed = await newCourse(other);
    await linkCopy(closed, orig, "Gas Laws for Everyone");
    await publish(closed, { over: { license: "ALL-RIGHTS-RESERVED" } });
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(0);
    const open = await newCourse(other);
    await linkCopy(open, orig, "Gas Laws for Everyone");
    await publish(open);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(1);
    await sql.query(`insert into public.course_watch (package_id, leak_paths, leak_commits, leak_found_at) values ($1, '{private/x.md}', '{${"a".repeat(40)}}', now())`, [open.id]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(0);
    await sql.query(`update public.course_watch set leak_closed_at = now() where package_id = $1`, [open.id]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(1);
    await db.query(`update public.packages set public_repo = null where id = $1`, [open.id]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(0);
  });
});

describe("audit r1 L3 (DV.1): the owner's credit follows a name change", () => {
  it("renaming the owner refreshes their listings and the credit their copies show", async () => {
    const someone = await seedUser(db, "renamer");
    await db.query(`update public.profiles set display_name = 'Before Name' where id = $1`, [someone]);
    const orig = await newCourse(someone);
    await publish(orig);
    const copy = await newCourse(other);
    await linkCopy(copy, orig, "Gas Laws for Everyone");
    await publish(copy);
    expect((await policyRow(orig.id))!["course_context"]).toMatchObject({ instructor: "Before Name" });
    await db.query(`update public.profiles set display_name = 'After Name' where id = $1`, [someone]);
    expect((await policyRow(orig.id))!["course_context"]).toMatchObject({ instructor: "After Name" });
    expect((await policyRow(copy.id))!["adapted_from_attribution"]).toBe("After Name");
    expect((await search("after name")).map((r) => r["package_id"])).toContain(orig.id);
  });
});

describe("audit r1 L4 (DV.6): the lineage trigger fires only on what the listing reads", () => {
  it("bookkeeping updates of course_upstreams refresh nothing; a changed link does", async () => {
    const orig = await newCourse();
    await publish(orig);
    const copy = await newCourse(other);
    await linkCopy(copy, orig, "Gas Laws for Everyone");
    const probe = async (set: string) => {
      await db.query(`begin`);
      try {
        // Every refresh in this transaction is queued instead of run, so the queue shows what fired.
        await db.query(`select set_config('alembic.discovery_cancelled', 'on', true)`);
        await sql.query(`update public.course_upstreams set ${set} where package_id = $1`, [copy.id]);
        return await pendingFor([copy.id, orig.id]);
      } finally {
        await db.query(`rollback`);
      }
    };
    // The listing reads only the link (upstream_id); the record's title, owner, licence and checks are not read.
    expect(await probe(`checked_public_sha = '${"d".repeat(40)}', licence = 'CC-BY-SA-4.0', upstream_title = 'Renamed Record', upstream_owner = null`)).toBe(0);
    expect(await probe(`upstream_id = 'pkg-somewhere-else'`)).toBe(2);
  });
});

describe("audit r1 L5 (DV.3): an old element row of a v3 course is never public", () => {
  it("a leftover discovery_elements row is neither readable nor searchable", async () => {
    const c = await newCourse();
    await publish(c);
    const doc = await seedDoc(db, { packageId: c.id, description: "Leftoverelement curve figure" });
    await db.query(
      `insert into public.discovery_elements (doc_id, package_id, repo, space, kind, permalink_class, path, title, license, package_title, listed_at, updated_at, fingerprint, search_text, search_vector)
       select d.doc_id, d.package_id, 'public', d.space, d.kind, d.permalink_class, d.path, 'Leftoverelement curve figure', 'CC-BY-4.0', 'x', now(), now(), 'f',
              'Leftoverelement curve figure', to_tsvector('english', 'Leftoverelement curve figure')
       from public.documents d where d.doc_id = $1
       on conflict (doc_id) do nothing`, [doc]);
    expect((await db.query(`select 1 from public.discovery_elements where doc_id = $1`, [doc])).rows.length).toBe(1);
    const read = await asRole(db, "anon", () => db.query(`select doc_id from public.discovery_elements where doc_id = $1`, [doc]));
    expect(read.rows).toEqual([]);
    const found = await asRole(db, "anon", () => db.query<{ doc_id: string }>(`select doc_id from public.discovery_search_elements(p_q => 'leftoverelement')`));
    expect(found.rows.map((r) => r.doc_id)).not.toContain(doc);
  });
});

describe("audit r1 L6 (DV.7): an old consent row of a v3 course stays private", () => {
  it("the public can't read a leftover 'List publicly' row of a listed v3 course", async () => {
    const c = await newCourse();
    await listPackage(db, c.id, owner);
    await publish(c);
    expect(await listed(c.id)).toBe(true);
    const read = await asRole(db, "anon", () => db.query(`select package_id from public.portal_registrations where package_id = $1`, [c.id]));
    expect(read.rows).toEqual([]);
  });
});

describe("audit r1 cost (DV.8): listings carry their own flag; the latest-run lookup is indexed", () => {
  it("a v3 listing is flagged listed; an old-model one is not; the run index exists", async () => {
    const c = await newCourse();
    await publish(c);
    expect((await db.query<{ listed: boolean | null }>(`select listed from public.discovery_courses where package_id = $1`, [c.id])).rows[0]!.listed).toBe(true);
    const old = await seedPackage(db, { owner, title: "Flag Oldmodel Course", listed: true });
    expect((await db.query<{ listed: boolean | null }>(`select listed from public.discovery_courses where package_id = $1`, [old])).rows[0]!.listed).toBeNull();
    const idx = (await db.query<{ def: string }>(`select indexdef def from pg_indexes where tablename = 'publish_runs' and indexname = 'publish_runs_committed'`)).rows[0];
    expect(idx?.def).toMatch(/\(package_id, committed_at DESC/);
  });
});

// ---------------------------------------------------------------------------
// Audit round 2 (spec §9).
// ---------------------------------------------------------------------------
let rawSeq = 0;
/** A site-built committed run recorded straight in SQL (bulk setups; no Publish job). */
async function rawRun(id: string, manifest: Record<string, unknown>) {
  await sql.query(
    `insert into public.publish_runs (id, package_id, by_user, working_sha, status, public_sha, public_manifest, committed_at, results)
     values ($1, $2, (select owner_id from public.packages where id = $2), 'w', 'site-built', $3, $4::text::jsonb, clock_timestamp(), $5::text::jsonb)`,
    [`00000000-0000-4000-9200-${(++rawSeq).toString(16).padStart(12, "0")}`, id, "c".repeat(40), JSON.stringify(manifest),
     JSON.stringify({ site: { url: `https://educator.github.io/${id}-site/` } })]);
}
const v3pm = (title: string, over: Record<string, unknown> = {}) =>
  ({ schemaVersion: 3, title, license: "CC-BY-4.0", units: [{ slug: "a", title: "Alpha" }], ...over });

describe("audit r2 M-a (DV.6): copies follow an original whose refresh failed", () => {
  it("the original's refresh fails as it leaves Discover; after the drain its copy names 'another course'", async () => {
    const orig = await newCourse();
    await publish(orig);
    const copy = await newCourse(other);
    await linkCopy(copy, orig, "Gas Laws for Everyone");
    await publish(copy);
    expect((await policyRow(copy.id))!["adapted_from_title"]).toBe("Gas Laws for Everyone");
    // The original's next refresh fails once (at the delete of its listing).
    await db.query(`create sequence public.r2_ma_seq`);
    await db.query(`create function public.r2_ma_fail() returns trigger language plpgsql as $$
      begin if old.package_id = '${orig.id}' and nextval('public.r2_ma_seq') = 1 then raise exception 'r2_ma'; end if; return old; end $$`);
    await db.query(`create trigger r2_ma_fail before delete on public.discovery_courses for each row execute function public.r2_ma_fail()`);
    try {
      await publish(orig, { site: false, over: { license: "ALL-RIGHTS-RESERVED" } });
    } finally {
      await db.query(`drop trigger r2_ma_fail on public.discovery_courses`);
    }
    expect(await policyRow(orig.id)).toBeUndefined();
    await sql.query(`select public.discovery_flush_pending(50)`);
    expect(await policyRow(copy.id)).toMatchObject({
      adapted_from_package_id: orig.id, adapted_from_title: null, adapted_from_url: null, adapted_from_attribution: null,
    });
  });
});

describe("audit r2 M-b (DV.8): a copy's refresh recounts its original only when the copy's listing comes or goes", () => {
  it("renaming a popular original refreshes its copies without recounting it per copy", async () => {
    const orig = await newCourse();
    await publish(orig);
    const n = 40;
    const ids = Array.from({ length: n }, (_, i) => `pkg-r2mb-${String(i).padStart(3, "0")}`);
    await db.query(`insert into public.packages (id, owner_id, title, manifest, storage, public_repo)
      select x, $1, 'C', jsonb_build_object('schemaVersion', 3, 'title', 'C'), 'github', jsonb_build_object('owner', 'Educator', 'name', x || '-site')
      from unnest($2::text[]) x`, [other, ids]);
    for (const id of ids) await rawRun(id, v3pm("Copy " + id));
    await sql.query(`insert into public.course_upstreams (package_id, upstream_id, upstream_title, adapted_by, adapted_public_sha, adopted_licence, licence)
      select x, $2, 'R', $1::uuid, repeat('b', 40), 'CC-BY-4.0', 'CC-BY-4.0' from unnest($3::text[]) x`, [other, orig.id, ids]);
    await sql.query(`select public.discovery_flush_pending(1000, interval '10 minutes')`);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(n);
    await db.query(`begin`);
    try {
      // Count the recounts (in this transaction only, rolled back): the same body, plus a tally.
      await db.query(`create table public.r2_mb_calls (n int)`);
      await db.query(`grant all on public.r2_mb_calls to service_role`);
      const def = (await db.query<{ d: string }>(`select pg_get_functiondef('public.discovery_v3_recount(text)'::regprocedure) d`)).rows[0]!.d;
      await db.exec(def.replace(/AS \$function\$\n/, "AS $function$\ninsert into public.r2_mb_calls values (1);\n"));
      await rawRun(orig.id, v3pm("Gas Laws, Popular"));
      await sql.query(`select public.discovery_flush_pending(1000, interval '10 minutes')`);
      const calls = (await db.query<{ calls: number }>(`select count(*)::int calls from public.r2_mb_calls`)).rows[0]!.calls;
      const followed = (await db.query<{ n: number }>(
        `select count(*)::int n from public.discovery_courses where package_id = any($1) and adapted_from_title = 'Gas Laws, Popular'`, [ids])).rows[0]!.n;
      expect(followed).toBe(n);
      expect(calls).toBeLessThanOrEqual(2); // the original's own refreshes at most; never one per copy
    } finally {
      await db.query(`rollback`);
    }
    // A copy that leaves Discover is still uncounted at once.
    await db.query(`update public.packages set archived_at = now() where id = $1`, [ids[0]]);
    expect((await policyRow(orig.id))!["adaptation_count"]).toBe(n - 1);
  });
});

describe("audit r2 L-a (DV.8): a failed refresh in the background drain takes a v3 listing down", () => {
  it("the stale listing goes, the back-off is kept, and a later drain repairs it", async () => {
    const c = await newCourse();
    await publish(c, { over: { title: "Drainstale Before" } });
    // A Publish whose refresh is only queued (the listing still shows the old title) ...
    await db.query(`begin`);
    await db.query(`select set_config('alembic.discovery_cancelled', 'on', true)`);
    await rawRun(c.id, v3pm("Drainstale After"));
    await db.query(`commit`);
    expect((await policyRow(c.id))!["title"]).toBe("Drainstale Before");
    expect(await pendingFor([c.id])).toBe(1);
    // ... and the drain's refresh of it fails.
    await db.query(`alter table public.discovery_courses add constraint r2_la check (title <> 'Drainstale After') not valid`);
    try {
      await sql.query(`select public.discovery_flush_pending(50)`);
    } finally {
      await db.query(`alter table public.discovery_courses drop constraint r2_la`);
    }
    expect(await policyRow(c.id)).toBeUndefined(); // never the stale listing
    const q = (await db.query<{ attempts: number; next_attempt_at: string | null }>(
      `select attempts, next_attempt_at from public.discovery_pending where package_id = $1`, [c.id])).rows[0];
    expect(q?.attempts).toBe(1);
    expect(q?.next_attempt_at).not.toBeNull(); // backs off as before
    await db.query(`update public.discovery_pending set next_attempt_at = null where package_id = $1`, [c.id]);
    await sql.query(`select public.discovery_flush_pending(50)`);
    expect((await policyRow(c.id))!["title"]).toBe("Drainstale After");
  });
});

describe("audit r2 L-b (DV.6): deleting an original clears what its copies show", () => {
  it("a deleted v3 original leaves its copy naming 'another course'", async () => {
    const orig = await newCourse();
    await publish(orig);
    const copy = await newCourse(other);
    await linkCopy(copy, orig, "Gas Laws for Everyone");
    await publish(copy);
    expect((await policyRow(copy.id))!["adapted_from_title"]).toBe("Gas Laws for Everyone");
    await db.query(`delete from public.packages where id = $1`, [orig.id]);
    expect(await policyRow(copy.id)).toMatchObject({
      adapted_from_package_id: orig.id, adapted_from_title: null, adapted_from_url: null, adapted_from_attribution: null,
    });
  });
});
