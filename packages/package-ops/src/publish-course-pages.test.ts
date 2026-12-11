/**
 * The course's own pages at Publish (owner 2026-12-06; course-map-v3 V3a): `pages/<slug>.md` is a place to be
 * published; a draft stays unpublished, a completed one goes out and is listed; the public manifest names only the
 * published ones, in their order, for the website. Claims CP.12–CP.13. Adversarial: a draft own page never reaches the
 * public copy or its manifest, whatever the list says; a file under pages/ that isn't a course page keeps its fate by
 * status like any page; private never.
 */
import { describe, expect, it } from "vitest";
import { WorkingManifestV3Schema } from "@alembic/package-contract";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";
import { publishCandidate, publishPlan } from "./publisher";

type Status = Record<string, "completed" | "withdrawn">;
const pages = [{ path: "pages/draft.md", title: "Draft page" }, { path: "pages/lab-safety.md", title: "Lab safety" }, { path: "pages/field-trips.md", title: "Field trips" }];
const manifestText = (status: Status) => JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "gases" }])), status, pages });
const id = (n: number) => `0000000${n}-0000-4000-8000-${String(n).repeat(12)}`;

describe("[CP.12] a course page is a place to be published", () => {
  const m = WorkingManifestV3Schema.parse(JSON.parse(manifestText({ "pages/lab-safety.md": "completed" })));
  it("a publish candidate of the course; listed on the website", () => {
    expect(publishCandidate("pages/lab-safety.md", m, new Set(["gases"]), new Set())).toBe("course");
    const plan = publishPlan({ manifest: m, working: new Map([["pages/lab-safety.md", "b1"], ["pages/draft.md", "b2"], ["private/instructor/x.md", "b3"]]), published: new Map() });
    expect(plan.find((p) => p.path === "pages/lab-safety.md")).toMatchObject({ fate: "up", first: true, listed: true, status: "completed" });
    expect(plan.find((p) => p.path === "pages/draft.md")).toMatchObject({ fate: "never", reason: "draft" });
    expect(plan.some((p) => p.path.startsWith("private/"))).toBe(false);
  });
  it("a published one set back to draft keeps its published version; withdrawn leaves", () => {
    const back = WorkingManifestV3Schema.parse(JSON.parse(manifestText({ "pages/field-trips.md": "withdrawn" })));
    const plan = publishPlan({
      manifest: back, working: new Map([["pages/lab-safety.md", "b1"], ["pages/field-trips.md", "b4"]]),
      published: new Map([["pages/lab-safety.md", { unit: "course", sourceBlob: "b0" }], ["pages/field-trips.md", { unit: "course", sourceBlob: "b4" }]]),
    });
    expect(plan.find((p) => p.path === "pages/lab-safety.md")).toMatchObject({ fate: "kept", reason: "draft" });
    expect(plan.find((p) => p.path === "pages/field-trips.md")).toMatchObject({ fate: "leaves", reason: "withdrawn" });
  });
});

describe("[CP.13] the Publish job", () => {
  const status: Status = { "study-guide/gases.md": "completed", "pages/lab-safety.md": "completed", "pages/field-trips.md": "completed" };
  const files = () => ({
    "alembic.json": manifestText(status), "study-guide/gases.md": "# Gases",
    "pages/draft.md": "# Draft — not yet", "pages/lab-safety.md": "# Lab safety", "pages/field-trips.md": "# Field trips",
    "private/instructor/key.md": "ANSWERS",
  });
  it("completed own pages go out; a draft one never (neither its file nor its title in the public manifest)", async () => {
    const pub = new FakePublic();
    const out = await runPublish({ runId: id(1), packageId: "pkg-1", by: "owner", role: "owner", visibility: 2, shown: ["study-guide/gases.md", "pages/lab-safety.md", "pages/field-trips.md"] }, working(files()), pub, new FakeStore());
    expect(out.status).toBe("committed");
    expect(pub.file("pages/lab-safety.md")).toBe("# Lab safety");
    expect(pub.file("pages/field-trips.md")).toBe("# Field trips");
    expect(pub.file("pages/draft.md")).toBeUndefined();
    expect(pub.file("private/instructor/key.md")).toBeUndefined();
    const m = JSON.parse(pub.file("alembic.json")!) as { pages?: Array<{ path: string; title: string }>; status?: unknown };
    expect(m.pages).toEqual([{ path: "pages/lab-safety.md", title: "Lab safety" }, { path: "pages/field-trips.md", title: "Field trips" }]);
    expect(JSON.stringify(m)).not.toContain("Draft page");
    expect(m.status).toBeUndefined();
  });
  it("[CP.13a] the public manifest's titles are the pages' own (their headers), never a stale stored title", async () => {
    const pub = new FakePublic();
    const f = { ...files(), "pages/lab-safety.md": "{{nyml\nkind: document\nformat: 1\ntitle: Safety first\nuid: d1\n}}\n\n# Lab safety\n" };
    await runPublish({ runId: id(3), packageId: "pkg-1", by: "owner", role: "owner", visibility: 2, shown: ["study-guide/gases.md", "pages/lab-safety.md", "pages/field-trips.md"] }, working(f), pub, new FakeStore());
    const m = JSON.parse(pub.file("alembic.json")!) as { pages?: Array<{ path: string; title: string }> };
    expect(m.pages).toEqual([{ path: "pages/lab-safety.md", title: "Safety first" }, { path: "pages/field-trips.md", title: "Field trips" }]);
  });
  it("one held back in the dialog isn't named in the public manifest either", async () => {
    const pub = new FakePublic();
    await runPublish({ runId: id(2), packageId: "pkg-1", by: "owner", role: "owner", visibility: 2, shown: ["study-guide/gases.md", "pages/lab-safety.md", "pages/field-trips.md"], hold: ["pages/lab-safety.md"] }, working(files()), pub, new FakeStore());
    expect(pub.file("pages/lab-safety.md")).toBeUndefined();
    expect((JSON.parse(pub.file("alembic.json")!) as { pages?: unknown }).pages).toEqual([{ path: "pages/field-trips.md", title: "Field trips" }]);
  });
});
