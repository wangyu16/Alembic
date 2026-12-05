/**
 * Closed-loop round 1 audit probes for Door E (b) against Coursewerk's real chain check (the family checkout, as
 * handout-chain.test.ts; skipped where it isn't there). A failing test is a finding (see the audit report).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coursewerkCheckout, linkCheckoutDeps } from "./test-coursewerk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRelease, runChainCheck } from "./coursewerk-release";
import { planBundle, runHandBack, type HandBackDeps, type HandoutRow } from "./handout";

const COURSEWERK = coursewerkCheckout() ?? "";
const here = COURSEWERK !== "";
const enc = (t: string) => new TextEncoder().encode(t);
const UNITS = [{ slug: "gases", title: "Gases" }];

describe.skipIf(!here)("audit1: Coursewerk's chain check on a course that has no decision log", () => {
  let dir: string, cache: string;
  beforeAll(async () => {
    cache = mkdtempSync(join(tmpdir(), "handout-chain-audit1-"));
    const tgz = join(cache, "release.tgz");
    execFileSync("tar", ["-czf", tgz, "-C", COURSEWERK, "./scripts", "./VERSION"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const bytes = new Uint8Array(readFileSync(tgz));
    dir = await ensureRelease({ sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }, async () => bytes, join(cache, "c"));
    linkCheckoutDeps(dir, COURSEWERK);
  }, 120_000);
  afterAll(() => { if (cache) rmSync(cache, { recursive: true, force: true }); });

  it("[HIGH] a course made in Alembic (no private/coursewerk/ at all), handed out and brought back with a page edited, comes back", async () => {
    const tree = [
      { path: "alembic.json", bytes: enc(JSON.stringify({ schemaVersion: 3, title: "Chem", units: UNITS })) },
      { path: "study-guide/gases.md", bytes: enc("# Gases\n") },
      { path: "practice/gases.md", bytes: enc("# Practice\n") },
    ];
    const b = planBundle(tree);
    expect(b.logParts).toEqual([]); // nothing to extend
    const h: HandoutRow = { id: "h1", packageId: "pkg-chem-abc123", state: "out", head: "a".repeat(40), at: "2026-11-01T00:00:00Z", tags: b.tags, logParts: b.logParts };
    const deps: HandBackDeps = {
      handouts: async () => [h],
      course: async () => ({ units: UNITS, title: "Chem" }),
      begin: async () => ({ id: "hb-1", status: "checking", late: false, repeat: false }),
      earlierLog: async () => "",
      chainCheck: (returned, earlier) => runChainCheck(dir, returned, earlier), // as lib/handout.ts does
      storeFigure: async (_p, bytes) => ({ sha: "0".repeat(40), size: bytes.length }),
      rememberBase: async () => {},
      enqueue: async (i) => `row:${i.idem}`,
      staged: async () => {},
      refuse: async () => {},
    };
    const folder = new Map(b.files);
    folder.set("practice/gases.md", enc("# Practice\n\nEdited on my computer.\n"));
    const out = await runHandBack({ packageId: "pkg-chem-abc123", files: folder, bundleSha: "f".repeat(64), personName: "Ana" }, deps);
    expect(out).toMatchObject({ ok: true });
  });

  it("(evidence) Coursewerk refuses an empty records folder even against an empty earlier log", async () => {
    const r = await runChainCheck(dir, new Map(), "");
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/missing/);
  });
});
