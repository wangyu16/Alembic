/**
 * Blind round G9 (2026-11-16) fixes for hand-out-v3:
 * - H5: a returned folder whose course records are damaged (the hand-out note or the settings file cut short, or a
 *   review-history file that isn't readable) is refused in plain words, never read as "nothing changed";
 * - H1: the handed-out folder holds the course as the owner may see it: no pointer to a removed source, and no other
 *   person's account id (two people: the owner and a co-author).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { HANDOUT_MARKER, handoutMarker, planBundle, previewHandBack, runHandBack, type HandBackDeps, type HandoutRow } from "./handout";

const enc = (t: string) => new TextEncoder().encode(t);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const UNITS = [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }];
const OWNER = "613d5373-8ff7-4e08-8c8a-9237c5ca5963";
const COAUTHOR = "82e2af6f-17cd-4599-a912-865b1715ece4";
const pointer = (id: string, title: string, uploader: string, removedAt: string | null) =>
  enc(`${JSON.stringify({ schema: "alembic.source/1", id, title, kind: "link", uploader, aiAllowed: false, sharedWithCourse: false, rightsNote: "", removedAt }, null, 2)}\n`);

function course(): Map<string, Uint8Array> {
  return new Map<string, Uint8Array>([
    ["alembic.json", enc(JSON.stringify({ packageId: "pkg-chem-abc123", schemaVersion: 3, title: "Chem", units: UNITS }, null, 2))],
    ["study-guide/gases.md", enc("# Gases\n")],
    ["study-guide/atoms.md", enc("# Atoms\n")],
    ["practice/gases.md", enc("# Practice\n")],
    ["README.md", enc("# Chem\n")],
    ["private/coursewerk/STEERING.json", enc('{"v":1}\n')],
    ["private/sources/src_owneraaaaaaaaaaaaaaaaaaaaa.json", pointer("src_owneraaaaaaaaaaaaaaaaaaaaa", "Owner's book", OWNER, null)],
    ["private/sources/src_coauthorbbbbbbbbbbbbbbbbbbb.json", pointer("src_coauthorbbbbbbbbbbbbbbbbbbb", "Co-author's notes — https://example.org/notes", COAUTHOR, null)],
    ["private/sources/src_removedcccccccccccccccccccc.json", pointer("src_removedcccccccccccccccccccc", "[G9] co-author link — https://example.org/g9-coauthor", COAUTHOR, "2026-11-16T23:09:23.426Z")],
    ["private/sources/src_ownremovedddddddddddddddddd.json", pointer("src_ownremovedddddddddddddddddd", "Owner's removed file", OWNER, "2026-11-16T23:09:29.990Z")],
  ]);
}
const tree = (m: Map<string, Uint8Array>) => [...m].map(([path, bytes]) => ({ path, bytes }));
const handedOut = () => planBundle(tree(course()), { ownerId: OWNER });

function returned(edit: (m: Map<string, Uint8Array>) => void = () => {}): Map<string, Uint8Array> {
  const m = new Map(handedOut().files);
  m.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-chem-abc123", handoutId: "h1", title: "Chem", at: "2026-11-16T23:10:17.349Z" }));
  edit(m);
  return m;
}
function fakeDeps() {
  const b = handedOut();
  const h: HandoutRow = { id: "h1", packageId: "pkg-chem-abc123", state: "out", head: "a".repeat(40), at: "2026-11-16T23:10:17Z", tags: b.tags, logParts: b.logParts };
  const queued: string[] = [];
  let begun = 0;
  const deps: HandBackDeps = {
    handouts: async () => [h],
    course: async () => ({ units: UNITS, title: "Chem" }),
    begin: async () => { begun++; return { id: "hb-1", status: "checking", late: false, repeat: false, attempt: 1 }; },
    earlierLog: async () => "",
    chainCheck: async () => ({ ok: true, problems: [], records: 0, head: null }),
    storeFigure: async (_p, bytes) => ({ sha: createHash("sha1").update(bytes).digest("hex"), size: bytes.length }),
    rememberBase: async () => {},
    enqueue: async (i) => { queued.push(i.idem); return `row:${i.idem}`; },
    staged: async () => true,
    refuse: async () => {},
  };
  return { deps, queued, begun: () => begun };
}
const input = (files: Map<string, Uint8Array>) => ({ packageId: "pkg-chem-abc123", files, bundleSha: "f".repeat(64), personName: "Ana" });
const cut = (b: Uint8Array) => b.subarray(0, Math.floor(b.length / 2));

describe("G9 H5: damaged course records are refused in plain words, never 'nothing changed'", () => {
  const cases: Array<[string, (m: Map<string, Uint8Array>) => void]> = [
    ["the hand-out note cut short", (m) => m.set(HANDOUT_MARKER, cut(m.get(HANDOUT_MARKER)!))],
    ["the hand-out note missing which hand-out it is", (m) => m.set(HANDOUT_MARKER, enc('{"alembic":"handout","course":"pkg-chem-abc123"}'))],
    ["the settings file cut short", (m) => m.set("alembic.json", cut(m.get("alembic.json")!))],
    ["the settings file without its chapters", (m) => m.set("alembic.json", enc('{"title":"Chem"}'))],
    ["the settings file not an object", (m) => m.set("alembic.json", enc("[]"))],
    ["a review-history file cut short", (m) => m.set("private/coursewerk/STEERING.json", enc('{"v":'))],
  ];
  for (const [what, edit] of cases) {
    it(`${what}: refused before anything is claimed, with what's wrong and what to do`, async () => {
      const f = fakeDeps();
      const folder = returned(edit);
      const p = await previewHandBack(input(folder), f.deps);
      expect(p.ok).toBe(false);
      if (p.ok) return;
      expect(p.message).toMatch(/damaged/i);
      expect(p.problems.join(" ")).toMatch(/download/i);
      expect(`${p.message} ${p.problems.join(" ")}`).not.toMatch(/\.json|alembic\/|private\//);
      const r = await runHandBack(input(folder), f.deps);
      expect(r.ok).toBe(false);
      expect(f.queued).toEqual([]);
    });
  }

  it("a sound folder still comes back; a settings file removed or edited (still readable) stays a note, not a refusal", async () => {
    const f = fakeDeps();
    expect(await previewHandBack(input(returned((m) => m.set("practice/gases.md", enc("# P2\n")))), f.deps)).toMatchObject({ ok: true, summary: { changed: 1 } });
    expect(await previewHandBack(input(returned((m) => m.delete("alembic.json"))), f.deps)).toMatchObject({ ok: true, summary: { settingsChanged: true } });
    const edited = returned((m) => m.set("alembic.json", enc(JSON.stringify({ title: "Renamed", units: [{ slug: "gases", title: "Gas laws" }] }))));
    expect(await previewHandBack(input(edited), f.deps)).toMatchObject({ ok: true, summary: { settingsChanged: true } });
  });
});

describe("G9 H1: the handed-out folder holds the course as the owner may see it (two people)", () => {
  it("no pointer to a removed source (the owner's or a co-author's), and no other person's account id anywhere", () => {
    const b = handedOut();
    const sources = [...b.files.keys()].filter((p) => p.startsWith("private/sources/")).sort();
    expect(sources).toEqual(["private/sources/src_coauthorbbbbbbbbbbbbbbbbbbb.json", "private/sources/src_owneraaaaaaaaaaaaaaaaaaaaa.json"]);
    const all = [...b.files.values()].map(dec).join("\n");
    expect(all).not.toContain(COAUTHOR);
    expect(all).not.toContain("g9-coauthor");
    expect(all).not.toContain("Owner's removed file");
    // The co-author's live source stays as a pointer the owner may see (its title), without whose account it is.
    const co = JSON.parse(dec(b.files.get("private/sources/src_coauthorbbbbbbbbbbbbbbbbbbb.json")!)) as Record<string, unknown>;
    expect(co["title"]).toBe("Co-author's notes — https://example.org/notes");
    expect(co).not.toHaveProperty("uploader");
    // The owner's own pointer is as it is.
    expect(dec(b.files.get("private/sources/src_owneraaaaaaaaaaaaaaaaaaaaa.json")!)).toBe(dec(course().get("private/sources/src_owneraaaaaaaaaaaaaaaaaaaaa.json")!));
    // The tags are those of the files handed out, so an unchanged folder brings nothing back and lists nothing.
    expect(Object.keys(b.tags).filter((p) => p.startsWith("private/sources/")).sort()).toEqual(sources);
  });

  it("the folder as handed out comes back with nothing changed and nothing left out", async () => {
    const f = fakeDeps();
    const p = await previewHandBack(input(returned()), f.deps);
    expect(p).toMatchObject({ ok: true, summary: { changed: 0, added: 0, removed: 0, leftOutCount: 0, settingsChanged: false } });
  });
});
