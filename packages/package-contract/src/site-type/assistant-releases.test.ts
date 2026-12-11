/**
 * The floor under Coursewerk's pinned job release (FC-16 §1, O1): a course with compact review records needs
 * Coursewerk v1.0.5 or later (coursewerk/COMPATIBILITY.md; FC-15), and older releases fail closed on such records. So
 * the `oer-course@1` pin may never go below `coursewerk-1.0.5`. Lowering it (or renaming it so it can't be compared)
 * fails here.
 */
import { describe, expect, it } from "vitest";
import { ASSISTANT_RELEASES } from "./assistant-releases";

const FLOOR = [1, 0, 5] as const;

/** `coursewerk-X.Y.Z` (a pre-release or build suffix allowed) → [X, Y, Z]; anything else → null. */
function coursewerkVersion(v: string): [number, number, number] | null {
  const m = /^coursewerk-(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function atLeast(v: readonly number[], floor: readonly number[]): boolean {
  for (let i = 0; i < 3; i++) if (v[i]! !== floor[i]!) return v[i]! > floor[i]!;
  return true;
}

describe("the oer-course@1 job release pin (FC-16 O1)", () => {
  it("is pinned, and is a Coursewerk release Alembic can compare", () => {
    const pin = ASSISTANT_RELEASES["oer-course@1"];
    expect(pin, "oer-course@1 must have a pinned Coursewerk release").toBeDefined();
    expect(coursewerkVersion(pin!.version), `"${pin!.version}" isn't coursewerk-X.Y.Z`).not.toBeNull();
  });

  it("is coursewerk-1.0.5 or later (older releases fail closed on compact review records)", () => {
    const v = coursewerkVersion(ASSISTANT_RELEASES["oer-course@1"]!.version)!;
    expect(atLeast(v, FLOOR), `pinned ${v.join(".")} is below ${FLOOR.join(".")}`).toBe(true);
  });

  it("the comparison itself refuses what it should", () => {
    const ok = (s: string) => { const v = coursewerkVersion(s); return v !== null && atLeast(v, FLOOR); };
    for (const s of ["coursewerk-1.0.5", "coursewerk-1.0.10", "coursewerk-1.1.0", "coursewerk-2.0.0", "coursewerk-1.0.6-rc.1"]) expect(ok(s), s).toBe(true);
    for (const s of ["coursewerk-1.0.4", "coursewerk-1.0.0", "coursewerk-0.9.9", "coursewerk-0.10.12", "assistant-1.0.5", "coursewerk-1.0", "1.0.5"]) expect(ok(s), s).toBe(false);
  });
});
