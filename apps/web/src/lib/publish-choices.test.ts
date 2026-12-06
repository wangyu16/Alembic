import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publishChoices } from "./publish-choices";

describe("the Publish dialog's choices (course-map-v3 V5, §6.1)", () => {
  it("unticked first-time files are held; ticks for files not shown are ignored; invalid paths dropped", () => {
    expect(publishChoices(["concepts/gases.md", "study-guide/gases.md", "../etc/x"], ["study-guide/gases.md", "practice/gases.md"]))
      .toEqual({ visibility: 2, shown: ["concepts/gases.md", "study-guide/gases.md"], hold: ["concepts/gases.md"] });
    expect(publishChoices([], [])).toEqual({ visibility: 2, shown: [], hold: [] });
  });
});

describe("the Publish page asks the job's own rule (one rule set)", () => {
  const page = () => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/publish/page.tsx"), "utf8");
  it("its list comes from publishPlan (no fate of its own, no isOnWebsite or status test deciding publication)", () => {
    expect(page()).toMatch(/publishPlan\(\{ manifest, working: blobs, published/);
    expect(page()).not.toMatch(/isOnWebsite\(/);
    expect(page()).not.toMatch(/statusOf\(/);
  });
  it("the dialog: first-time files with ticks (default by firstTimeTicks), grouped on the website / public, not listed; changing; leaving; links to private", () => {
    const t = page();
    expect(t).toMatch(/firstTimeTicks\(firstTime, underRule\)/);
    expect(t).toMatch(/name="tick"/);
    expect(t).toMatch(/name="shown"/);
    expect(t).toMatch(/On the website/);
    expect(t).toMatch(/Public, not listed/);
    expect(t).toMatch(/Leaving the public copy/);
    expect(t).toMatch(/links to a private page or file — remove the link to publish it/);
    expect(t).toMatch(/Only Private is private; everything else is public\./);
    expect(t).toMatch(/results->>visibility/);
    expect(t).toMatch(/Take it off the website now/);
  });
});
