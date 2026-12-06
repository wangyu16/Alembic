/**
 * The chain check also checks the review records the log binds (`records_check.mjs --records`, FC-16 O5) only when
 * the pinned release knows the flag: asked of the release once (its usage line). A release that doesn't (1.0.6) is run
 * as before. Fake releases prove both paths; the family's Coursewerk history (v1.0.6 and the next release's branch,
 * read from git, never the working tree) proves them on the real scripts where it's there.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildLogLines, chainCheckChecksRecords, ensureRelease, runChainCheck, type LogEntry } from "./coursewerk-release";
import { plainChainProblems, REVIEW_RECORD_CHANGED, REVIEW_RECORD_MISSING } from "./handout";
import { coursewerkCheckout, linkCheckoutDeps } from "./test-coursewerk";

const P1 = "private/coursewerk/LOG.jsonl";
const V = "private/coursewerk/verification";
const tmp: string[] = [];
afterAll(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

/** A fake release whose check prints the flags it got; `knows`: its usage line names --records. */
function fakeRelease(knows: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "cw-fake-"));
  tmp.push(dir);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts", "records_check.mjs"), `
import fs from "node:fs";
const argv = process.argv.slice(2);
if (argv.includes("--help")) { console.error("usage: node scripts/records_check.mjs --root <package> [--extends <earlier>]${knows ? " [--records]" : ""}"); process.exit(2); }
const root = argv[argv.indexOf("--root") + 1];
const problems = [];
if (argv.includes("--records")) {
  ${knows ? "" : 'problems.push("unknown flag --records");'}
  if (!fs.existsSync(root + "/${V}/d1.json")) problems.push("the decision log binds review d1 (log record 1), but its record ${V}/d1.json is missing");
}
console.log(JSON.stringify({ ok: !problems.length, problems, log: { records: 1, head: "h" } }));
process.exit(problems.length ? 1 : 0);
`);
  return dir;
}

describe("the --records flag follows the pinned release", () => {
  it("a release that knows it: the review records are checked, a missing one refused in plain words", async () => {
    const dir = fakeRelease(true);
    expect(await chainCheckChecksRecords(dir)).toBe(true);
    const r = await runChainCheck(dir, new Map([[P1, "x\n"]]), null);
    expect(r.ok).toBe(false);
    expect(plainChainProblems(r.problems)).toEqual([REVIEW_RECORD_MISSING]);
    expect(await runChainCheck(dir, new Map([[P1, "x\n"], [`${V}/d1.json`, "{}"]]), null)).toMatchObject({ ok: true });
  });

  it("a release that doesn't (1.0.6): run without the flag, as before", async () => {
    const dir = fakeRelease(false);
    expect(await chainCheckChecksRecords(dir)).toBe(false);
    expect(await runChainCheck(dir, new Map([[P1, "x\n"]]), null)).toMatchObject({ ok: true, records: 1 });
  });

  it("a probe that answers no usage line isn't remembered; the script's own text decides", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cw-odd-"));
    tmp.push(dir);
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts", "records_check.mjs"), `const withRecords = process.argv.includes("--records"); process.exit(0);`);
    expect(await chainCheckChecksRecords(dir)).toBe(true);
    writeFileSync(join(dir, "scripts", "records_check.mjs"), `process.exit(0);`);
    expect(await chainCheckChecksRecords(dir)).toBe(false); // asked again, not cached
  });

  it("review-record problems in plain words: missing, or changed by hand", () => {
    expect(plainChainProblems([`${V}/d1.json is not the record the decision log binds: it was changed after it was logged, or never logged`])).toEqual([REVIEW_RECORD_CHANGED]);
    expect(plainChainProblems([`${V}/d1.json cannot be read whole: it is not JSON`, `${V}/stray/x.json is not a prompt part the review records share (parts/<sha256>.json, the part its name says)`])).toEqual([REVIEW_RECORD_CHANGED]);
    expect(plainChainProblems([`${V}/d1.json cannot be read whole: ${V}/parts/${"a".repeat(64)}.json is missing`])).toEqual([REVIEW_RECORD_MISSING]);
    expect(plainChainProblems(["private/coursewerk/LOG.jsonl is missing: there is no decision log to check"])).toEqual(["Part of the course's review history is missing from the folder."]);
    for (const m of [REVIEW_RECORD_CHANGED, REVIEW_RECORD_MISSING]) expect(m).not.toMatch(/LOG|verification|\.json|hash/);
  });
});

// The real scripts, from the family checkout's git history (read only; another agent may be editing its working tree).
const CW = coursewerkCheckout();
const hasRef = (ref: string) => { try { execFileSync("git", ["-C", CW!, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdio: "ignore" }); return true; } catch { return false; } };
const NEXT = CW && hasRef("fc16-batch") ? "fc16-batch" : null;
const OLD = CW && hasRef("v1.0.6") ? "v1.0.6" : null;

async function releaseAt(ref: string): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), "cw-real-"));
  tmp.push(work);
  const tgz = join(work, "release.tgz");
  execFileSync("git", ["-C", CW!, "archive", "--format=tar.gz", "-o", tgz, ref, "scripts"]);
  const bytes = new Uint8Array(readFileSync(tgz));
  const dir = await ensureRelease({ sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }, async () => bytes, join(work, "c"));
  linkCheckoutDeps(dir, CW!);
  return dir;
}
const dispatch: LogEntry = { type: "dispatch", party: { role: "harness", name: "Coursewerk" }, payload: { dispatch: "d1" }, at: "2026-11-01T10:00:00Z" };

describe.skipIf(!OLD)("Coursewerk 1.0.6 (today's pin)", () => {
  it("doesn't know --records: a log binding a review with no record still passes, as before", async () => {
    const dir = await releaseAt(OLD!);
    expect(await chainCheckChecksRecords(dir)).toBe(false);
    const log = (await buildLogLines(dir, "", [dispatch])).join("");
    expect(await runChainCheck(dir, new Map([[P1, log]]), null)).toMatchObject({ ok: true, records: 1 });
  }, 120_000);
});

describe.skipIf(!NEXT)("Coursewerk's next release (--records)", () => {
  it("knows --records: a review the log binds with its record missing, or edited, is refused", async () => {
    const dir = await releaseAt(NEXT!);
    expect(await chainCheckChecksRecords(dir)).toBe(true);
    const log = (await buildLogLines(dir, "", [dispatch])).join("");
    const missing = await runChainCheck(dir, new Map([[P1, log]]), null);
    expect(missing.ok, JSON.stringify(missing.problems)).toBe(false);
    expect(plainChainProblems(missing.problems)).toEqual([REVIEW_RECORD_MISSING]);
    const edited = await runChainCheck(dir, new Map([[P1, log], [`${V}/d1.json`, "not json"]]), "");
    expect(edited.ok).toBe(false);
    expect(plainChainProblems(edited.problems)).toEqual([REVIEW_RECORD_CHANGED]);
  }, 120_000);
});
