/** Audit round 3 (adversarial, 0436a70 + a917d52): the copy's own site files and the original's "new pages". */
import { describe, expect, it } from "vitest";
import { classifyNewPages, planAdaptation, sha256Text, gitBlobId, type UpstreamSnapshot } from "./upstream-v3";

const enc = (t: string) => new TextEncoder().encode(t);
const doc = (uid: string, title: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: ${uid}\n}}\n\n# ${title}\n\nText.\n`;

describe("audit3 F3: the copy's own About, LICENSE and CITATION.cff come back as 'new pages' of the original", () => {
  it("they are left out of the lineage at adapt, so upstream_new_pages lists them and classifyNewPages offers to overwrite them", () => {
    // What an original publishes: LICENSE and CITATION.cff are course-wide files (published unless withdrawn), README.md once completed.
    const files = new Map<string, Uint8Array>([
      ["study-guide/gases.md", enc(doc("doc-gases-0001", "Gases"))],
      ["README.md", enc(doc("doc-readme-0001", "About this course"))],
      ["LICENSE", enc("Creative Commons Attribution 4.0 ...\n")],
      ["CITATION.cff", enc("cff-version: 1.2.0\nauthors:\n  - name: Ada Lovelace\n")],
      ["alembic.json", enc("{}")],
    ]);
    const upstream: UpstreamSnapshot = { packageId: "pkg-chem-aaaaaa", title: "General Chemistry", ownerName: "Ada Lovelace", publicSha: "a".repeat(40), licence: "CC-BY-4.0",
      publicManifest: { title: "General Chemistry", units: [{ slug: "gases", title: "Gases" }] }, files };
    const r = planAdaptation({ upstream, packageId: "pkg-mine-bbbbbb", adaptedAt: "2026-11-07T00:00:00.000Z", adopterName: "Bo" });
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    const linked = new Set(r.lineage.map((l) => l.upstreamPath));
    // upstream_new_pages = the original's published files not linked (and not skipped):
    const rows = [...files].filter(([p]) => p !== "alembic.json" && !linked.has(p))
      .map(([p, b]) => ({ upstream_path: p, blob_sha: gitBlobId(b), version: sha256Text(new TextDecoder().decode(b)), is_binary: false }));
    const copyPaths = new Set(r.plan.files.map((f) => f.path));
    const offered = classifyNewPages(rows, { units: new Set(["gases"]), paths: copyPaths }).addable.filter((p) => p.exists).map((p) => p.upstream_path).sort();
    // Correct: the course's own credit/licence/citation files are never offered as the original's pages to take over them.
    // Actual: ["CITATION.cff", "LICENSE", "README.md"], each `exists` -> Take writes the original's text over the copy's
    // "adapted from … by …" About page and its own citation; and every new copy shows "New in …" at once.
    expect(offered).toEqual([]);
  });
});
