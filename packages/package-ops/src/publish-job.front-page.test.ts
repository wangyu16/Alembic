/**
 * Publish records the website's front page as chosen in Course options (owner 2026-11-28) with the run
 * (`results.frontPage`): alembic.json options are never public, so the website build reads it from there, and the next
 * Publish page tells when only it changed. A front-page-only change publishes nothing new, yet the run is recorded
 * (the website is rebuilt from it). Claim FP.5.
 */
import { describe, expect, it } from "vitest";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish, type PublishedRecord } from "./publish-job";

class Recording extends FakeStore {
  results = new Map<string, unknown>();
  override async markCommitted(id: string, sha: string, files: PublishedRecord[], results?: unknown) {
    this.results.set(id, results);
    return super.markCommitted(id, sha, files);
  }
}
const pages = (slug: string) => [`practice/${slug}.md`, `assessment-support/${slug}.md`, `study-guide/${slug}.md`];
const done = Object.fromEntries(pages("atoms").map((p) => [p, "completed" as const]));
const tree = (options?: unknown) => working({
  "alembic.json": JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "atoms" }])), status: done, ...(options ? { options } : {}) }),
  "practice/atoms.md": "a", "assessment-support/atoms.md": "b", "study-guide/atoms.md": "# Atoms",
});
const run = (n: number) => ({ runId: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`, packageId: "pkg-1", by: "owner", role: "owner" as const });

describe("FP.5 the run records the front page chosen", () => {
  it("[FP.5] the choice from options.frontPage (null when none); never in the public settings; a front-page-only change is recorded without a commit", async () => {
    const pub = new FakePublic();
    const store = new Recording();
    expect((await runPublish(run(1), tree(), pub, store, [])).status).toBe("committed");
    expect(store.results.get(run(1).runId)).toMatchObject({ frontPage: null });
    const fp = { template: "cards", blocks: [{ id: "header", on: true }, { id: "chapters", on: true, kinds: ["study-guide"] }] };
    const out = await runPublish(run(2), tree({ frontPage: fp, editReturnsToDraft: true }), pub, store, []);
    expect(out).toMatchObject({ status: "committed", unchanged: true });
    expect(store.results.get(run(2).runId)).toMatchObject({ unchanged: true, frontPage: fp });
    expect(pub.file("alembic.json")).not.toMatch(/frontPage|options|cards/);
  });
});
