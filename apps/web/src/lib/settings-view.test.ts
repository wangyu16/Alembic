/** Settings → Details & licence (course-map-v3 §3, step 2b): the licence choices and the outcome lines. CM2b.3. */
import { describe, expect, it } from "vitest";
import { siteType, DEFAULT_SITE_TYPE } from "@alembic/package-contract";
import { licenceChoices, licenceOutcomeLine, titleOutcomeLine, SETTINGS_OUTCOME_MS } from "./settings-view";

const def = siteType(DEFAULT_SITE_TYPE).definition;

describe("[CM2b.3] the licence in Settings", () => {
  it("offers the course type's licences, the current one marked; a type with none offers none", () => {
    const all = licenceChoices(def, "CC-BY-4.0", null);
    expect(all.map((c) => c.id)).toEqual(def.licences!.choices.map((c) => c.id));
    expect(all.filter((c) => c.current).map((c) => c.id)).toEqual(["CC-BY-4.0"]);
    expect(all.every((c) => c.allowed)).toBe(true);
    expect(licenceChoices(undefined, "CC-BY-4.0", null)).toEqual([]);
  });
  it("an adapted course is offered only what its original's licence allows (the current one always shown), each refusal with its reason", () => {
    const sa = licenceChoices(def, "CC-BY-SA-4.0", ["CC-BY-SA-4.0"]);
    const by = sa.find((c) => c.id === "CC-BY-4.0");
    if (by) {
      expect(by.allowed).toBe(false);
      expect(by.why).toMatch(/adapted from another/);
    }
    expect(sa.find((c) => c.id === "CC-BY-SA-4.0")).toMatchObject({ current: true, allowed: true });
  });
  it("the outcome lines: on its way, done (takes effect at the next Publish), refused with why, failed; old ones gone", () => {
    const now = Date.parse("2026-12-06T12:00:00Z");
    const at = new Date(now - 60_000).toISOString();
    expect(licenceOutcomeLine({ status: "queued", result: null, finished_at: null }, now)?.text).toBe("Changing the licence…");
    expect(licenceOutcomeLine({ status: "done", result: {}, finished_at: at }, now)?.text).toMatch(/next Publish/);
    expect(licenceOutcomeLine({ status: "refused", result: { reason: "only the owner changes the licence" }, finished_at: at }, now)?.text).toMatch(/only the owner/);
    expect(licenceOutcomeLine({ status: "failed", result: null, finished_at: at }, now)?.tone).toBe("text-danger");
    expect(licenceOutcomeLine({ status: "done", result: {}, finished_at: new Date(now - SETTINGS_OUTCOME_MS - 1).toISOString() }, now)).toBeNull();
    expect(titleOutcomeLine({ status: "processing", result: null, finished_at: null }, now)?.text).toBe("Renaming the course…");
    expect(titleOutcomeLine({ status: "done", result: {}, finished_at: at }, now)?.text).toMatch(/renamed/);
    expect(titleOutcomeLine(null, now)).toBeNull();
  });
});
