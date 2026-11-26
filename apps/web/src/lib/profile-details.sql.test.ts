/**
 * Profile details (migration 0105): title, affiliation, bio, web page. Who may write them (the person, their own row,
 * these columns only), what the database refuses, and who reads them (fellow members of a course; anyone, for a listed
 * course's owner only). Real Postgres (PGlite) with every migration applied.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedDoc, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
let coauthor: string;
let outsider: string;
let listed: string;
let unlisted: string;

async function attempt(fn: () => Promise<unknown>): Promise<"ok" | "refused"> {
  try {
    await fn();
    return "ok";
  } catch {
    return "refused";
  }
}

const as = <T>(user: string, fn: () => Promise<T>) => asRole(db, "authenticated", fn, user);
const setOwn = (user: string, column: string, value: unknown) =>
  attempt(() => as(user, () => db.query(`update public.profiles set ${column} = $1 where id = $2`, [value, user])));
const detailsOf = async (user: string) =>
  (await db.query<Record<string, unknown>>(`select title, affiliation, bio, website from public.profiles where id = $1`, [user])).rows[0]!;

const DETAILS = {
  title: "Associate Professor",
  affiliation: "University of Louisiana at Lafayette",
  bio: "I teach general chemistry.\n\nI like lab work.",
  website: "https://chem.example.edu/wang",
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  coauthor = await seedUser(db, "coauthor");
  outsider = await seedUser(db, "outsider");
  listed = await seedPackage(db, { owner, listed: true });
  await seedDoc(db, { packageId: listed });
  unlisted = await seedPackage(db, { owner });
  for (const p of [listed, unlisted]) {
    await db.query(`insert into public.course_members (package_id, user_id, role, added_by) values ($1, $2, 'co-author', $3)`, [p, coauthor, owner]);
  }
  await db.query(`update public.profiles set display_name = 'Dr. Ada Owner' where id = $1`, [owner]);
}, 90_000);
afterAll(async () => {
  await db?.close();
});

describe("PD.1 a person sets their own details, and only their own", () => {
  it("[PD.1] each detail can be set and cleared on one's own row", async () => {
    for (const [column, value] of Object.entries(DETAILS)) {
      expect(await setOwn(owner, column, value)).toBe("ok");
    }
    expect(await detailsOf(owner)).toEqual(DETAILS);
    expect(await setOwn(coauthor, "title", "Lecturer")).toBe("ok");
    expect(await setOwn(coauthor, "title", null)).toBe("ok");
    expect((await detailsOf(coauthor))["title"]).toBeNull();
    const mine = await as(owner, () => db.query<Record<string, unknown>>(`select title, website from public.profiles where id = $1`, [owner]));
    expect(mine.rows[0]).toEqual({ title: DETAILS.title, website: DETAILS.website });
  });

  it("[PD.1] nobody can change another person's details", async () => {
    const r = await as(outsider, () =>
      db.query(`update public.profiles set title = 'Impostor', website = 'https://evil.example.com' where id = $1`, [owner]),
    );
    expect(r.affectedRows ?? 0).toBe(0);
    expect(await detailsOf(owner)).toEqual(DETAILS);
    // Nor read them straight from the table.
    const seen = await as(outsider, () => db.query(`select title from public.profiles where id = $1`, [owner]));
    expect(seen.rows).toHaveLength(0);
    const anon = await asRole(db, "anon", () => db.query(`select title from public.profiles`));
    expect(anon.rows).toHaveLength(0);
  });

  it("[PD.1] the other columns are still not the person's to set (is_admin, ai_status, GitHub fields)", async () => {
    expect(await setOwn(owner, "is_admin", true)).toBe("refused");
    expect(await setOwn(owner, "ai_status", "approved")).toBe("refused");
    expect(await setOwn(owner, "github_username", "someone-else")).toBe("refused");
    expect(await setOwn(owner, "github_installation_id", 1)).toBe("refused");
    expect(await setOwn(owner, "display_name", "Ada")).toBe("ok");
    await db.query(`update public.profiles set display_name = 'Dr. Ada Owner' where id = $1`, [owner]);
  });
});

describe("PD.2 the database refuses what the app would never save", () => {
  it("[PD.2] too long, a line break in a one-line field, a control character, a web page that isn't https", async () => {
    expect(await setOwn(coauthor, "title", "x".repeat(101))).toBe("refused");
    expect(await setOwn(coauthor, "title", "x".repeat(100))).toBe("ok");
    expect(await setOwn(coauthor, "title", "Dean\nof Science")).toBe("refused");
    expect(await setOwn(coauthor, "affiliation", "y".repeat(201))).toBe("refused");
    expect(await setOwn(coauthor, "affiliation", "y".repeat(200))).toBe("ok");
    expect(await setOwn(coauthor, "bio", "z".repeat(501))).toBe("refused");
    expect(await setOwn(coauthor, "bio", "Line one\nLine two")).toBe("ok");
    expect(await setOwn(coauthor, "bio", "bell\u0007")).toBe("refused");
    expect(await setOwn(coauthor, "website", "http://example.edu")).toBe("refused");
    expect(await setOwn(coauthor, "website", "javascript:alert(1)")).toBe("refused");
    expect(await setOwn(coauthor, "website", "https://exa mple.edu")).toBe("refused");
    expect(await setOwn(coauthor, "website", `https://example.edu/${"a".repeat(300)}`)).toBe("refused");
    expect(await setOwn(coauthor, "website", "https://example.edu/me")).toBe("ok");
    // Characters, not bytes: 100 accented letters fit.
    expect(await setOwn(coauthor, "title", "é".repeat(100))).toBe("ok");
  });
});

describe("PD.3 fellow members of a course read each other's details", () => {
  const members = (user: string, p: string) =>
    as(user, () => db.query<Record<string, unknown>>(`select * from public.course_member_profiles($1)`, [p])).then((r) => r.rows);

  it("[PD.3] a member sees every member's details; an outsider sees nobody", async () => {
    const rows = await members(coauthor, unlisted);
    const o = rows.find((r) => r["user_id"] === owner)!;
    expect(o).toMatchObject({ role: "owner", display_name: "Dr. Ada Owner", ...DETAILS });
    expect(Object.keys(o).sort()).toEqual(
      ["affiliation", "bio", "deputy_until", "display_name", "github_username", "role", "title", "user_id", "website"],
    );
    expect(await members(outsider, unlisted)).toEqual([]);
  });

  it("[PD.3] still closed to the public (anon cannot call it)", async () => {
    expect(await attempt(() => asRole(db, "anon", () => db.query(`select * from public.course_member_profiles($1)`, [listed])))).toBe("refused");
  });
});

describe("PD.4 a listed course's page shows its owner's details, and nothing else", () => {
  const ownerOf = (role: "anon" | "authenticated", p: string, user?: string) =>
    asRole(db, role, () => db.query<Record<string, unknown>>(`select * from public.discovery_course_owner($1)`, [p]), user).then((r) => r.rows);

  it("[PD.4] anyone, signed in or not, reads a listed course's owner: name and details only", async () => {
    const listedRow = await asRole(db, "anon", () => db.query(`select package_id from public.discovery_courses where package_id = $1`, [listed]));
    expect(listedRow.rows).toHaveLength(1); // the course page itself resolves
    const rows = await ownerOf("anon", listed);
    expect(rows).toEqual([{ display_name: "Dr. Ada Owner", github_username: "owner", ...DETAILS }]);
    expect(await ownerOf("authenticated", listed, outsider)).toEqual(rows);
  });

  it("[PD.4] the name falls back to the GitHub name, as the listing credits it", async () => {
    await db.query(`update public.profiles set display_name = '  ' where id = $1`, [owner]);
    expect((await ownerOf("anon", listed))[0]!["display_name"]).toBe("owner");
    await db.query(`update public.profiles set display_name = 'Dr. Ada Owner' where id = $1`, [owner]);
  });

  it("[PD.4] nothing for a course that isn't listed, is archived, or doesn't exist; never a co-author", async () => {
    expect(await ownerOf("anon", unlisted)).toEqual([]);
    expect(await ownerOf("authenticated", unlisted, coauthor)).toEqual([]);
    expect(await ownerOf("anon", "no-such-course")).toEqual([]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [listed]);
    expect(await ownerOf("anon", listed)).toEqual([]);
    await db.query(`update public.packages set archived_at = null where id = $1`, [listed]);
    expect(await ownerOf("anon", listed)).toHaveLength(1);
  });

  it("[PD.4] its result has no other profile column (is_admin, ai_status, installation)", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select unnest(p.proargnames) as name from pg_proc p where p.proname = 'discovery_course_owner'`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual(
      ["affiliation", "bio", "display_name", "github_username", "p_package_id", "title", "website"],
    );
  });
});

describe("PD.8 Discover's cards read the owners of a page of listed courses in one call", () => {
  const ownersOf = (role: "anon" | "authenticated", ids: string[], user?: string) =>
    asRole(db, role, () => db.query<Record<string, unknown>>(`select * from public.discovery_course_owners($1::text[]) order by package_id`, [ids]), user).then(
      (r) => r.rows,
    );

  it("[PD.8] one call answers for every listed course on the page: its owner's name, title and affiliation only", async () => {
    const other = await seedUser(db, "second-owner");
    const second = await seedPackage(db, { owner: other, listed: true });
    await seedDoc(db, { packageId: second });
    const rows = await ownersOf("anon", [listed, second, unlisted, "no-such-course"]);
    expect(rows).toEqual(
      [
        { package_id: listed, display_name: "Dr. Ada Owner", github_username: "owner", title: DETAILS.title, affiliation: DETAILS.affiliation },
        { package_id: second, display_name: "second-owner", github_username: "second-owner", title: null, affiliation: null },
      ].sort((a, b) => a.package_id.localeCompare(b.package_id)),
    );
    expect(await ownersOf("authenticated", [listed, second], outsider)).toEqual(rows);
    // The same id twice is one row; no ids is no rows.
    expect(await ownersOf("anon", [listed, listed])).toHaveLength(1);
    expect(await ownersOf("anon", [])).toEqual([]);
  });

  it("[PD.8] nothing for a course that isn't listed or is archived; never a co-author, even asking as one", async () => {
    expect(await ownersOf("anon", [unlisted])).toEqual([]);
    expect(await ownersOf("authenticated", [unlisted], coauthor)).toEqual([]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [listed]);
    expect(await ownersOf("anon", [listed])).toEqual([]);
    await db.query(`update public.packages set archived_at = null where id = $1`, [listed]);
    const rows = await ownersOf("authenticated", [listed], coauthor);
    expect(rows.map((r) => r["github_username"])).toEqual(["owner"]);
    expect(JSON.stringify(rows)).not.toContain("coauthor");
  });

  it("[PD.8] at most 50 courses a call (Discover's largest page): 50 answer, 51 are refused", async () => {
    const fifty = [listed, ...Array.from({ length: 49 }, (_, i) => `pkg-none-${i}`)];
    expect(await ownersOf("anon", fifty)).toHaveLength(1);
    expect(await attempt(() => ownersOf("anon", [...fifty, "pkg-none-x"]))).toBe("refused");
  });

  it("[PD.8] its result has no other profile column (no bio, web page, is_admin, email)", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select unnest(p.proargnames) as name from pg_proc p where p.proname = 'discovery_course_owners'`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual(["affiliation", "display_name", "github_username", "p_package_ids", "package_id", "title"]);
  });
});

describe("PD.5 the grants", () => {
  it("[PD.5] authenticated may update exactly display_name, title, affiliation, bio and website of profiles", async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
        where table_schema = 'public' and table_name = 'profiles' and grantee = 'authenticated' and privilege_type = 'UPDATE'
        order by 1`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(["affiliation", "bio", "display_name", "title", "website"]);
    for (const role of ["anon", "authenticated"]) {
      const { rows: t } = await db.query<{ ok: boolean }>(`select has_table_privilege($1, 'public.profiles', 'UPDATE') as ok`, [role]);
      expect(t[0]!.ok).toBe(false);
    }
  });
});
