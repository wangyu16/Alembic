/** "Move my sources to Private → Files" (owner 2026-12-05): idempotent, safe on failure, only the person's own rows. */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { moveMySources, moveSourcesMessage, noteEntry, noteMarker, type MoveSourcesDeps, type OldSourceRow } from "./move-sources";

type Row = OldSourceRow & { package_id: string; uploader_id: string; removed_at: string | null };
const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

/** A tiny stand-in for the database: the old sources table and the upload ledger, by the queries the module sends. */
function fakeSql(rows: Row[], ledger: Array<{ sha: string; path: string }>) {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<{ rows: T[] }> {
      if (text.includes("from public.sources where")) {
        return { rows: rows.filter((r) => r.package_id === params[0] && r.uploader_id === params[1] && r.removed_at === null) as unknown as T[] };
      }
      if (text.startsWith("update public.sources set removed_at")) {
        for (const r of rows) if (r.package_id === params[0] && r.uploader_id === params[1] && (params[2] as string[]).includes(r.id) && r.removed_at === null) r.removed_at = "now";
        return { rows: [] };
      }
      if (text.includes("from public.course_blobs")) return { rows: ledger.filter((l) => l.path.startsWith(String(params[1]).replace(/%$/, ""))) as unknown as T[] };
      throw new Error(`unexpected query ${text}`);
    },
  };
}

const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const bytesOf = (s: string) => new TextEncoder().encode(s);
const row = (o: Partial<Row> & Pick<Row, "id" | "title" | "kind">): Row => ({
  rights_note: "", storage_key: o.kind === "file" ? `pkg/${o.id}` : null, size_bytes: o.kind === "file" ? 10 : null, created_at: "2026-11-01T10:00:00Z",
  package_id: "pkg", uploader_id: ME, removed_at: null, ...o,
});

let rows: Row[];
let ledger: Array<{ sha: string; path: string }>;
let tree: Array<{ path: string; sha: string }>;
let page: string | null;
let stored: Array<{ name: string; folder: string }>;
let pageWrites: Array<{ text: string; baseVersion: string | null; syncId: string }>;
let mirrored: string[];
let failStore: Set<string>;
let pageOutcome: "done" | "waiting" | "refused";
let unreadable: Set<string>;

function deps(): MoveSourcesDeps {
  return {
    sql: fakeSql(rows, ledger),
    limitBytes: 1000,
    readFile: async (r) => (unreadable.has(r.id) ? null : { bytes: bytesOf(`bytes of ${r.id}`), name: `${r.title}.pdf` }),
    blobSha: sha1,
    storeFile: async (f) => {
      if (failStore.has(f.name)) return { ok: false, message: "GitHub is busy" };
      stored.push({ name: f.name, folder: f.folder });
      const path = `private/files/${f.folder}/${f.name}`;
      ledger.push({ sha: sha1(f.bytes), path }); // the store's ledger row, before its change lands
      return { ok: true, path };
    },
    privateFiles: async () => tree,
    pagePath: "private/instructor/links-and-books.md",
    readPage: async () => page,
    newPageText: (t) => `{{nyml\nkind: document\n}}\n\n# ${t}\n`,
    writePage: async (w) => {
      pageWrites.push(w);
      if (pageOutcome === "done") page = w.text;
      return pageOutcome === "refused" ? { state: "refused", why: "no" } : { state: pageOutcome };
    },
    mirror: async (id) => { mirrored.push(id); },
  };
}

beforeEach(() => {
  rows = [
    row({ id: "src_a", title: "Chemistry textbook", kind: "file" }),
    row({ id: "src_b", title: "Lab manual", kind: "file" }),
    row({ id: "src_c", title: "NIST WebBook — https://webbook.nist.gov/", kind: "link", rights_note: "Public domain\n(US government)" }),
    row({ id: "src_d", title: "Atkins, Physical Chemistry, 11th ed.", kind: "book-description" }),
    row({ id: "src_x", title: "Someone else's", kind: "file", uploader_id: OTHER }),
    row({ id: "src_r", title: "Removed before", kind: "file", removed_at: "2026-01-01" }),
  ];
  ledger = []; tree = []; page = null; stored = []; pageWrites = []; mirrored = []; failStore = new Set(); unreadable = new Set(); pageOutcome = "done";
});

const live = () => rows.filter((r) => r.removed_at === null).map((r) => r.id);

