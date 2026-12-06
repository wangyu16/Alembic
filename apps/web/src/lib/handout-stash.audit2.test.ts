/**
 * Closed-loop round 2 audit probes for Door E (b)'s new summary step (commit ca8539b): the checked zip kept for the
 * confirming click (lib/handout.ts stashBundle / stashedBundle). A failing test is a finding; a passing one records
 * what was verified sound. The temp folder is a private one for this file (TMPDIR set before the module loads).
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ directDb: () => null, v3Enabled: () => true }));
vi.mock("@/lib/course-v3", () => ({ courseRepo: async () => null, freshHead: async () => "" }));

const root = mkdtempSync(join(tmpdir(), "audit2-stash-"));
const oldTmp = process.env["TMPDIR"];
process.env["TMPDIR"] = root;
const uid = typeof process.getuid === "function" ? process.getuid() : "u";
const STASH = join(root, `alembic-handback-${uid}`);
// The stash folder already exists, made by someone else's process on a shared /tmp (group/world writable).
mkdirSync(STASH, { recursive: true });
chmodSync(STASH, 0o777);
const { stashBundle, stashedBundle } = await import("./handout");
afterAll(() => { process.env["TMPDIR"] = oldTmp; rmSync(root, { recursive: true, force: true }); });

const zip = (n: number) => new TextEncoder().encode(`PK fake zip ${n}`);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("audit2: the kept zip", () => {
  it("(sound) bound to the person and the course: another user, another course or a guessed sha gets nothing", () => {
    const z = zip(0);
    const s = stashBundle("pkg-a", "user-1", z);
    expect(s).toBe(sha(z));
    expect(stashedBundle("pkg-a", "user-1", s)).not.toBeNull();
    expect(stashedBundle("pkg-b", "user-1", s)).toBeNull();
    expect(stashedBundle("pkg-a", "user-2", s)).toBeNull();
    expect(stashedBundle("pkg-a", "user-1", "0".repeat(64))).toBeNull();
    expect(stashedBundle("pkg-a", "user-1", "../../etc/passwd")).toBeNull();
  });

  it("[LOW] a folder for this server only: a stash folder others may write is not used as it is", () => {
    stashBundle("pkg-a", "user-1", zip(1));
    expect(statSync(STASH).mode & 0o022).toBe(0);
  });

  it("[LOW] disk: checking many zips for one course keeps one (the newest), not every one for 30 minutes", () => {
    const before = readdirSync(STASH).length;
    for (let i = 10; i < 20; i++) stashBundle("pkg-c", "user-1", zip(i));
    // Each could be 100 MB: twenty checks in half an hour would hold 2 GB of one person's zips.
    expect(readdirSync(STASH).length - before).toBeLessThanOrEqual(1);
  });
});
