/**
 * Closed-loop round 1 audit probe for the hand-out (Door E b, commit 375dd19): "a course that couldn't come back is
 * never handed out" (hand-out-v3 §10). A failing test is a finding (see the audit report).
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const HEAD = "a".repeat(40);
// A course of 15 record files of 14 MB of text each: 210 MB unpacked, about 55 MB zipped.
const files = new Map<string, Uint8Array>();
const letters = (n: number) => { const b = randomBytes(n); for (let i = 0; i < n; i++) b[i] = 0x61 + (b[i]! & 3) * 2; return new Uint8Array(b); };
for (let k = 0; k < 15; k++) files.set(`private/coursewerk/evidence/e${k}.jsonl`, letters(14 * 1024 * 1024)); // ~4x compressible, like real records
files.set("alembic.json", new TextEncoder().encode(JSON.stringify({ schemaVersion: 3, title: "Chem", units: [] })));
let started = false;

vi.mock("@/lib/db", () => ({
  directDb: () => ({
    query: async (text: string) => {
      if (/from public.packages where id/.test(text)) return { rows: [{ title: "Chem" }] };
      if (/course_role_of/.test(text)) return { rows: [{ r: "owner" }] };
      if (/from public.handouts/.test(text)) return { rows: [] };
      if (/handout_start/.test(text)) { started = true; return { rows: [{ r: { id: "00000000-0000-0000-0000-000000000001", existing: false, head: HEAD } }] }; }
      return { rows: [] };
    },
  }),
}));
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({ owner: "o", name: "r", repo: {}, client: { listTreeEntries: async () => ({ truncated: false, entries: [...files].map(([path, b]) => ({ path, type: "blob", size: b.length, sha: "0".repeat(40), mode: "100644" })) }) } }),
  freshHead: async () => HEAD,
}));
vi.mock("@/lib/r2-source-store", () => ({ r2FromEnv: () => null }));
vi.mock("@alembic/github-bridge", async (orig) => ({ ...(await orig<object>()), treeReader: () => async (_ref: string, path: string) => files.get(path) ?? null }));

const { handOut } = await import("./handout-bundle");
const { readCourseZip } = await import("./course-zip");
const { HANDOUT_LIMITS } = await import("@alembic/package-ops");

describe("audit1: the hand-out's own limits", () => {
  it("[LOW] a course that is more than 200 MB unpacked is refused at the hand-out, not only when it comes back", async () => {
    const r = await handOut("pkg-chem-abc123", "00000000-0000-0000-0000-0000000000aa");
    if (r.ok) {
      // It was handed out: the very same folder, zipped back, can never come back.
      const back = readCourseZip(r.zip, { maxFiles: HANDOUT_LIMITS.files });
      expect({ started, comesBack: back.ok }).toEqual({ started: true, comesBack: true });
    } else {
      expect(started).toBe(false);
    }
  }, 300_000); // slow (two zips of 210 MB): run alone
});
