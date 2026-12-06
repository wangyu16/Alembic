import { describe, expect, it } from "vitest";
import { publicRepoName } from "./publish-loop";
import { pagesUrl, siteInput } from "./site-build-loop";

describe("publish and site helpers", () => {
  it("the public repo is named after the working repo, without -private", () => {
    expect(publicRepoName("gen-chem-a1b2c3-private")).toBe("gen-chem-a1b2c3");
    expect(publicRepoName("odd-name")).toBe("odd-name-public");
  });

  it("hidden files and folders are never site input", () => {
    for (const p of [".github/workflows/x.yml", ".alembic/build/build-site.mjs", ".gitignore", "study-guide/.draft.md"]) expect(siteInput(p)).toBe(false);
    for (const p of ["study-guide/atoms.md", "README.md", "assets/fig.png", "alembic.json"]) expect(siteInput(p)).toBe(true);
  });

  it("[DC.11] a private-space file is never site input, should one be in the public copy", () => {
    for (const p of ["private/instructor/exam-1.md", "private/sources/src_abcdefghijklmnopqrstuvwxyz.json"]) expect(siteInput(p)).toBe(false);
    // A name the contract would refuse is still private (G5 r1 M3).
    for (const p of ["private/instructor/answers 100%.md", "private/instructor/a\u0001b.md"]) expect(siteInput(p)).toBe(false);
  });

  it("a project Pages site lives under the repo name, owner lower-cased", () => {
    expect(pagesUrl({ owner: "FishDream25", repo: "chem" })).toBe("https://fishdream25.github.io/chem/");
  });
});

import { READER_NOTICE, siteConfig } from "./orz-site-builder";

describe("the website config (review r2 H-A)", () => {
  const defaults = { format: 1, delivery: "cdn", inline: [], includes: { allowedHosts: [], network: true, missing: "error" }, index: { mode: "auto", title: null } };
  it("[K1.24] defaults are titled with the course, never fetch the network, and a missing link or include is a note, not a stop", () => {
    const c = siteConfig(null, "Gen Chem", defaults);
    expect(c).toMatchObject({ delivery: "cdn", inline: [], includes: { network: false, missing: "warn" }, links: { missing: "warn" }, index: { mode: "auto", title: "Gen Chem" } });
  });
  it("a course's own orz-site.json is honoured except inline delivery and network includes", () => {
    const c = siteConfig({ format: 1, delivery: "inline", inline: ["**"], includes: { network: true, allowedHosts: ["example.org"] }, naming: "family" }, "T", defaults);
    expect(c).toMatchObject({ delivery: "cdn", inline: [], includes: { network: false, allowedHosts: ["example.org"] }, naming: "family" });
    expect(c).not.toHaveProperty("index");
  });
  it("[K1.55] with an orz-site that knows readerCopy, every page is a reader copy with the student words (also over the course's own setting); with an older orz-site, or readerCopy: false, the key is never sent", () => {
    const withKey = { ...defaults, readerCopy: false };
    for (const own of [null, { format: 1 }, { format: 1, readerCopy: false }, { format: 1, readerCopy: { notice: "x" } }]) {
      expect(siteConfig(own, "T", withKey).readerCopy).toEqual({ notice: READER_NOTICE });
    }
    expect(READER_NOTICE).toBe("You’re editing your own copy. Changes can’t be saved to this website — use “Download a copy” to keep them.");
    expect(siteConfig(null, "T", defaults)).not.toHaveProperty("readerCopy");
    expect(siteConfig({ format: 1, readerCopy: true }, "T", defaults)).not.toHaveProperty("readerCopy");
    expect(siteConfig(null, "T", withKey, { readerCopy: false })).not.toHaveProperty("readerCopy");
  });
  it("[K1.56] with an orz-site that knows nav (0.3), the course's navigation is sent unless the course's own settings set one (or opt out with nav: null); with an older orz-site, or no navigation, the key is never sent", () => {
    const nav = { title: "Chem", home: "index.md", pages: ["study-guide/gases.md"], labels: { "study-guide/gases.md": "Gases · Study guide" } };
    const withNav = { ...defaults, nav: null };
    expect(siteConfig(null, "T", withNav, { nav }).nav).toEqual(nav);
    expect(siteConfig({ format: 1 }, "T", withNav, { nav }).nav).toEqual(nav);
    // A course's own `"nav": null` is its opt-out: Alembic's navigation is not added.
    expect(siteConfig({ format: 1, nav: null }, "T", withNav, { nav }).nav).toBeNull();
    const own = { title: "Own", pages: [] };
    expect(siteConfig({ format: 1, nav: own }, "T", withNav, { nav }).nav).toEqual(own);
    expect(siteConfig(null, "T", defaults, { nav })).not.toHaveProperty("nav");
    expect(siteConfig(null, "T", withNav, { nav: null }).nav).toBeNull();
  });
});

