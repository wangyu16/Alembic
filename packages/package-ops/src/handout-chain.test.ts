/**
 * The hand-back's chain check and the queued entries' records, run as the server runs them: Coursewerk's own
 * `scripts/records_check.mjs` and `nextRecord`, from a release unpacked by `ensureRelease` (hand-out-v3 §9; claims
 * H.6, H.11). Uses the family's Coursewerk checkout (the pinned release); skipped where it isn't there.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coursewerkCheckout, linkCheckoutDeps } from "./test-coursewerk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildLogLines, ensureRelease, ReleaseUnavailable, runChainCheck, untarGz, type LogEntry } from "./coursewerk-release";
import { appendToParts } from "./handout";

const COURSEWERK = coursewerkCheckout() ?? "";
const here = COURSEWERK !== "";
const P1 = "private/coursewerk/LOG.jsonl", P2 = "private/coursewerk/LOG.2.jsonl", P3 = "private/coursewerk/LOG.3.jsonl";
const entry = (k: number, name = "Ana"): LogEntry => ({ type: "revision", party: { role: "instructor", name }, payload: { change: `edit ${k}` }, at: `2026-11-0${k}T10:00:00Z` });

describe.skipIf(!here)("the chain check from Coursewerk's release (H.6)", () => {
  let dir: string, cache: string;
  let lines: string[];
  beforeAll(async () => {
    // A release as the server gets it: an archive of Coursewerk's scripts, checked against its checksum, unpacked.
    cache = mkdtempSync(join(tmpdir(), "handout-chain-"));
    const tgz = join(cache, "release.tgz");
    execFileSync("tar", ["-czf", tgz, "-C", COURSEWERK, "./scripts", "./VERSION"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const bytes = new Uint8Array(readFileSync(tgz));
    const release = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
    dir = await ensureRelease(release, async () => bytes, join(cache, "c"));
    linkCheckoutDeps(dir, COURSEWERK);
    lines = await buildLogLines(dir, "", [entry(1), entry(2), entry(3), entry(4)]);
  }, 120_000);
  afterAll(() => { if (cache) rmSync(cache, { recursive: true, force: true }); });

  const earlier = () => lines[0]! + lines[1]!;
  const check = (parts: Record<string, string>, before = earlier()) => runChainCheck(dir, new Map(Object.entries(parts)), before);

  it("a release that isn't the pinned one is never used", async () => {
    await expect(ensureRelease({ sha256: "0".repeat(64), bytes: 3 }, async () => new Uint8Array([1, 2, 3]), join(cache, "bad"))).rejects.toBeInstanceOf(ReleaseUnavailable);
    expect(untarGz(new Uint8Array(readFileSync(join(cache, "release.tgz")))).has("scripts/records_check.mjs")).toBe(true);
  });

  it("a log that continues the one handed out passes, in one part or in Alembic's parts", async () => {
    expect(await check({ [P1]: lines.join("") })).toMatchObject({ ok: true, records: 4 });
    expect(await check({ [P1]: earlier(), [P2]: lines[2]! + lines[3]! })).toMatchObject({ ok: true, records: 4 });
    expect(await check({ [P1]: earlier() })).toMatchObject({ ok: true }); // nothing new on the computer
  });

  it("truncated (records lost since the hand-out) is refused", async () => {
    const r = await check({ [P1]: lines[0]! });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/lost 1 record/);
  });

  it("a course brought in: its log checked on its own, no earlier log (FC-16 O6)", async () => {
    expect(await runChainCheck(dir, new Map([[P1, lines.join("")]]), null)).toMatchObject({ ok: true, records: 4 });
    expect(await runChainCheck(dir, new Map([[P1, earlier()], [P2, lines[2]! + lines[3]!]]), null)).toMatchObject({ ok: true, records: 4 });
    const edited = lines[0]! + lines[1]!.replace("edit 2", "edit X") + lines[2]!;
    const r = await runChainCheck(dir, new Map([[P1, edited]]), null);
    expect(r.ok).toBe(false);
    expect(r.problems.length).toBeGreaterThan(0);
    expect(await runChainCheck(dir, new Map([[P1, lines[1]! + lines[0]!]]), null)).toMatchObject({ ok: false });
  });

  it("an empty log is refused", async () => {
    expect((await check({ [P1]: "" })).ok).toBe(false);
    expect((await check({})).ok).toBe(false);
  });

  it("forked (a different history after the first record) is refused", async () => {
    const fork = await buildLogLines(dir, lines[0]!, [entry(2, "Someone else")]);
    const r = await check({ [P1]: lines[0]! + fork[0]! + lines[2]! });
    expect(r.ok).toBe(false);
  });

  it("an entry rewritten (even with its hash recomputed) is refused", async () => {
    const edited = lines[1]!.replace("edit 2", "edit X");
    expect((await check({ [P1]: lines[0]! + edited + lines[2]! })).ok).toBe(false);
    // Rewritten whole and consistently: the chain verifies alone, but it doesn't continue the one handed out.
    const rewritten = await buildLogLines(dir, "", [entry(1), { ...entry(2), payload: { change: "rewritten" } }, entry(3)]);
    const r = await check({ [P1]: rewritten.join("") });
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/differs from the committed log/);
  });

  it("an entry deleted, or the parts out of order or with a gap, is refused", async () => {
    expect((await check({ [P1]: lines[0]! + lines[2]! + lines[3]! })).ok).toBe(false);
    expect((await check({ [P1]: lines[2]! + lines[3]!, [P2]: earlier() })).ok).toBe(false);
    expect((await check({ [P1]: earlier(), [P3]: lines[2]! })).ok).toBe(false);
  });

  it("queued entries appended by Coursewerk's nextRecord after the computer's keep the chain whole (H.11)", async () => {
    // The computer's log came back with records 3 and 4; Alembic's two queued entries follow, in order.
    const parts = [{ path: P1, text: earlier() }, { path: P2, text: lines[2]! + lines[3]! }];
    const queued = await buildLogLines(dir, parts.map((p) => p.text).join(""), [entry(5, "Ben"), entry(6, "Cy")]);
    const writes = appendToParts(parts, queued);
    const after = new Map(parts.map((p) => [p.path, p.text]));
    for (const w of writes) after.set(w.path, w.text);
    const r = await runChainCheck(dir, after, lines.join(""));
    expect(r).toMatchObject({ ok: true, records: 6 });
    const recs = [...after.values()].join("").trim().split("\n").map((l) => JSON.parse(l) as { seq: number; party: { name: string } });
    expect(recs.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(recs.slice(4).map((x) => x.party.name)).toEqual(["Ben", "Cy"]);
  });

  it("an entry Coursewerk wouldn't write is refused, never appended", async () => {
    await expect(buildLogLines(dir, lines.join(""), [{ type: "not-a-type", party: { role: "instructor", name: "Ana" }, payload: {} }])).rejects.toThrow(/can't be written/);
    await expect(buildLogLines(dir, lines[0]!.replace("edit 1", "x"), [entry(2)])).rejects.toThrow(/can't be written/);
  });
});
