/**
 * Discover lists a v3 course from what its Publish produced only (docs/specs/v3/discover-v3.md DV.3): the run records
 * the public manifest it commits, with its intent (so a run recovered from its trailer carries it too), and that
 * manifest never holds the working copy's statuses, repositories or unpublished chapters.
 */
import { describe, expect, it } from "vitest";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";

const pages = (slug: string) => [`practice/${slug}.md`, `assessment-support/${slug}.md`, `study-guide/${slug}.md`];
const done = Object.fromEntries(pages("atoms").map((p) => [p, "completed" as const]));
const M = JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "atoms" }, { slug: "gases" }])), status: done, details: { description: "Matter, small." } });
const tree = () => working({
  "alembic.json": M,
  "practice/atoms.md": "a", "assessment-support/atoms.md": "b", "study-guide/atoms.md": "# Atoms",
  "practice/gases.md": "c", "assessment-support/gases.md": "d", "study-guide/gases.md": "# Gases draft",
  "private/instructor/key.md": "ANSWERS",
});

describe("DV.3 the run records the public manifest it commits", () => {
  it("equals the committed alembic.json, holds only published chapters and no working-copy settings", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    const out = await runPublish({ runId: "11111111-1111-4111-8111-111111111111", packageId: "pkg-1", by: "owner", role: "owner" }, tree(), pub, store, []);
    expect(out.status).toBe("committed");
    const recorded = store.runs.get("11111111-1111-4111-8111-111111111111")!.publicManifest as Record<string, unknown>;
    expect(recorded).toEqual(JSON.parse(pub.file("alembic.json")!));
    expect((recorded.units as Array<{ slug: string }>).map((u) => u.slug)).toEqual(["atoms"]);
    expect(recorded).toMatchObject({ details: { description: "Matter, small." }, license: "CC-BY-4.0" });
    for (const k of ["status", "privateRepo", "publicRepo", "options", "addons"]) expect(recorded).not.toHaveProperty(k);
  });

  it("an unchanged Publish (no commit) records the manifest too", async () => {
    const pub = new FakePublic();
    const store = new FakeStore();
    await runPublish({ runId: "22222222-2222-4222-8222-222222222222", packageId: "pkg-1", by: "owner", role: "owner" }, tree(), pub, store, []);
    const again = await runPublish({ runId: "33333333-3333-4333-8333-333333333333", packageId: "pkg-1", by: "owner", role: "owner" }, tree(), pub, store, []);
    expect(again).toMatchObject({ status: "committed", unchanged: true });
    expect(store.runs.get("33333333-3333-4333-8333-333333333333")!.publicManifest).toEqual(JSON.parse(pub.file("alembic.json")!));
  });
});