import { GitHubError } from "@alembic/github-bridge";
import { failureReason } from "./publish-loop";

describe("a Publish that fails (RC.12)", () => {
  it("[RC.12] a GitHub rate limit is named, with when to publish again; other failures stay general", () => {
    const limited = new GitHubError("GitHub GET x failed", 403, "API rate limit exceeded", { rateLimited: true, retryAt: new Date("2026-10-29T05:03:00Z") });
    expect(failureReason(limited)).toMatch(/GitHub is limiting how often Alembic may use this course's account.*Publish again after 12:03 AM CDT\./);
    expect(failureReason(new Error("boom"))).toMatch(/^Publish couldn't finish/);
  });
});

import { failedOutcome } from "./publish-loop";

describe("a Publish stopped by GitHub's rate limit (C9.10)", () => {
  it("[C9.10] is marked rateLimited in its outcome, so the health signal leaves it out; other failures aren't", () => {
    const limited = new GitHubError("GitHub GET x failed", 403, "API rate limit exceeded", { rateLimited: true });
    expect(failedOutcome(limited)).toMatchObject({ status: "failed", rateLimited: true });
    expect(failedOutcome(new Error("boom"))).not.toHaveProperty("rateLimited");
    expect(failedOutcome(new GitHubError("GitHub GET x failed", 502, "bad gateway"))).not.toHaveProperty("rateLimited");
  });

  it("[C9.10] a Publish GitHub failed on its side (5xx) is marked githubSide, as Door C counts pushes; Alembic's own failures aren't (round 2 LOW-5)", () => {
    for (const status of [500, 502, 503]) {
      expect(failedOutcome(new GitHubError("GitHub PUT x failed", status, "server error"))).toMatchObject({ status: "failed", githubSide: true });
    }
    expect(failedOutcome(new GitHubError("GitHub GET x failed", 403, "API rate limit exceeded", { rateLimited: true }))).not.toHaveProperty("githubSide");
    expect(failedOutcome(new GitHubError("GitHub PUT x failed", 422, "unprocessable"))).not.toHaveProperty("githubSide");
    expect(failedOutcome(new Error("boom"))).not.toHaveProperty("githubSide");
  });
});

import { publishOptions } from "./publish-loop";

describe("the Publish dialog's options reach the job (course-map-v3 V5, §6.1)", () => {
  it("holds, the shown list and visibility pass; a removal-only request carries only its paths; anything malformed is dropped", () => {
    expect(publishOptions({ hold: ["a.md", 3], shown: ["a.md", "b.md"], visibility: 2 })).toEqual({ hold: ["a.md"], shown: ["a.md", "b.md"], visibility: 2 });
    expect(publishOptions({ visibility: "2", hold: "a.md" })).toEqual({});
    expect(publishOptions({ removeOnly: ["x.md"], visibility: 2, hold: ["a.md"] })).toEqual({ removeOnly: ["x.md"] });
    expect(publishOptions({})).toEqual({});
  });
});
