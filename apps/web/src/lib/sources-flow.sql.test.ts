/**
 * The sources flow (module B4, lib/sources.ts) over the real tables (migration 0041; PGlite): the service connection writes the row and
 * queues the mirror; members read through their own role. Adversarial: a co-author can't open another person's
 * unshared file (nor can the owner), a non-member gets nothing, the storage key never reaches a member (not through
 * the table, not through the mirror), the size limit holds before anything is stored, and removal really deletes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { SourcePointerSchema } from "@alembic/package-contract";
import { MemorySourceStore } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
const { addFileSource, addNoteSource, MEMBER_COLUMNS, removeSource, SOURCE_MAX_BYTES, sourceFileLink, writePointer } = await import("./sources");

let db: PGlite;
let owner: string, a: string, b: string, outsider: string, pkg: string;
const store = new MemorySourceStore();
const sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)) };
const deps = () => ({ sql, store });
const bytes = (s: string) => new TextEncoder().encode(s);
async function* stream(...parts: string[]) { for (const p of parts) yield bytes(p); }
const asMember = <T,>(user: string, fn: () => Promise<T>) => asRole(db, "authenticated", fn, user);

async function mirrorRows(id: string) {
  const { rows } = await db.query<{ kind: string; payload: { files: Array<{ path: string; text: string }>; force?: boolean } }>(
    `select kind, payload from public.write_queue where package_id = $1 and idem_key like $2 order by seq`, [pkg, `system:source:${id}:%`]);
  return rows;
}
async function upload(actor: string, text = "the notes", title = "Lecture notes.pdf") {
  const out = await addFileSource(deps(), { packageId: pkg, actorId: actor, title, contentType: "application/pdf", sizeBytes: bytes(text).length, body: stream(text) });
  if (!out.ok) throw new Error(out.message);
  return out.id;
}
const keyOf = async (id: string) => (await db.query<{ k: string | null }>(`select storage_key as k from public.sources where id = $1`, [id])).rows[0]!.k;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  a = await seedUser(db, "coa");
  b = await seedUser(db, "cob");
  outsider = await seedUser(db, "outsider");
  pkg = await seedPackage(db, { owner });
  for (const u of [a, b]) await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, u]);
}, 180_000);
afterAll(async () => { await db?.close(); });

describe("adding a file", () => {
  it("streams it to the store with its hash, records the row and queues a mirror that matches the contract", async () => {
    const id = await upload(a);
    const key = await keyOf(id);
    expect(key).toMatch(new RegExp(`^${pkg}/[0-9a-f]{32}$`));
    expect(new TextDecoder().decode(store.objects.get(key!)!)).toBe("the notes");
    const { rows } = await db.query<{ sha256: string; size_bytes: string; uploader_id: string; kind: string }>(`select sha256, size_bytes, uploader_id, kind from public.sources where id = $1`, [id]);
    expect(rows[0]!.sha256).toBe((await store.stat(key!))!.sha256);
    expect(Number(rows[0]!.size_bytes)).toBe(9);
    const mirror = await mirrorRows(id);
    expect(mirror).toHaveLength(1);
    expect(mirror[0]!.kind).toBe("system");
    expect(mirror[0]!.payload.force).toBe(true);
    const f = mirror[0]!.payload.files[0]!;
    expect(f.path).toBe(`private/sources/${id}.json`);
    const pointer = SourcePointerSchema.parse(JSON.parse(f.text));
    expect(pointer).toMatchObject({ id, kind: "file", uploader: a, aiAllowed: false, sharedWithCourse: false, size: 9, removedAt: null });
    // The mirror sits in the private space, which every member and the assistant read: no storage key in it.
    expect(pointer.storageKey).toBeUndefined();
    expect(f.text).not.toContain(key!.split("/")[1]!);
  });

  it("refuses a file over the limit before reading or storing anything", async () => {
    const before = store.objects.size;
    let read = false;
    async function* never() { read = true; yield bytes("x"); }
    const out = await addFileSource(deps(), { packageId: pkg, actorId: a, title: "big", contentType: "video/mp4", sizeBytes: SOURCE_MAX_BYTES + 1, body: never() });
    expect(out).toMatchObject({ ok: false, status: 413 });
    expect(read).toBe(false);
    expect(store.objects.size).toBe(before);
    // Exactly the limit is allowed by the check (not stored here: the stream is short, so it is refused as incomplete).
    const exact = await addFileSource(deps(), { packageId: pkg, actorId: a, title: "exact", contentType: "video/mp4", sizeBytes: SOURCE_MAX_BYTES, body: stream("x") });
    expect(exact).toMatchObject({ ok: false, status: 400 });
    expect(store.objects.size).toBe(before);
  });

  it("a body longer than it declared is refused and nothing is kept (no row, no object)", async () => {
    const before = store.objects.size;
    const { rows: [n0] } = await db.query<{ n: number }>(`select count(*)::int as n from public.sources`);
    const out = await addFileSource(deps(), { packageId: pkg, actorId: a, title: "liar", contentType: "text/plain", sizeBytes: 3, body: stream("abc", "def") });
    expect(out).toMatchObject({ ok: false, status: 413 });
    expect(store.objects.size).toBe(before);
    const { rows: [n1] } = await db.query<{ n: number }>(`select count(*)::int as n from public.sources`);
    expect(n1!.n).toBe(n0!.n);
  });

  it("a non-member can't add a source (nothing stored)", async () => {
    const before = store.objects.size;
    const out = await addFileSource(deps(), { packageId: pkg, actorId: outsider, title: "x", contentType: "text/plain", sizeBytes: 1, body: stream("x") });
    expect(out).toMatchObject({ ok: false, status: 404 });
    expect(store.objects.size).toBe(before);
  });
});

describe("opening a file", () => {
  it("only its uploader, until it is shared; never the owner of someone else's unshared file; never a non-member", async () => {
    const id = await upload(a, "private reading");
    const key = (await keyOf(id))!;
    const mine = await sourceFileLink(deps(), { packageId: pkg, actorId: a, sourceId: id });
    expect(mine.ok && mine.url).toContain(encodeURIComponent(key));
    expect(mine.ok && mine.url).toContain("ttl=60");
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: b, sourceId: id })).toMatchObject({ ok: false, status: 403 });
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: owner, sourceId: id })).toMatchObject({ ok: false, status: 403 });
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: outsider, sourceId: id })).toMatchObject({ ok: false, status: 404 });
    // A course the source isn't in: not found, even for its uploader.
    const other = await seedPackage(db, { owner: a });
    expect(await sourceFileLink(deps(), { packageId: other, actorId: a, sourceId: id })).toMatchObject({ ok: false, status: 404 });

    // B can't change A's flags; A can't share without confirming the licence allows it.
    await expect(asMember(b, () => db.query(`select public.source_set_flags($1, true, true, true)`, [id]))).rejects.toThrow(/Only the person who uploaded/);
    await expect(asMember(a, () => db.query(`select public.source_set_flags($1, false, true, false)`, [id]))).rejects.toThrow(/license allows it/);
    await asMember(a, () => db.query(`select public.source_set_flags($1, true, true, true)`, [id]));
    await writePointer(sql, pkg, id);
    const last = (await mirrorRows(id)).at(-1)!;
    expect(SourcePointerSchema.parse(JSON.parse(last.payload.files[0]!.text))).toMatchObject({ aiAllowed: true, sharedWithCourse: true });

    expect((await sourceFileLink(deps(), { packageId: pkg, actorId: b, sourceId: id })).ok).toBe(true);
    expect((await sourceFileLink(deps(), { packageId: pkg, actorId: owner, sourceId: id })).ok).toBe(true);
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: outsider, sourceId: id })).toMatchObject({ ok: false, status: 404 });
  });

  it("a link or a book has no file to open; a forged id is not found", async () => {
    const link = await addNoteSource({ sql }, { packageId: pkg, actorId: a, kind: "link", title: "Data", address: "https://example.org/data" });
    expect(link.ok).toBe(true);
    if (link.ok) expect(await sourceFileLink(deps(), { packageId: pkg, actorId: a, sourceId: link.id })).toMatchObject({ ok: false, status: 404 });
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: a, sourceId: "src_../../x" })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("what a member can read", () => {
  it("every column but the storage key; a non-member reads nothing", async () => {
    await upload(a, "column check");
    await expect(asMember(a, () => db.query(`select storage_key from public.sources where package_id = $1`, [pkg]))).rejects.toThrow(/permission denied/);
    await expect(asMember(b, () => db.query(`select * from public.sources where package_id = $1`, [pkg]))).rejects.toThrow(/permission denied/);
    const seen = await asMember(b, () => db.query<Record<string, unknown>>(`select ${MEMBER_COLUMNS} from public.sources where package_id = $1`, [pkg]));
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const r of seen.rows) expect(Object.keys(r)).not.toContain("storage_key");
    const none = await asMember(outsider, () => db.query(`select ${MEMBER_COLUMNS} from public.sources where package_id = $1`, [pkg]));
    expect(none.rows).toHaveLength(0);
    // Members can't write the table at all (only the server does).
    await expect(asMember(a, () => db.query(`update public.sources set shared_with_course = true where package_id = $1`, [pkg]))).rejects.toThrow(/permission denied/);
    await expect(asMember(a, () => db.query(`insert into public.sources (id, package_id, uploader_id, title, kind) values ('src_aaaaaaaaaaaaaaaaaaaaaaaaaa', $1, $2, 't', 'link')`, [pkg, a]))).rejects.toThrow(/permission denied/);
  });
});

describe("links and books", () => {
  it("keeps only web addresses; a book needs its description", async () => {
    for (const address of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "not a url", ""]) {
      expect(await addNoteSource({ sql }, { packageId: pkg, actorId: a, kind: "link", title: "x", address })).toMatchObject({ ok: false, status: 400 });
    }
    expect(await addNoteSource({ sql }, { packageId: pkg, actorId: a, kind: "book-description", title: "   " })).toMatchObject({ ok: false, status: 400 });
    expect(await addNoteSource({ sql }, { packageId: pkg, actorId: outsider, kind: "book-description", title: "A book" })).toMatchObject({ ok: false, status: 404 });
    const book = await addNoteSource({ sql }, { packageId: pkg, actorId: b, kind: "book-description", title: "Chemistry, 15th ed.", rightsNote: "My own copy" });
    expect(book.ok).toBe(true);
    if (book.ok) {
      const p = SourcePointerSchema.parse(JSON.parse((await mirrorRows(book.id))[0]!.payload.files[0]!.text));
      expect(p).toMatchObject({ kind: "book-description", title: "Chemistry, 15th ed.", rightsNote: "My own copy" });
      expect(p.sha256).toBeUndefined();
      expect(p.size).toBeUndefined();
    }
  });
});

describe("removing", () => {
  it("the uploader or the owner only; the file is really deleted and the mirror says removed", async () => {
    const id = await upload(a, "to be removed");
    const key = (await keyOf(id))!;
    expect(await removeSource(deps(), { packageId: pkg, actorId: b, sourceId: id })).toMatchObject({ ok: false, status: 403 });
    expect(await removeSource(deps(), { packageId: pkg, actorId: outsider, sourceId: id })).toMatchObject({ ok: false, status: 404 });
    expect(store.objects.has(key)).toBe(true);
    expect(await removeSource(deps(), { packageId: pkg, actorId: owner, sourceId: id })).toEqual({ ok: true });
    expect(store.objects.has(key)).toBe(false);
    const { rows } = await db.query<{ removed_at: string | null; storage_key: string | null; sha256: string | null }>(`select removed_at, storage_key, sha256 from public.sources where id = $1`, [id]);
    expect(rows[0]!.removed_at).not.toBeNull();
    expect(rows[0]!.storage_key).toBeNull();
    expect(rows[0]!.sha256).not.toBeNull(); // the facts stay; the file is gone
    const last = (await mirrorRows(id)).at(-1)!;
    expect(SourcePointerSchema.parse(JSON.parse(last.payload.files[0]!.text)).removedAt).not.toBeNull();
    expect(await sourceFileLink(deps(), { packageId: pkg, actorId: a, sourceId: id })).toMatchObject({ ok: false, status: 404 });
    expect(await removeSource(deps(), { packageId: pkg, actorId: a, sourceId: id })).toMatchObject({ ok: false, status: 404 });
  });

  it("a co-author removes their own; if the store can't delete, nothing is marked removed", async () => {
    const id = await upload(b, "mine");
    const failing = { ...store, delete: async () => { throw new Error("down"); } } as unknown as MemorySourceStore;
    expect(await removeSource({ sql, store: failing }, { packageId: pkg, actorId: b, sourceId: id })).toMatchObject({ ok: false, status: 503 });
    expect((await db.query<{ r: string | null }>(`select removed_at as r from public.sources where id = $1`, [id])).rows[0]!.r).toBeNull();
    expect(await removeSource(deps(), { packageId: pkg, actorId: b, sourceId: id })).toEqual({ ok: true });
  });
});
