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
import { asRole, freshDatabase, listPackage, seedPackage, seedUser } from "./discovery-pglite";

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
      "discovery_v3_recount(text)", "discovery_v3_last_run(text)"]) {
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