describe("[MS-1] moving one person's sources", () => {
  it("files go to Sources through the store, links and books onto one page, then the person's rows are marked removed (not deleted)", async () => {
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r).toEqual({ files: 2, notes: 2, tooLarge: [], failed: [], waiting: false });
    expect(stored).toEqual([{ name: "Chemistry textbook.pdf", folder: "Sources" }, { name: "Lab manual.pdf", folder: "Sources" }]);
    expect(pageWrites).toHaveLength(1);
    expect(pageWrites[0]!.baseVersion).toBeNull();
    expect(page).toContain("# Links and books");
    expect(page).toContain(noteMarker("src_c"));
    expect(page).toContain("- [NIST WebBook](<https://webbook.nist.gov/>) (link, added 2026-11-01)\n  Public domain\n  (US government)");
    expect(page).toContain("- Atkins, Physical Chemistry, 11th ed. (book, added 2026-11-01)");
    expect(live()).toEqual(["src_x"]); // another person's row stays; the removed one stays removed
    expect(rows).toHaveLength(6); // nothing deleted
    expect(mirrored.sort()).toEqual(["src_a", "src_b", "src_c", "src_d"]);
    expect(moveSourcesMessage(r)).toMatch(/2 files are in Private → Files, in the folder “Sources”.*2 links and books are on the private page “Links and books”/);
  });

  it("[idempotent] twice: nothing new the second time, no duplicate file or page entry", async () => {
    await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    const second = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(second).toEqual({ files: 0, notes: 0, tooLarge: [], failed: [], waiting: false });
    expect(stored).toHaveLength(2);
    expect(pageWrites).toHaveLength(1);
    expect(moveSourcesMessage(second)).toBe("Nothing was left to move.");
  });

  it("[safe on failure] a file stored but its row not marked (a crash in between) isn't stored again on the re-run", async () => {
    ledger.push({ sha: sha1(bytesOf("bytes of src_a")), path: "private/files/Sources/Chemistry textbook.pdf" });
    tree.push({ path: "private/files/Sources/Lab manual.pdf", sha: sha1(bytesOf("bytes of src_b")) });
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r.files).toBe(2);
    expect(stored).toEqual([]);
    expect(live()).toEqual(["src_x"]);
  });

  it("[safe on failure] a partial run (one store refused, one file unreadable) leaves those rows, and a re-run finishes them", async () => {
    failStore.add("Lab manual.pdf");
    unreadable.add("src_a");
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r).toMatchObject({ files: 0, failed: ["Chemistry textbook", "Lab manual"] });
    expect(live()).toEqual(["src_a", "src_b", "src_x"]);
    expect(moveSourcesMessage(r)).toMatch(/Not moved yet: “Chemistry textbook”, “Lab manual”.*nothing is moved twice/);
    failStore.clear(); unreadable.clear();
    const again = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(again.files).toBe(2);
    expect(stored.map((s) => s.name)).toEqual(["Chemistry textbook.pdf", "Lab manual.pdf"]);
    expect(live()).toEqual(["src_x"]);
  });

  it("a file larger than a private file may be stays listed; nothing is read", async () => {
    rows[0]!.size_bytes = 5000;
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r.tooLarge).toEqual(["Chemistry textbook"]);
    expect(live()).toContain("src_a");
    expect(moveSourcesMessage(r)).toMatch(/Too large to keep as a private file/);
  });

  it("the page still on its way: the links and books aren't marked; pressing again queues the same change (same key), then finishes", async () => {
    pageOutcome = "waiting";
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r.waiting).toBe(true);
    expect(live()).toEqual(["src_c", "src_d", "src_x"]);
    await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(pageWrites).toHaveLength(2);
    expect(pageWrites[1]!.syncId).toBe(pageWrites[0]!.syncId); // the queue keeps one change for one key
    // It lands meanwhile: the next press finds the entries on the page and only marks them.
    page = pageWrites[0]!.text;
    pageOutcome = "done";
    const done = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(done.notes).toBe(2);
    expect(pageWrites).toHaveLength(2);
    expect(live()).toEqual(["src_x"]);
  });

  it("an existing page gets the new entries added at its end, from the version read; entries already on it are not written again", async () => {
    page = `{{nyml\nkind: document\n}}\n\n# Links and books\n\nMy own notes.\n\n${noteMarker("src_c")}\n- [NIST](<https://webbook.nist.gov/>) (link, added 2026-11-01)\n`;
    const before = page;
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r.notes).toBe(2);
    expect(pageWrites).toHaveLength(1);
    expect(pageWrites[0]!.baseVersion).toBe(createHash("sha256").update(before, "utf8").digest("hex"));
    expect(pageWrites[0]!.text.startsWith(before.trimEnd())).toBe(true);
    expect(pageWrites[0]!.text.split(noteMarker("src_c")).length).toBe(2); // once
    expect(pageWrites[0]!.text).toContain(noteMarker("src_d"));
  });

  it("a page the course refuses leaves the links and books listed", async () => {
    pageOutcome = "refused";
    const r = await moveMySources(deps(), { packageId: "pkg", actorId: ME });
    expect(r.failed).toEqual(["NIST WebBook — https://webbook.nist.gov/", "Atkins, Physical Chemistry, 11th ed."]);
    expect(live()).toEqual(["src_c", "src_d", "src_x"]);
  });
});

describe("[MS-2] a link or book as page text", () => {
  it("escapes markdown in titles and keeps only web addresses as links", () => {
    const e = noteEntry({ id: "src_z", title: "A *bold* [x](javascript:alert(1)) — https://example.org/a b", kind: "link", rights_note: "", created_at: "2026-11-02T00:00:00Z" });
    expect(e).not.toMatch(/[^\\]\]\(javascript/); // only escaped: no link to it
    expect(e.startsWith(`${noteMarker("src_z")}\n- `)).toBe(true);
    const book = noteEntry({ id: "src_y", title: "<script>alert(1)</script>", kind: "book-description", rights_note: "line one\n\nline <b>two</b>", created_at: "2026-11-02T00:00:00Z" });
    expect(book).not.toContain("<script>");
    expect(book).toContain("\\<script\\>");
    expect(book).not.toContain("<b>");
  });
});
